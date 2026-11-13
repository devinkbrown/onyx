// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * External trust boundary for OGC1 signer keys.
 *
 * The envelope's signer_pub is only a discovery field.  This module resolves
 * it against an authenticated, owner-scoped ODD1 directory and an injectable
 * durable pin store.  Resolution is READ-ONLY: it never writes a pin.
 *
 * Trust-on-first-use is limited to genuine first contact.  A signer with no
 * pin resolves as a `first-use` candidate only when its account has no pin
 * rows at all; any additional device for an already-known account is locked
 * (`untrusted-device`) until the user confirms it through explicit device
 * trust review.  The caller writes a first-use pin with `pinFirstUseSigner`
 * only after the control message has been authorized (an authorized
 * E2EE.COMMIT), never for E2EE.KEYPACKAGE.  A per-owner promise lane makes
 * that write linearizable, and a changed/deleted/storage-failed key is always
 * locked.
 */

import { fromB64url, toB64url } from './dmCipher';
import {
  GROUP_DEVICE_DIRECTORY_ALGORITHM,
  decodeGroupDeviceDirectoryEntry,
  deriveGroupDeviceId,
  type GroupDeviceDirectorySnapshot,
} from './groupDeviceDirectory';
import {
  parseGroupControlPayload,
  verifyGroupControlPayload,
  type GroupControlPayloadParts,
  type GroupControlRouting,
} from './groupControlPayload';

export type TrustedGroupSignerPin = {
  account: string;
  deviceId: string;
  signerPub: string;
  /** Tombstone used to distinguish deliberate deletion from first use. */
  deleted?: boolean;
  /**
   * How the pin was written: `first-use` (first contact with an account that
   * had no pins, after an authorized control message) or `user-confirmed`
   * (explicit device trust review). Older rows carry no provenance.
   */
  provenance?: TrustedGroupSignerPinProvenance;
};

export type TrustedGroupSignerPinProvenance = 'first-use' | 'user-confirmed';

export interface TrustedGroupSignerStore {
  get(account: string, deviceId: string): Promise<TrustedGroupSignerPin | null>;
  put(pin: TrustedGroupSignerPin): Promise<void>;
  delete?(account: string, deviceId: string): Promise<void>;
  /**
   * True when any pin row (including a tombstone) exists for the account in
   * this owner scope. A store without this method is treated as "account
   * already known", so first-use is never available through it.
   */
  hasAnyForAccount?(account: string): Promise<boolean>;
}

export type TrustedGroupDirectoryValue = {
  account: string;
  deviceId: string;
  algorithm?: string;
  publicKey?: string;
  directoryKey?: string | null;
  trusted?: boolean;
  legacy?: boolean;
  entry?: { signerPub: Uint8Array } | null;
  /** Convenience for test/injected directories that carry the raw signer. */
  signerPub?: Uint8Array;
};

export type TrustedGroupSignerDirectory =
  | GroupDeviceDirectorySnapshot
  | ReadonlyMap<string, TrustedGroupDirectoryValue>
  | readonly TrustedGroupDirectoryValue[]
  | ((account: string, deviceId: string, wireSigner: string) =>
      TrustedGroupDirectoryValue | null | Promise<TrustedGroupDirectoryValue | null>);

export type ResolveTrustedGroupControlInput = {
  account: string;
  deviceId: string;
  /** Wire signer_pub, raw bytes or canonical base64url. */
  wireSigner?: Uint8Array | string;
  /** OGC1 v2 payload and exact delivery routing. Required for trust pinning. */
  payload?: string;
  wirePayload?: string;
  routing?: GroupControlRouting;
  delivery?: {
    payload: string;
    routing?: GroupControlRouting;
    /** Parsed inbound records may carry an explicit locked diagnostic state. */
    locked?: boolean;
    lockReason?: 'missing-account' | 'legacy-ogc1' | 'bad-payload';
  } & Partial<GroupControlRouting>;
  directory: TrustedGroupSignerDirectory;
  store: TrustedGroupSignerStore;
};

export type ResolveResult =
  | {
      status: 'verified';
      trust: 'first-use' | 'pinned';
      parts: GroupControlPayloadParts;
      signer: Uint8Array;
      directoryKey: string;
      account: string;
      deviceId: string;
    }
  | {
      status: 'locked';
      reason:
        | 'missing-account'
        | 'incomplete-directory'
        | 'device-absent'
        | 'unsupported-algorithm'
        | 'bad-directory-entry'
        | 'signer-mismatch'
        | 'bad-signature'
        | 'key-changed'
        | 'trust-store-unavailable'
        | 'untrusted-device'
        | 'legacy-ogc1';
      account?: string;
      deviceId?: string;
    };

function canonicalAccount(account: string): string | null {
  if (typeof account !== 'string') return null;
  const normalized = account.trim().toLowerCase();
  return /^[a-z0-9_.@-]{1,64}$/u.test(normalized) ? normalized : null;
}

function validDeviceId(deviceId: string): boolean {
  return /^[A-Za-z0-9_.-]{1,32}$/u.test(deviceId);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

function wireSignerBytes(wireSigner: Uint8Array | string): { raw: Uint8Array; b64: string } | null {
  const raw = typeof wireSigner === 'string'
    ? fromB64url(wireSigner)
    : new Uint8Array(wireSigner);
  if (!raw || raw.byteLength !== 32) return null;
  const b64 = toB64url(raw);
  if (typeof wireSigner === 'string' && b64 !== wireSigner) return null;
  return { raw, b64 };
}

function rowSignerB64(row: TrustedGroupDirectoryValue): string | null {
  if (row.directoryKey) return row.directoryKey;
  if (row.signerPub?.byteLength === 32) return toB64url(row.signerPub);
  if (row.entry?.signerPub.byteLength === 32) return toB64url(row.entry.signerPub);
  return null;
}

type DirectoryLookup = {
  row: TrustedGroupDirectoryValue | null;
  ownerSeen: boolean;
};

async function lookupDirectory(
  directory: TrustedGroupSignerDirectory,
  account: string,
  deviceId: string,
  wireSigner: string,
): Promise<DirectoryLookup> {
  if (typeof directory === 'function') {
    return { row: await directory(account, deviceId, wireSigner), ownerSeen: false };
  }

  let row: TrustedGroupDirectoryValue | undefined;
  let ownerSeen: boolean;
  if ('bySigner' in directory) {
    row = directory.bySigner.get(wireSigner) as TrustedGroupDirectoryValue | undefined;
    ownerSeen = [...directory.bySigner.values()].some((candidate) =>
      canonicalAccount(candidate.account) === account && candidate.deviceId === deviceId,
    );
  } else if (directory instanceof Map) {
    // The key is intentionally the exact wire signer, never device id.
    row = directory.get(wireSigner);
    ownerSeen = [...directory.values()].some((candidate) =>
      canonicalAccount(candidate.account) === account && candidate.deviceId === deviceId,
    );
  } else if (Array.isArray(directory)) {
    row = directory.find((candidate) => rowSignerB64(candidate) === wireSigner);
    ownerSeen = directory.some((candidate) =>
      canonicalAccount(candidate.account) === account && candidate.deviceId === deviceId,
    );
  } else {
    return { row: null, ownerSeen: false };
  }
  if (!row) return { row: null, ownerSeen };
  const rowKey = rowSignerB64(row);
  if (rowKey !== wireSigner) return { row: null, ownerSeen: true };
  if (canonicalAccount(row.account) !== account || row.deviceId !== deviceId) {
    return { row: null, ownerSeen };
  }
  return { row, ownerSeen: true };
}

const pinQueues = new Map<string, Promise<void>>();

function routingFromDelivery(
  delivery: ResolveTrustedGroupControlInput['delivery'],
): GroupControlRouting | null {
  if (!delivery) return null;
  if (delivery.routing) return delivery.routing;
  if (!delivery.channel || !delivery.kind || !delivery.fromAccount || !delivery.fromDevice) return null;
  if (delivery.kind === 'welcome') {
    if (!delivery.toAccount || !delivery.toDevice) return null;
    return {
      channel: delivery.channel,
      kind: delivery.kind,
      fromAccount: delivery.fromAccount,
      fromDevice: delivery.fromDevice,
      toAccount: delivery.toAccount,
      toDevice: delivery.toDevice,
    };
  }
  return {
    channel: delivery.channel,
    kind: delivery.kind,
    fromAccount: delivery.fromAccount,
    fromDevice: delivery.fromDevice,
  };
}

async function withOwnerLane<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const previous = pinQueues.get(owner) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const current = previous.then(() => gate, () => gate);
  pinQueues.set(owner, current);
  await previous.catch(() => undefined);
  try {
    return await work();
  } finally {
    release();
    if (pinQueues.get(owner) === current) pinQueues.delete(owner);
  }
}

/**
 * Resolve one externally trusted group signer. Never writes a pin: an unpinned
 * device of an account with no pins resolves as `trust: 'first-use'` and the
 * caller decides (after authorization) whether to call `pinFirstUseSigner`.
 */
export async function resolveTrustedGroupControl(
  input: ResolveTrustedGroupControlInput,
): Promise<ResolveResult> {
  const account = canonicalAccount(input.account);
  const deviceId = input.deviceId;
  if (!account) return { status: 'locked', reason: 'missing-account' };
  if (!validDeviceId(deviceId)) return { status: 'locked', reason: 'device-absent', account, deviceId };

  const payload = input.delivery?.payload ?? input.payload ?? input.wirePayload;
  const routing = input.delivery ? routingFromDelivery(input.delivery) : input.routing;
  if (input.delivery?.locked) {
    const reason = input.delivery.lockReason;
    return {
      status: 'locked',
      reason: reason === 'missing-account'
        ? 'missing-account'
        : reason === 'legacy-ogc1'
          ? 'legacy-ogc1'
          : 'bad-signature',
      account,
      deviceId,
    };
  }
  const parsed = payload ? parseGroupControlPayload(payload) : null;
  if (!parsed) return { status: 'locked', reason: 'bad-signature', account, deviceId };
  if (parsed.diagnosticOnly || parsed.version !== 2) {
    return { status: 'locked', reason: 'legacy-ogc1', account, deviceId };
  }
  if (!routing) return { status: 'locked', reason: 'bad-signature', account, deviceId };
  const route = routing;
  if (canonicalAccount(route.fromAccount) !== account || route.fromDevice !== deviceId) {
    return { status: 'locked', reason: 'signer-mismatch', account, deviceId };
  }
  const wire = wireSignerBytes(input.wireSigner ?? parsed.signerPub);
  if (!wire) return { status: 'locked', reason: 'bad-directory-entry', account, deviceId };
  if (!equalBytes(parsed.signerPub, wire.raw)) {
    return { status: 'locked', reason: 'signer-mismatch', account, deviceId };
  }

  const owner = `${account}\u0000${deviceId}`;
  return withOwnerLane(owner, async () => {
    let lookup: DirectoryLookup;
    try {
      lookup = await lookupDirectory(input.directory, account, deviceId, wire.b64);
    } catch {
      return { status: 'locked', reason: 'trust-store-unavailable', account, deviceId };
    }
    const directoryRow = lookup.row;
    if (!directoryRow) {
      return {
        status: 'locked',
        reason: lookup.ownerSeen ? 'signer-mismatch' : 'device-absent',
        account,
        deviceId,
      };
    }
    if (directoryRow.algorithm !== GROUP_DEVICE_DIRECTORY_ALGORITHM) {
      return { status: 'locked', reason: 'unsupported-algorithm', account, deviceId };
    }
    if (directoryRow.legacy) {
      return { status: 'locked', reason: 'unsupported-algorithm', account, deviceId };
    }
    if (directoryRow.trusted !== true) {
      return { status: 'locked', reason: 'bad-directory-entry', account, deviceId };
    }
    const directoryEntry = directoryRow.publicKey
      ? decodeGroupDeviceDirectoryEntry(directoryRow.publicKey)
      : null;
    if (!directoryEntry || toB64url(directoryEntry.signerPub) !== wire.b64) {
      return { status: 'locked', reason: 'bad-directory-entry', account, deviceId };
    }
    const derivedDeviceId = await deriveGroupDeviceId(directoryEntry);
    if (derivedDeviceId !== deviceId) {
      return { status: 'locked', reason: 'bad-directory-entry', account, deviceId };
    }
    const directoryKey = rowSignerB64(directoryRow);
    if (directoryKey !== wire.b64) return { status: 'locked', reason: 'signer-mismatch', account, deviceId };

    // Signature verification happens before any first-use write. This keeps a
    // malformed or replayed payload from poisoning the local owner pin.
    const verifiedParts = await verifyGroupControlPayload(payload!, route, wire.raw);
    if (!verifiedParts) return { status: 'locked', reason: 'bad-signature', account, deviceId };

    let pin: TrustedGroupSignerPin | null;
    try {
      pin = await input.store.get(account, deviceId);
    } catch {
      return { status: 'locked', reason: 'trust-store-unavailable', account, deviceId };
    }
    if (pin?.deleted) return { status: 'locked', reason: 'device-absent', account, deviceId };
    if (pin) {
      const pinned = fromB64url(pin.signerPub);
      if (!pinned || toB64url(pinned) !== pin.signerPub || !equalBytes(pinned, wire.raw)) {
        return { status: 'locked', reason: 'key-changed', account, deviceId };
      }
      return {
        status: 'verified',
        trust: 'pinned',
        parts: verifiedParts,
        signer: wire.raw,
        directoryKey: wire.b64,
        account,
        deviceId,
      };
    }

    // No pin for this device. First-use is only for first contact: an account
    // that already has any pin row must have every new device confirmed.
    let accountKnown: boolean;
    try {
      accountKnown = input.store.hasAnyForAccount
        ? await input.store.hasAnyForAccount(account)
        : true;
    } catch {
      return { status: 'locked', reason: 'trust-store-unavailable', account, deviceId };
    }
    if (accountKnown) return { status: 'locked', reason: 'untrusted-device', account, deviceId };
    return {
      status: 'verified',
      trust: 'first-use',
      parts: verifiedParts,
      signer: wire.raw,
      directoryKey: wire.b64,
      account,
      deviceId,
    };
  });
}

/**
 * Write a first-use pin for a resolution that was `trust: 'first-use'`. Call
 * only after the control message has been authorized (never for KEYPACKAGE).
 * Re-checks, inside the owner lane, that the device is still unpinned and that
 * the account still has no pins, so a concurrent first contact cannot add a
 * second device for the same account.
 */
export async function pinFirstUseSigner(
  store: TrustedGroupSignerStore,
  resolution: { account: string; deviceId: string; directoryKey: string },
): Promise<'pinned' | 'already-pinned' | 'blocked'> {
  const account = canonicalAccount(resolution.account);
  const deviceId = resolution.deviceId;
  const signer = fromB64url(resolution.directoryKey);
  if (!account || !validDeviceId(deviceId) || !signer || signer.byteLength !== 32
    || toB64url(signer) !== resolution.directoryKey || !store.hasAnyForAccount) return 'blocked';
  return withOwnerLane(`first-use\u0000${account}`, async () => {
    try {
      const pin = await store.get(account, deviceId);
      if (pin) return pin.deleted !== true && pin.signerPub === resolution.directoryKey ? 'already-pinned' : 'blocked';
      if (await store.hasAnyForAccount!(account)) return 'blocked';
      await store.put({ account, deviceId, signerPub: resolution.directoryKey, provenance: 'first-use' });
      return 'pinned';
    } catch {
      return 'blocked';
    }
  });
}

/**
 * Run a pin-store write for `account` inside the same per-account lane that
 * `pinFirstUseSigner` uses. Explicit device-trust confirmation and tombstones
 * go through here so a concurrent first-use pin cannot observe "no pins for
 * this account" while another device of that account is being written.
 */
export async function withAccountPinLane<T>(account: string, work: () => Promise<T>): Promise<T> {
  const canonical = canonicalAccount(account);
  if (!canonical) throw new Error('invalid-account');
  return withOwnerLane(`first-use\u0000${canonical}`, work);
}

/** Small in-memory store used by focused tests and embedders with their own IDB seam. */
export function createInMemoryTrustedGroupSignerStore(options: { delayMs?: number } = {}): TrustedGroupSignerStore {
  const pins = new Map<string, TrustedGroupSignerPin>();
  const delay = Math.max(0, Math.floor(options.delayMs ?? 0));
  const wait = async () => {
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
  };
  const key = (account: string, deviceId: string) => `${account}\u0000${deviceId}`;
  return {
    async get(account, deviceId) {
      await wait();
      const pin = pins.get(key(account, deviceId));
      return pin ? { ...pin } : null;
    },
    async put(pin) {
      await wait();
      pins.set(key(pin.account, pin.deviceId), { ...pin });
    },
    async hasAnyForAccount(account) {
      await wait();
      for (const pin of pins.values()) if (pin.account === account) return true;
      return false;
    },
    async delete(account, deviceId) {
      await wait();
      const current = pins.get(key(account, deviceId));
      pins.set(key(account, deviceId), {
        account,
        deviceId,
        signerPub: current?.signerPub ?? '',
        deleted: true,
      });
    },
  };
}
