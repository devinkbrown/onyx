// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Packet-B inbound group-control adapter.
 *
 * This is the narrow seam between IRC delivery and the in-memory
 * `GroupSession` state machine.  It intentionally retains only authenticated
 * control bytes while a commit and its target welcome are reordered.  Raw
 * epoch keys are produced by `openGroupWelcome` for one call only and are
 * handed immediately to `GroupSession`; they are never returned or queued.
 */

import type { IRCMessage } from '@/lib/irc/types';

import {
  parseGroupControlDelivery,
  type GroupControlDelivery,
} from './groupControlInbound';
import {
  buildGroupCommitContext,
  decodeGroupCommit,
  encodeGroupCommit,
  hashGroupCommit,
  type GroupCommit,
} from './groupCommit';
import {
  consumeOpenedGroupWelcome,
  decodeGroupWelcome,
  openGroupWelcome,
  type OpenedGroupWelcome,
} from './groupWelcome';
import {
  GroupSession,
  type GroupSessionApplyResult,
  type GroupSessionBootstrapResult,
  type VerifiedGroupEpochMaterial,
} from './groupSession';
import {
  pinFirstUseSigner,
  resolveTrustedGroupControl,
  type ResolveResult,
  type TrustedGroupSignerDirectory,
  type TrustedGroupSignerStore,
} from './trustedGroupSigner';
import type { GroupControlPayloadParts, GroupControlRouting } from './groupControlPayload';
import {
  collectGroupDeviceDirectorySnapshot,
  type GroupDeviceDirectoryCollector,
  type GroupDeviceDirectorySnapshot,
} from './groupDeviceDirectory';

export const GROUP_CONTROL_ADAPTER_MAX_PENDING = 64;
export const GROUP_CONTROL_ADAPTER_MAX_PENDING_PER_SENDER = 8;

export type GroupControlAdapterStatus = 'ignored' | 'locked' | 'queued' | 'applied' | 'rejected';

/** Reasons deliberately contain no wire/body/key material. */
export type GroupControlAdapterReason =
  | 'malformed-delivery'
  | 'locked-delivery'
  | 'directory-unavailable'
  | 'directory-incomplete'
  | 'trust-failed'
  | 'session-unavailable'
  | 'key-package'
  | 'duplicate'
  | 'equivocation'
  | 'evicted'
  | 'invalid-commit'
  | 'invalid-welcome'
  | 'unverified-control'
  | 'epoch-gap'
  | 'recipient-key-unavailable'
  | 'welcome-open-failed'
  | 'welcome-stage-failed'
  | 'commit-apply-failed'
  | 'destroyed'
  | 'stale'
  | 'internal-error'
  | 'author-unauthorized';

export type GroupControlAdapterOutcome = {
  status: GroupControlAdapterStatus;
  reason?: GroupControlAdapterReason;
  /** Safe routing metadata only; no payload, key, or plaintext is returned. */
  room?: string;
  fromAccount?: string;
  fromDevice?: string;
  epoch?: number;
};

/** Private callback evidence from the verified GroupSession state transition.
 * This is never rendered or emitted as an Elm event. */
export type GroupControlAppliedEvidence = {
  readonly room: string; readonly fromAccount: string; readonly fromDevice: string;
  readonly epoch: number; readonly commitId: Uint8Array; readonly commitHash: Uint8Array;
  readonly priorEpoch: number; readonly priorCommitHash: Uint8Array; readonly membershipDigest: Uint8Array;
  readonly newEpochKeyCommitment: Uint8Array; readonly inputKind: 'commit' | 'welcome';
  readonly signedCommitPayload: string;
  readonly acceptedSignerPublicKey?: Uint8Array;
  readonly acceptedSignerTrust?: 'first-use' | 'pinned';
};
export type VerifiedGroupCommitCandidate = { readonly room: string; readonly fromAccount: string; readonly fromDevice: string; readonly commit: GroupCommit; readonly commitHash: Uint8Array;
  /**
   * Present only for genuine first contact: the signer verified against the
   * authenticated directory but is not pinned yet, and its account has no
   * pins. The authorizer may treat exactly this signer as provisionally
   * trusted; the adapter writes the `first-use` pin only after it returns true.
   */
  readonly firstUseSignerPub?: string };

function zeroCommitRecord(record: GroupCommit): void {
  record.priorCommitHash.fill(0);
  record.commitId.fill(0);
  record.membershipDigest.fill(0);
  record.newEpochKeyCommitment.fill(0);
}

export type GroupControlSession = Pick<
  GroupSession,
  'room' | 'account' | 'deviceId' | 'stageVerifiedWelcome' | 'applyVerifiedCommit'
> & Partial<Pick<GroupSession, 'applyVerifiedPair'>>;

export type GroupControlDirectory =
  | GroupDeviceDirectorySnapshot
  | TrustedGroupSignerDirectory
  | GroupDeviceDirectoryCollector
  | readonly string[];

export type GroupControlSessionAdapterOptions = {
  /** Resolve the local in-memory room session. */
  sessionForRoom: (room: string) => GroupControlSession | null | undefined | Promise<GroupControlSession | null | undefined>;
  /** Return a complete authenticated ODD1 snapshot for the advertised owner. */
  directoryForAccount: (account: string) => GroupControlDirectory | null | undefined | Promise<GroupControlDirectory | null | undefined>;
  trustedSignerStore: TrustedGroupSignerStore;
  /** Resolve the non-extractable P-256 private key for the local target device. */
  recipientPrivateKeyFor: (account: string, deviceId: string) => CryptoKey | null | undefined | Promise<CryptoKey | null | undefined>;
  /**
   * Optional local identity used to bind genesis bootstrap to this recipient.
   * When omitted, welcome routing targets are used.
   */
  localIdentity?: { account: string; deviceId: string };
  /**
   * Transfer a bootstrapped session exactly once. Return false to reject
   * (stale). The adapter never retains the session after this call.
   */
  adoptBootstrappedSession?: (session: GroupSession) => boolean | Promise<boolean>;
  /** Called synchronously with copies before the adapter zeroes apply results. */
  onAppliedEvidence?: (evidence: GroupControlAppliedEvidence) => void | Promise<void>;
  /** Private provider escrow hook; called only after the pure session verifies key commitment. */
  onVerifiedEpochMaterial?: (input: { material: VerifiedGroupEpochMaterial; evidence: GroupControlAppliedEvidence }) => void | Promise<void>;
  /** Current server-authorized room membership fact. Called only after OGC1 and directory verification. */
  onVerifiedCommit?: (candidate: VerifiedGroupCommitCandidate) => boolean | 'checkpoint-required' | Promise<boolean | 'checkpoint-required'>;
};

export type GroupControlSessionAdapter = {
  accept(message: IRCMessage | string): Promise<GroupControlAdapterOutcome>;
  retryPendingBootstrap(commitHashHex: string): Promise<GroupControlAdapterOutcome>;
  destroy(): Promise<void>;
  readonly isDestroyed: boolean;
};

type SafeVerifiedResolution = Extract<ResolveResult, { status: 'verified' }>;

type SafePart = {
  command: GroupControlDelivery['command'];
  routing: GroupControlRouting;
  payload: string;
  parts: GroupControlPayloadParts;
  /** Exact signed body copy. This is control/ciphertext, never a room key. */
  body: Uint8Array;
  resolution: SafeVerifiedResolution;
  checkpointRequired?: boolean;
  checkpointExpiresAt?: number;
  /**
   * Set on a `first-use` commit once its author is authorized for first
   * contact (an outright authorized remote account, or an explicitly approved
   * checkpoint). The `first-use` pin is written only after the pair's
   * commit/welcome has fully verified, immediately before the state swap.
   */
  firstUseApproved?: boolean;
};

type PendingPair = {
  key: string;
  room: string;
  fromAccount: string;
  fromDevice: string;
  epoch: number;
  sequence: number;
  commit?: SafePart;
  welcome?: SafePart;
};

type CompletedPair = {
  key: string;
  sequence: number;
  commitPayload: string;
  welcomePayload: string;
  outcome: GroupControlAdapterOutcome;
};

type InFlightPair = {
  commitPayload: string;
  welcomePayload: string;
  promise: Promise<GroupControlAdapterOutcome>;
};

function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let different = 0;
  for (let index = 0; index < a.byteLength; index += 1) different |= a[index]! ^ b[index]!;
  return different === 0;
}

function canonicalAccount(account: string): string {
  return account.trim().toLowerCase();
}

function safeMetadata(pair: Pick<PendingPair, 'room' | 'fromAccount' | 'fromDevice' | 'epoch'>): Pick<GroupControlAdapterOutcome, 'room' | 'fromAccount' | 'fromDevice' | 'epoch'> {
  return {
    room: pair.room,
    fromAccount: pair.fromAccount,
    fromDevice: pair.fromDevice,
    epoch: pair.epoch,
  };
}

function outcome(
  status: GroupControlAdapterStatus,
  reason?: GroupControlAdapterReason,
  metadata?: Pick<PendingPair, 'room' | 'fromAccount' | 'fromDevice' | 'epoch'>,
): GroupControlAdapterOutcome {
  return {
    status,
    ...(reason ? { reason } : {}),
    ...(metadata ? safeMetadata(metadata) : {}),
  };
}

function zeroResolution(resolution: SafeVerifiedResolution): void {
  resolution.parts.body.fill(0);
  resolution.parts.signerPub.fill(0);
  resolution.parts.signature.fill(0);
  resolution.signer.fill(0);
}

function zeroPart(part: SafePart | undefined): void {
  if (!part) return;
  part.body.fill(0);
  part.parts.body.fill(0);
  part.parts.signerPub.fill(0);
  part.parts.signature.fill(0);
  zeroResolution(part.resolution);
}

function zeroPair(pair: PendingPair | undefined): void {
  if (!pair) return;
  zeroPart(pair.commit);
  zeroPart(pair.welcome);
}

function zeroOpenedWelcome(opened: OpenedGroupWelcome | null): void {
  if (!opened) return;
  opened.commitId.fill(0);
  opened.membershipDigest.fill(0);
  opened.epochKey.fill(0);
  opened.context.fill(0);
  opened.bodyDigest.fill(0);
}

/** Consume any still-live capability and zero both the consumed snapshot and
 * the public frozen object held by the adapter. */
function consumeAndZeroOpenedWelcome(opened: OpenedGroupWelcome | null): void {
  if (!opened) return;
  const consumed = consumeOpenedGroupWelcome(opened);
  zeroOpenedWelcome(consumed);
  zeroOpenedWelcome(opened);
}

function zeroApplyResult(result: GroupSessionApplyResult | GroupSessionBootstrapResult): void {
  if (!result.ok) return;
  result.commitHash.fill(0);
  result.commitId.fill(0);
}

function copyResolution(resolution: SafeVerifiedResolution): SafeVerifiedResolution {
  return {
    status: 'verified',
    trust: resolution.trust,
    parts: {
      version: resolution.parts.version,
      kind: resolution.parts.kind,
      epoch: resolution.parts.epoch,
      body: copyBytes(resolution.parts.body),
      signerPub: copyBytes(resolution.parts.signerPub),
      signature: copyBytes(resolution.parts.signature),
      ...(resolution.parts.diagnosticOnly ? { diagnosticOnly: true } : {}),
    },
    signer: copyBytes(resolution.signer),
    directoryKey: resolution.directoryKey,
    account: resolution.account,
    deviceId: resolution.deviceId,
  };
}

function isSnapshot(value: unknown): value is GroupDeviceDirectorySnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<GroupDeviceDirectorySnapshot>;
  return typeof candidate.account === 'string'
    && Array.isArray(candidate.devices)
    && Array.isArray(candidate.trusted)
    && candidate.bySigner instanceof Map;
}

function isCollector(value: unknown): value is GroupDeviceDirectoryCollector {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<GroupDeviceDirectoryCollector>;
  return typeof candidate.complete === 'function' && typeof candidate.finish === 'function';
}

/** A directory callback must return a complete snapshot, never a partial list. */
async function completeDirectory(
  value: GroupControlDirectory | null | undefined,
  account: string,
): Promise<GroupDeviceDirectorySnapshot | TrustedGroupSignerDirectory | null> {
  if (value === null || value === undefined) return null;
  if (isSnapshot(value)) {
    return canonicalAccount(value.account) === account ? value : null;
  }
  if (isCollector(value)) {
    const snapshot = await value.complete();
    return snapshot && canonicalAccount(snapshot.account) === account ? snapshot : null;
  }
  // An array of reply-body lines is accepted only when it contains a complete
  // DEVICE…END collector transcript.  It cannot be mistaken for a directory
  // row list or a partially authenticated snapshot.
  if (Array.isArray(value) && value.every((line) => typeof line === 'string')) {
    const snapshot = await collectGroupDeviceDirectorySnapshot(value);
    return snapshot && canonicalAccount(snapshot.account) === account ? snapshot : null;
  }
  // TrustedGroupSignerDirectory also permits a resolver function or a map. A
  // function is already the complete authenticated lookup seam; maps are
  // accepted as immutable snapshots only by the signer resolver itself.
  return value as TrustedGroupSignerDirectory;
}

function bodyAsText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Decode only canonical OGCMT2 bodies (raw bytes or a canonical b64url body). */
function canonicalCommitBody(body: Uint8Array): boolean {
  const raw = decodeGroupCommit(body);
  if (raw) {
    const encoded = encodeGroupCommit(raw);
    return encoded !== null && equalBytes(encoded, body);
  }
  const text = bodyAsText(body);
  if (!text) return false;
  const decoded = decodeGroupCommit(text);
  return decoded !== null;
}

function canonicalWelcomeWire(body: Uint8Array): string | Uint8Array | null {
  if (decodeGroupWelcome(body)) return copyBytes(body);
  const text = bodyAsText(body);
  return text && decodeGroupWelcome(text) ? text : null;
}

function isCommit(part: SafePart): boolean { return part.command === 'E2EE.COMMIT' && part.routing.kind === 'commit'; }
function isWelcome(part: SafePart): boolean { return part.command === 'E2EE.WELCOME' && part.routing.kind === 'welcome'; }

function pairKey(delivery: GroupControlDelivery): PendingPair {
  const room = delivery.channel;
  const fromAccount = canonicalAccount(delivery.fromAccount);
  const fromDevice = delivery.fromDevice;
  const epoch = delivery.payloadParts?.epoch ?? 0;
  return {
    key: `${room}\u0000${fromAccount}\u0000${fromDevice}\u0000${epoch}`,
    room,
    fromAccount,
    fromDevice,
    epoch,
    sequence: 0,
  };
}

function samePart(existing: SafePart, payload: string): boolean {
  return existing.payload === payload;
}

function controlPart(
  delivery: GroupControlDelivery,
  resolution: SafeVerifiedResolution,
): SafePart {
  return {
    command: delivery.command,
    routing: {
      channel: delivery.channel,
      kind: delivery.kind,
      fromAccount: delivery.fromAccount,
      fromDevice: delivery.fromDevice,
      ...(delivery.kind === 'welcome'
        ? { toAccount: delivery.toAccount, toDevice: delivery.toDevice }
        : {}),
    },
    payload: delivery.payload,
    parts: {
      version: resolution.parts.version,
      kind: resolution.parts.kind,
      epoch: resolution.parts.epoch,
      body: copyBytes(resolution.parts.body),
      signerPub: copyBytes(resolution.parts.signerPub),
      signature: copyBytes(resolution.parts.signature),
      ...(resolution.parts.diagnosticOnly ? { diagnosticOnly: true } : {}),
    },
    body: copyBytes(resolution.parts.body),
    resolution: copyResolution(resolution),
  };
}

/**
 * Build the inbound Packet-B adapter. Every externally visible operation is
 * fail-closed and returns a discriminated outcome instead of throwing.
 */
export function createGroupControlSessionAdapter(
  options: GroupControlSessionAdapterOptions,
): GroupControlSessionAdapter {
  const pending = new Map<string, PendingPair>();
  const completed = new Map<string, CompletedPair>();
  const inFlight = new Map<string, InFlightPair>();
  const activePairs = new Map<string, PendingPair>();
  const lanes = new Map<string, Promise<void>>();
  const abortController = new AbortController();
  const bootstrapApprovals = new Map<string, number>();
  let sequence = 0;
  let destroyed = false;
  let destroyPromise: Promise<void> | null = null;

  function removeCompletedOldest(): void {
    while (completed.size > GROUP_CONTROL_ADAPTER_MAX_PENDING) {
      let oldest: CompletedPair | undefined;
      for (const entry of completed.values()) {
        if (!oldest || entry.sequence < oldest.sequence) oldest = entry;
      }
      if (!oldest) break;
      completed.delete(oldest.key);
    }
  }

  function rememberCompleted(
    pair: PendingPair,
    commitPayload: string,
    welcomePayload: string,
    result: GroupControlAdapterOutcome,
  ): void {
    if (destroyed) return;
    completed.set(pair.key, {
      key: pair.key,
      sequence: ++sequence,
      commitPayload,
      welcomePayload,
      outcome: { ...result },
    });
    removeCompletedOldest();
  }

  function zeroPendingEntry(key: string): void {
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    zeroPair(entry);
  }

  function allLiveEntries(): Map<string, PendingPair> {
    const entries = new Map<string, PendingPair>();
    for (const entry of pending.values()) entries.set(entry.key, entry);
    for (const entry of activePairs.values()) entries.set(entry.key, entry);
    return entries;
  }

  function senderBucket(pair: Pick<PendingPair, 'fromAccount' | 'fromDevice'>): string {
    return `${pair.fromAccount}\u0000${pair.fromDevice}`;
  }

  function oldestInBucket(bucket: string): PendingPair | undefined {
    let oldest: PendingPair | undefined;
    for (const entry of pending.values()) {
      if (senderBucket(entry) !== bucket) continue;
      if (!oldest || entry.sequence < oldest.sequence) oldest = entry;
    }
    return oldest;
  }

  function oldestPending(): PendingPair | undefined {
    let oldest: PendingPair | undefined;
    for (const entry of pending.values()) {
      if (!oldest || entry.sequence < oldest.sequence) oldest = entry;
    }
    return oldest;
  }

  /**
   * Bound all live pair ownership, not just the reorder map.  Active pairs
   * remain non-evictable while cryptography/session callbacks are running;
   * pending entries are evicted oldest-first, and an admission that cannot fit
   * without evicting an active pair is rejected by the caller.
   */
  function enforceBounds(pair: PendingPair): boolean {
    const now = Date.now();
    for (const [key, expiry] of bootstrapApprovals) if (expiry <= now) bootstrapApprovals.delete(key);
    for (const entry of [...pending.values()]) if (entry.commit?.checkpointRequired && (entry.commit.checkpointExpiresAt ?? 0) <= now) zeroPendingEntry(entry.key);
    const checkpointPairs = [...allLiveEntries().values()].filter((entry) => entry.commit?.checkpointRequired);
    if (checkpointPairs.length > 8 || checkpointPairs.some((entry) => new TextEncoder().encode(`${entry.commit?.payload ?? ''}${entry.welcome?.payload ?? ''}`).byteLength > 64 * 1024)) return false;
    const bucket = senderBucket(pair);
    while ([...allLiveEntries().values()].filter((entry) => senderBucket(entry) === bucket).length > GROUP_CONTROL_ADAPTER_MAX_PENDING_PER_SENDER) {
      const oldest = oldestInBucket(bucket);
      if (!oldest) return false;
      zeroPendingEntry(oldest.key);
    }
    while (allLiveEntries().size > GROUP_CONTROL_ADAPTER_MAX_PENDING) {
      const oldest = oldestPending();
      if (!oldest) return false;
      zeroPendingEntry(oldest.key);
    }
    return pending.has(pair.key) || activePairs.has(pair.key);
  }

  function appendLane<T>(lane: string, work: () => Promise<T>): Promise<T> {
    const previous = lanes.get(lane) ?? Promise.resolve();
    // Keep only a settled tail promise in the lane map. A gate that waits for
    // the work to release itself would deadlock the first operation; chaining
    // the work directly gives deterministic FIFO admission without a cycle.
    const result = previous.then(work, work);
    const tail = result.then(() => undefined, () => undefined);
    lanes.set(lane, tail);
    void tail.finally(() => {
      if (lanes.get(lane) === tail) lanes.delete(lane);
    });
    return result;
  }

  async function mapSessionResult(result: GroupSessionApplyResult, pair: PendingPair): Promise<GroupControlAdapterOutcome> {
    if (result.ok) {
      const record = pair.commit ? decodeGroupCommit(pair.commit.body) ?? decodeGroupCommit(new TextDecoder().decode(pair.commit.body)) : null;
      if (record) await options.onAppliedEvidence?.({ room: pair.room, fromAccount: pair.fromAccount, fromDevice: pair.fromDevice,
        epoch: Number(result.epoch), commitId: copyBytes(result.commitId), commitHash: copyBytes(result.commitHash),
        priorEpoch: Number(record.priorEpoch), priorCommitHash: copyBytes(record.priorCommitHash), membershipDigest: copyBytes(record.membershipDigest),
        newEpochKeyCommitment: copyBytes(record.newEpochKeyCommitment), inputKind: pair.welcome ? 'welcome' : 'commit', signedCommitPayload: pair.commit?.payload ?? '',
        ...(pair.commit?.resolution.signer ? { acceptedSignerPublicKey: copyBytes(pair.commit.resolution.signer) } : {}),
        ...(pair.commit?.resolution.trust ? { acceptedSignerTrust: pair.commit.resolution.trust } : {}) });
      record?.commitId.fill(0); record?.priorCommitHash.fill(0); record?.membershipDigest.fill(0); record?.newEpochKeyCommitment.fill(0);
      return outcome('applied', undefined, pair);
    }
    if (result.reason === 'destroyed' || destroyed) return outcome('ignored', 'destroyed', pair);
    if (result.reason === 'epoch-gap' || result.reason === 'welcome-epoch-mismatch') {
      return outcome('queued', 'epoch-gap', pair);
    }
    if (result.reason === 'invalid-welcome' || result.reason === 'unverified-control'
      || result.reason === 'welcome-target-mismatch' || result.reason === 'welcome-replay'
      || result.reason === 'welcome-mismatch') {
      return outcome('rejected', 'welcome-stage-failed', pair);
    }
    return outcome('rejected', 'commit-apply-failed', pair);
  }

  /**
   * Per-pair first-use gate. A `first-use` commit that was approved for first
   * contact is pinned only here: after the welcome opened and the session has
   * verified the commit, its key commitment and membership, and immediately
   * before the state swap (GroupSession calls the epoch-material hook at that
   * point). A blocked pin aborts the pair's signal, so the session returns
   * before installing the epoch, nothing is escrowed, and no bootstrapped
   * session is adopted. A first-use commit that was never approved is not
   * pinned here either.
   */
  type FirstUseGate = { readonly signal: AbortSignal; blocked: boolean; admit(): Promise<boolean>; dispose(): void };
  function firstUseGate(commit: SafePart): FirstUseGate {
    const local = new AbortController();
    const relay = () => local.abort();
    if (abortController.signal.aborted) local.abort();
    else abortController.signal.addEventListener('abort', relay, { once: true });
    let admitted: Promise<boolean> | null = null;
    const gate: FirstUseGate = {
      signal: local.signal,
      blocked: false,
      admit() {
        admitted ??= (async () => {
          if (commit.resolution.trust !== 'first-use' || commit.firstUseApproved !== true) return true;
          let result: 'pinned' | 'already-pinned' | 'blocked';
          try { result = await pinFirstUseSigner(options.trustedSignerStore, commit.resolution); }
          catch { result = 'blocked'; }
          if (result !== 'blocked') return true;
          gate.blocked = true;
          local.abort();
          return false;
        })();
        return admitted;
      },
      dispose() { abortController.signal.removeEventListener('abort', relay); },
    };
    return gate;
  }

  async function bootstrapOpenedPair(
    pair: PendingPair,
    commit: SafePart,
    welcome: SafePart,
    opened: OpenedGroupWelcome,
    gate: FirstUseGate,
  ): Promise<GroupControlAdapterOutcome> {
    const localAccount = options.localIdentity?.account
      ?? canonicalAccount(welcome.routing.toAccount ?? '');
    const localDevice = options.localIdentity?.deviceId
      ?? welcome.routing.toDevice ?? '';
    if (options.localIdentity) {
      const targetAccount = canonicalAccount(welcome.routing.toAccount ?? '');
      if (targetAccount !== canonicalAccount(options.localIdentity.account)
        || welcome.routing.toDevice !== options.localIdentity.deviceId) {
        return outcome('rejected', 'welcome-stage-failed', pair);
      }
    }
    if (!localAccount || !localDevice) return outcome('rejected', 'welcome-stage-failed', pair);
    if (destroyed) return outcome('ignored', 'destroyed', pair);
    const escrow = async (material: VerifiedGroupEpochMaterial) => {
      if (!await gate.admit()) return;
      if (!options.onVerifiedEpochMaterial) return;
      const record = pair.commit ? decodeGroupCommit(pair.commit.body) ?? decodeGroupCommit(new TextDecoder().decode(pair.commit.body)) : null;
      if (!record) throw new Error('invalid-commit');
      const evidence: GroupControlAppliedEvidence = { room: pair.room, fromAccount: pair.fromAccount, fromDevice: pair.fromDevice,
        epoch: Number(material.epoch), commitId: copyBytes(material.commitId), commitHash: copyBytes(material.commitHash),
        priorEpoch: Number(record.priorEpoch), priorCommitHash: copyBytes(record.priorCommitHash), membershipDigest: copyBytes(material.membershipDigest),
        newEpochKeyCommitment: copyBytes(record.newEpochKeyCommitment), inputKind: 'welcome', signedCommitPayload: pair.commit?.payload ?? '',
        ...(pair.commit?.resolution.signer ? { acceptedSignerPublicKey: copyBytes(pair.commit.resolution.signer) } : {}),
        ...(pair.commit?.resolution.trust ? { acceptedSignerTrust: pair.commit.resolution.trust } : {}) };
      try { await options.onVerifiedEpochMaterial({ material, evidence }); }
      finally { evidence.commitId.fill(0); evidence.commitHash.fill(0); evidence.priorCommitHash.fill(0); evidence.membershipDigest.fill(0);
        evidence.newEpochKeyCommitment.fill(0); evidence.acceptedSignerPublicKey?.fill(0); record.commitId.fill(0); record.priorCommitHash.fill(0);
        record.membershipDigest.fill(0); record.newEpochKeyCommitment.fill(0); }
    };
    let bootstrapped: GroupSessionBootstrapResult;
    try {
      if (pair.epoch === 1) {
        bootstrapped = await GroupSession.bootstrapVerifiedGenesis({
          opened,
          welcomeResolution: welcome.resolution,
          welcomeRouting: welcome.routing,
          commitResolution: commit.resolution,
          commitRouting: commit.routing,
          room: pair.room,
          account: localAccount,
          deviceId: localDevice,
          signal: gate.signal,
          onVerifiedEpochMaterial: escrow,
        });
      } else {
        bootstrapped = await GroupSession.bootstrapVerifiedEpoch({
          opened,
          welcomeResolution: welcome.resolution,
          welcomeRouting: welcome.routing,
          commitResolution: commit.resolution,
          commitRouting: commit.routing,
          room: pair.room,
          account: localAccount,
          deviceId: localDevice,
          expectedEpoch: pair.epoch,
          signal: gate.signal,
          onVerifiedEpochMaterial: escrow,
        });
      }
    } catch {
      if (gate.blocked && !destroyed) return outcome('locked', 'trust-failed', pair);
      return destroyed
        ? outcome('ignored', 'destroyed', pair)
        : outcome('rejected', 'commit-apply-failed', pair);
    }
    if (!bootstrapped.ok) {
      if (gate.blocked && !destroyed) return outcome('locked', 'trust-failed', pair);
      return await mapSessionResult(bootstrapped, pair);
    }
    if (gate.blocked || !await gate.admit()) {
      // Defensive: a session that verified without reaching the hook is
      // still pinned (or refused) before it can be adopted.
      if (!bootstrapped.session.isDestroyed) bootstrapped.session.destroy();
      zeroApplyResult(bootstrapped);
      return destroyed ? outcome('ignored', 'destroyed', pair) : outcome('locked', 'trust-failed', pair);
    }
    let adopted = false;
    try {
      if (options.adoptBootstrappedSession) {
        adopted = await options.adoptBootstrappedSession(bootstrapped.session) === true;
      }
    } catch {
      adopted = false;
    }
    if (!adopted) {
      if (!bootstrapped.session.isDestroyed) bootstrapped.session.destroy();
      zeroApplyResult(bootstrapped);
      return destroyed ? outcome('ignored', 'destroyed', pair) : outcome('ignored', 'stale', pair);
    }
    const genesisRecord = pair.commit ? decodeGroupCommit(pair.commit.body) ?? decodeGroupCommit(new TextDecoder().decode(pair.commit.body)) : null;
    if (genesisRecord) await options.onAppliedEvidence?.({ room: pair.room, fromAccount: pair.fromAccount, fromDevice: pair.fromDevice,
      epoch: Number(bootstrapped.epoch), commitId: copyBytes(bootstrapped.commitId), commitHash: copyBytes(bootstrapped.commitHash),
      priorEpoch: Number(genesisRecord.priorEpoch), priorCommitHash: copyBytes(genesisRecord.priorCommitHash), membershipDigest: copyBytes(genesisRecord.membershipDigest),
      newEpochKeyCommitment: copyBytes(genesisRecord.newEpochKeyCommitment), inputKind: 'welcome', signedCommitPayload: pair.commit?.payload ?? '',
      ...(pair.commit?.resolution.signer ? { acceptedSignerPublicKey: copyBytes(pair.commit.resolution.signer) } : {}),
      ...(pair.commit?.resolution.trust ? { acceptedSignerTrust: pair.commit.resolution.trust } : {}) });
    genesisRecord?.commitId.fill(0); genesisRecord?.priorCommitHash.fill(0); genesisRecord?.membershipDigest.fill(0); genesisRecord?.newEpochKeyCommitment.fill(0);
    const result = outcome('applied', undefined, pair);
    zeroApplyResult(bootstrapped);
    return result;
  }

  async function processPair(pair: PendingPair): Promise<GroupControlAdapterOutcome> {
    const metadata = safeMetadata(pair);
    if (destroyed) return outcome('ignored', 'destroyed', pair);
    const commit = pair.commit;
    const welcome = pair.welcome;
    if (!commit || !welcome || !isCommit(commit) || !isWelcome(welcome)) {
      return { status: 'rejected', reason: 'internal-error', ...metadata };
    }
    let session: GroupControlSession | null | undefined;
    try {
      session = await options.sessionForRoom(pair.room);
    } catch {
      return outcome('locked', 'session-unavailable', pair);
    }
    if (destroyed) return outcome('ignored', 'destroyed', pair);
    if (session && typeof session.account === 'string' && typeof session.deviceId === 'string') {
      const targetAccount = canonicalAccount(welcome.routing.toAccount ?? '');
      if (targetAccount !== canonicalAccount(session.account) || welcome.routing.toDevice !== session.deviceId) {
        return outcome('rejected', 'welcome-stage-failed', pair);
      }
    }

    const welcomeWire = canonicalWelcomeWire(welcome.body);
    if (!welcomeWire) return outcome('rejected', 'invalid-welcome', pair);
    let recipientPrivateKey: CryptoKey | null | undefined;
    try {
      recipientPrivateKey = await options.recipientPrivateKeyFor(
        canonicalAccount(welcome.routing.toAccount ?? ''),
        welcome.routing.toDevice ?? '',
      );
    } catch {
      return outcome('locked', 'recipient-key-unavailable', pair);
    }
    if (!recipientPrivateKey) return outcome('locked', 'recipient-key-unavailable', pair);
    if (destroyed) return outcome('ignored', 'destroyed', pair);

    const commitRecord = decodeCommitRecord(commit.body);
    if (!commitRecord) return outcome('rejected', 'invalid-commit', pair);
    let opened: OpenedGroupWelcome | null;
    try {
      opened = await openGroupWelcome({
        wire: welcomeWire,
        room: pair.room,
        fromAccount: welcome.routing.fromAccount,
        fromDevice: welcome.routing.fromDevice,
        toAccount: welcome.routing.toAccount ?? '',
        toDevice: welcome.routing.toDevice ?? '',
        epoch: pair.epoch,
        commitId: commitRecord.commitId,
        membershipDigest: commitRecord.membershipDigest,
        recipientPrivateKey,
        resolution: welcome.resolution,
      });
    } catch {
      opened = null;
    } finally {
      commitRecord.priorCommitHash.fill(0);
      commitRecord.commitId.fill(0);
      commitRecord.membershipDigest.fill(0);
      commitRecord.newEpochKeyCommitment.fill(0);
      if (welcomeWire instanceof Uint8Array) welcomeWire.fill(0);
    }
    if (!opened) return destroyed
      ? outcome('ignored', 'destroyed', pair)
      : outcome('rejected', 'welcome-open-failed', pair);
    if (destroyed) {
      consumeAndZeroOpenedWelcome(opened);
      return outcome('ignored', 'destroyed', pair);
    }
    const gate = firstUseGate(commit);
    try {
      if (!session) {
        return await bootstrapOpenedPair(pair, commit, welcome, opened, gate);
      }
      if (session.applyVerifiedPair) {
        const applied = await session.applyVerifiedPair({
          opened,
          welcomeResolution: welcome.resolution,
          welcomeRouting: welcome.routing,
          commitResolution: commit.resolution,
          commitRouting: commit.routing,
          signal: gate.signal,
          onVerifiedEpochMaterial: async (material) => {
            if (!await gate.admit()) return;
            if (!options.onVerifiedEpochMaterial) return;
            const record = decodeGroupCommit(commit.body) ?? decodeGroupCommit(new TextDecoder().decode(commit.body));
            if (!record) throw new Error('invalid-commit');
            const hash = await hashGroupCommit(record, buildGroupCommitContext({ room: pair.room, fromAccount: pair.fromAccount,
              fromDevice: pair.fromDevice, priorEpoch: record.priorEpoch, nextEpoch: record.nextEpoch, commitId: record.commitId })!);
            if (!hash) throw new Error('invalid-commit');
            const evidence: GroupControlAppliedEvidence = { room: pair.room, fromAccount: pair.fromAccount, fromDevice: pair.fromDevice,
              epoch: Number(material.epoch), commitId: copyBytes(material.commitId), commitHash: copyBytes(hash),
              priorEpoch: Number(record.priorEpoch), priorCommitHash: copyBytes(record.priorCommitHash), membershipDigest: copyBytes(material.membershipDigest),
              newEpochKeyCommitment: copyBytes(record.newEpochKeyCommitment), inputKind: 'welcome', signedCommitPayload: commit.payload,
              acceptedSignerPublicKey: copyBytes(commit.resolution.signer), acceptedSignerTrust: commit.resolution.trust };
            hash.fill(0);
            try { await options.onVerifiedEpochMaterial({ material, evidence }); }
            finally { evidence.commitId.fill(0); evidence.commitHash.fill(0); evidence.priorCommitHash.fill(0); evidence.membershipDigest.fill(0);
              evidence.newEpochKeyCommitment.fill(0); evidence.acceptedSignerPublicKey?.fill(0); record.commitId.fill(0); record.priorCommitHash.fill(0);
              record.membershipDigest.fill(0); record.newEpochKeyCommitment.fill(0); }
          },
        });
        if (gate.blocked && !destroyed) { zeroApplyResult(applied); return outcome('locked', 'trust-failed', pair); }
        if (applied.ok && !await gate.admit()) {
          // Unreachable with GroupSession (the hook always runs before the
          // swap); kept so a session double cannot skip the pin decision.
          zeroApplyResult(applied);
          return outcome('locked', 'trust-failed', pair);
        }
        const result = await mapSessionResult(applied, pair);
        zeroApplyResult(applied);
        return result;
      }

      // Compatibility seam for narrow test/session doubles. Production
      // GroupSession instances expose applyVerifiedPair above, which makes
      // stage+apply one transaction and removes any pending welcome on error.
      let staged: GroupSessionApplyResult;
      try {
        staged = await session.stageVerifiedWelcome(opened, welcome.resolution, welcome.routing, gate.signal);
      } catch {
        return destroyed
          ? outcome('ignored', 'destroyed', pair)
          : outcome('rejected', 'welcome-stage-failed', pair);
      }
      if (!staged.ok) {
        const result = staged.reason === 'destroyed' || destroyed
          ? outcome('ignored', 'destroyed', pair)
          : outcome('rejected', 'welcome-stage-failed', pair);
        zeroApplyResult(staged);
        return result;
      }
      zeroApplyResult(staged);
      if (destroyed) return outcome('ignored', 'destroyed', pair);
      // The welcome verified against the commit; pin before the commit applies.
      if (!await gate.admit()) return destroyed ? outcome('ignored', 'destroyed', pair) : outcome('locked', 'trust-failed', pair);
      const applied = await session.applyVerifiedCommit(commit.resolution, commit.routing, gate.signal);
      const result = await mapSessionResult(applied, pair);
      zeroApplyResult(applied);
      return result;
    } catch {
      if (gate.blocked && !destroyed) return outcome('locked', 'trust-failed', pair);
      return destroyed
        ? outcome('ignored', 'destroyed', pair)
        : outcome('rejected', 'commit-apply-failed', pair);
    } finally {
      gate.dispose();
      consumeAndZeroOpenedWelcome(opened);
    }
  }

  function shouldRetry(result: GroupControlAdapterOutcome): boolean {
    if (destroyed) return false;
    if (result.status === 'locked') {
      return result.reason === 'session-unavailable' || result.reason === 'recipient-key-unavailable';
    }
    if (result.status === 'queued' && result.reason === 'epoch-gap') return true;
    // A session callback can fail after the welcome has opened (for example a
    // transient mutation-lane fault). Do not poison the completed cache; keep
    // the authenticated pair bounded and retry it on the next exact duplicate.
    return result.status === 'rejected'
      && (result.reason === 'welcome-stage-failed' || result.reason === 'commit-apply-failed');
  }

  function memoizeResult(result: GroupControlAdapterOutcome): boolean {
    if (result.status === 'applied') return true;
    if (result.status !== 'rejected') return false;
    return result.reason !== 'welcome-stage-failed' && result.reason !== 'commit-apply-failed';
  }

  function requeuePair(pair: PendingPair): boolean {
    if (destroyed) return false;
    pending.set(pair.key, pair);
    if (!enforceBounds(pair)) {
      if (pending.get(pair.key) === pair) pending.delete(pair.key);
      return false;
    }
    return pending.get(pair.key) === pair;
  }

  async function launchPair(entry: PendingPair): Promise<GroupControlAdapterOutcome> {
    const checkpointCommit = entry.commit;
    if (checkpointCommit?.checkpointRequired) {
      const record = decodeCommitRecord(checkpointCommit.body);
      const expiresAt = checkpointCommit.checkpointExpiresAt ?? 0;
      const context = record ? buildGroupCommitContext({ room: entry.room, fromAccount: checkpointCommit.routing.fromAccount,
        fromDevice: checkpointCommit.routing.fromDevice, priorEpoch: record.priorEpoch, nextEpoch: record.nextEpoch, commitId: record.commitId }) : null;
      const commitHash = record && context ? await hashGroupCommit(record, context) : null;
      context?.fill(0);
      const hashHex = commitHash ? [...commitHash].map((byte) => byte.toString(16).padStart(2, '0')).join('') : '';
      let authorization: boolean | 'checkpoint-required' = false;
      if (record && commitHash && expiresAt > Date.now() && options.onVerifiedCommit) {
        try { authorization = await options.onVerifiedCommit({ room: entry.room, fromAccount: checkpointCommit.routing.fromAccount,
          fromDevice: checkpointCommit.routing.fromDevice, commit: record, commitHash,
          ...(checkpointCommit.resolution.trust === 'first-use' ? { firstUseSignerPub: checkpointCommit.resolution.directoryKey } : {}) }); } catch { authorization = false; }
      }
      commitHash?.fill(0);
      if (record) { record.priorCommitHash.fill(0); record.commitId.fill(0); record.membershipDigest.fill(0); record.newEpochKeyCommitment.fill(0); }
      if (expiresAt <= Date.now()) { zeroPendingEntry(entry.key); return outcome('ignored', 'evicted', entry); }
      if (authorization !== true || (bootstrapApprovals.get(hashHex) ?? 0) <= Date.now()) return outcome('queued', 'epoch-gap', entry);
      if (destroyed) return outcome('ignored', 'destroyed', entry);
      // The user approved this exact checkpoint commit: a first-use signer may
      // now be pinned, but only once the pair verifies (see processPair).
      if (checkpointCommit.resolution.trust === 'first-use') checkpointCommit.firstUseApproved = true;
    }
    pending.delete(entry.key);
    const readyCommit = entry.commit;
    const readyWelcome = entry.welcome;
    if (!readyCommit || !readyWelcome) {
      zeroPair(entry);
      return outcome('rejected', 'internal-error', entry);
    }
    const pairPromise = appendLane(entry.room, async () => processPair(entry))
      .catch(() => outcome('rejected', 'internal-error', entry));
    inFlight.set(entry.key, {
      commitPayload: readyCommit.payload,
      welcomePayload: readyWelcome.payload,
      promise: pairPromise,
    });
    activePairs.set(entry.key, entry);
    let retained = false;
    try {
      const result = await pairPromise;
      if (destroyed) return outcome('ignored', 'destroyed', entry);
      if (shouldRetry(result)) retained = requeuePair(entry);
      if (!retained && memoizeResult(result)) {
        rememberCompleted(entry, readyCommit.payload, readyWelcome.payload, result);
      }
      return result;
    } finally {
      inFlight.delete(entry.key);
      activePairs.delete(entry.key);
      if (!retained) zeroPair(entry);
    }
  }

  function sameCompletedPart(entry: CompletedPair, part: SafePart): boolean {
    return isCommit(part) ? entry.commitPayload === part.payload : entry.welcomePayload === part.payload;
  }

  async function accept(message: IRCMessage | string): Promise<GroupControlAdapterOutcome> {
    if (destroyed) return outcome('ignored', 'destroyed');
    let delivery: GroupControlDelivery | null;
    try {
      delivery = parseGroupControlDelivery(message);
    } catch {
      return outcome('ignored', 'malformed-delivery');
    }
    if (!delivery) return outcome('ignored', 'malformed-delivery');
    const initial = pairKey(delivery);
    if (delivery.locked || !delivery.payloadParts || delivery.payloadParts.version !== 2) {
      return outcome('locked', 'locked-delivery', initial);
    }

    let directory: GroupControlDirectory | null | undefined;
    try {
      directory = await options.directoryForAccount(delivery.fromAccount);
    } catch {
      return outcome('locked', 'directory-unavailable', initial);
    }
    if (destroyed) return outcome('ignored', 'destroyed', initial);
    let complete: GroupDeviceDirectorySnapshot | TrustedGroupSignerDirectory | null;
    try {
      complete = await completeDirectory(directory, canonicalAccount(delivery.fromAccount));
    } catch {
      return outcome('locked', 'directory-incomplete', initial);
    }
    if (destroyed) return outcome('ignored', 'destroyed', initial);
    if (!complete) return outcome('locked', 'directory-incomplete', initial);

    let resolution: ResolveResult;
    try {
      resolution = await resolveTrustedGroupControl({
        account: delivery.fromAccount,
        deviceId: delivery.fromDevice,
        payload: delivery.payload,
        routing: delivery,
        delivery: {
          payload: delivery.payload,
          routing: delivery,
          locked: delivery.locked,
          ...(delivery.lockReason ? { lockReason: delivery.lockReason } : {}),
        },
        directory: complete,
        store: options.trustedSignerStore,
      });
    } catch {
      return outcome('locked', 'trust-failed', initial);
    }
    if (destroyed) {
      if (resolution.status === 'verified') zeroResolution(resolution);
      return outcome('ignored', 'destroyed', initial);
    }
    if (resolution.status !== 'verified') return outcome('locked', 'trust-failed', initial);
    if (resolution.parts.version !== 2 || resolution.parts.diagnosticOnly) {
      zeroResolution(resolution);
      return outcome('locked', 'locked-delivery', initial);
    }
    if (resolution.parts.kind !== delivery.kind) {
      zeroResolution(resolution);
      return outcome('locked', 'trust-failed', initial);
    }

    // KEYPACKAGE is authenticated for provenance but deliberately does not
    // mutate a room session or enter the reorder queue.
    if (delivery.command === 'E2EE.KEYPACKAGE') {
      zeroResolution(resolution);
      return outcome('ignored', 'key-package', initial);
    }

    let checkpointRequired = false;
    let firstUseApproved = false;
    const localAccount = options.localIdentity ? canonicalAccount(options.localIdentity.account) : null;
    if (delivery.command === 'E2EE.COMMIT' && !canonicalCommitBody(resolution.parts.body)) {
      zeroResolution(resolution);
      return outcome('rejected', 'invalid-commit', initial);
    }
    if (delivery.command === 'E2EE.COMMIT') {
      const record = decodeCommitRecord(resolution.parts.body);
      const epochMatches = record !== null && record.nextEpoch === BigInt(resolution.parts.epoch);
      if (!epochMatches) {
        if (record) zeroCommitRecord(record);
        zeroResolution(resolution);
        return outcome('rejected', 'invalid-commit', initial);
      }
      if (record && options.onVerifiedCommit) {
        const context = buildGroupCommitContext({ room: delivery.channel, fromAccount: delivery.fromAccount, fromDevice: delivery.fromDevice,
          priorEpoch: record.priorEpoch, nextEpoch: record.nextEpoch, commitId: record.commitId });
        const commitHash = context ? await hashGroupCommit(record, context) : null;
        context?.fill(0);
        if (destroyed) {
          commitHash?.fill(0);
          zeroCommitRecord(record);
          zeroResolution(resolution);
          return outcome('ignored', 'destroyed', initial);
        }
        let authorized: boolean | 'checkpoint-required' = false;
        try { authorized = commitHash !== null ? await options.onVerifiedCommit({ room: delivery.channel, fromAccount: delivery.fromAccount, fromDevice: delivery.fromDevice, commit: record, commitHash,
          ...(resolution.trust === 'first-use' ? { firstUseSignerPub: resolution.directoryKey } : {}) }) : false; }
        catch { authorized = false; }
        commitHash?.fill(0);
        zeroCommitRecord(record);
        if (destroyed) { zeroResolution(resolution); return outcome('ignored', 'destroyed', initial); }
        if (!authorized) { zeroResolution(resolution); return outcome('rejected', 'author-unauthorized', initial); }
        checkpointRequired = authorized === 'checkpoint-required';
        if (authorized === true && resolution.trust === 'first-use') {
          // A new device on the local user's OWN account is never trusted on
          // a server-asserted authorization alone (op mode, membership and the
          // server's device list are all server facts). It must go through
          // the user-approved checkpoint before it can be pinned.
          if (localAccount !== null && canonicalAccount(delivery.fromAccount) === localAccount) checkpointRequired = true;
          else firstUseApproved = true;
        }
      } else if (record) zeroCommitRecord(record);
    }

    const pair = pairKey(delivery);
    const part = controlPart(delivery, resolution);
    if (delivery.command === 'E2EE.COMMIT' && checkpointRequired) { part.checkpointRequired = true; part.checkpointExpiresAt = Date.now() + 5 * 60_000; }
    else if (delivery.command === 'E2EE.COMMIT' && firstUseApproved) part.firstUseApproved = true;
    zeroResolution(resolution);
    const currentInFlight = inFlight.get(pair.key);
    if (currentInFlight) {
      const expected = isCommit(part) ? currentInFlight.commitPayload : currentInFlight.welcomePayload;
      if (expected !== part.payload) {
        zeroPart(part);
        return outcome('rejected', 'equivocation', pair);
      }
      zeroPart(part);
      await currentInFlight.promise;
      return destroyed ? outcome('ignored', 'destroyed', pair) : outcome('ignored', 'duplicate', pair);
    }
    const completedEntry = completed.get(pair.key);
    if (completedEntry) {
      const matches = sameCompletedPart(completedEntry, part);
      zeroPart(part);
      return matches
        ? outcome('ignored', 'duplicate', pair)
        : outcome('rejected', 'equivocation', pair);
    }
    let entry = pending.get(pair.key);
    if (!entry) {
      entry = { ...pair, sequence: ++sequence };
      pending.set(pair.key, entry);
    }
    const slot = isCommit(part) ? 'commit' : 'welcome';
    const existing = entry[slot];
    if (existing) {
      if (!samePart(existing, part.payload)) {
        zeroPart(part);
        return outcome('rejected', 'equivocation', pair);
      }
      zeroPart(part);
      if (entry.commit && entry.welcome && !inFlight.has(entry.key)) return launchPair(entry);
      return outcome('ignored', 'duplicate', pair);
    }
    entry[slot] = part;
    if (!entry.commit || !entry.welcome) {
      const retained = enforceBounds(entry);
      return retained
        ? outcome('queued', undefined, pair)
        : outcome('ignored', 'evicted', pair);
    }
    if (!enforceBounds(entry) || pending.get(entry.key) !== entry) {
      if (pending.get(entry.key) === entry) zeroPendingEntry(entry.key);
      return outcome('ignored', 'evicted', pair);
    }
    return launchPair(entry);
  }

  async function destroy(): Promise<void> {
    if (destroyPromise) return destroyPromise;
    destroyed = true;
    abortController.abort();
    for (const entry of pending.values()) zeroPair(entry);
    pending.clear();
      bootstrapApprovals.clear();
    const activePromises = [...inFlight.values()].map((entry) => entry.promise);
    const lanePromises = [...lanes.values()];
    destroyPromise = (async () => {
      await Promise.allSettled([...activePromises, ...lanePromises]);
      // No active cryptographic/session callback can still be using these
      // arrays after both the pair promises and lane tails settle.
      for (const entry of activePairs.values()) zeroPair(entry);
      activePairs.clear();
      inFlight.clear();
      completed.clear();
      lanes.clear();
    })();
    return destroyPromise;
  }

  return {
    accept,
    async retryPendingBootstrap(commitHashHex: string): Promise<GroupControlAdapterOutcome> {
      if (destroyed || !/^[0-9a-f]{64}$/u.test(commitHashHex)) return outcome('rejected', 'unverified-control');
      let selected: PendingPair | undefined;
      for (const candidate of pending.values()) {
        if (!candidate.commit?.checkpointRequired || (candidate.commit.checkpointExpiresAt ?? 0) <= Date.now()) continue;
        const record = decodeCommitRecord(candidate.commit.body); if (!record) continue;
        const context = buildGroupCommitContext({ room: candidate.room, fromAccount: candidate.commit.routing.fromAccount,
          fromDevice: candidate.commit.routing.fromDevice, priorEpoch: record.priorEpoch, nextEpoch: record.nextEpoch, commitId: record.commitId });
        const hash = context ? await hashGroupCommit(record, context) : null; context?.fill(0);
        const matches = hash !== null && [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('') === commitHashHex;
        hash?.fill(0); record.priorCommitHash.fill(0); record.commitId.fill(0); record.membershipDigest.fill(0); record.newEpochKeyCommitment.fill(0);
        if (matches) { selected = candidate; break; }
      }
      if (!selected) return outcome('rejected', 'unverified-control');
      bootstrapApprovals.set(commitHashHex, Date.now() + 5 * 60_000);
      return selected.welcome ? launchPair(selected) : outcome('queued', 'epoch-gap', selected);
    },
    destroy,
    get isDestroyed(): boolean { return destroyed; },
  };
}

function decodeCommitRecord(body: Uint8Array) {
  const raw = decodeGroupCommit(body);
  if (raw) {
    const encoded = encodeGroupCommit(raw);
    return encoded && equalBytes(encoded, body) ? raw : null;
  }
  const text = bodyAsText(body);
  return text ? decodeGroupCommit(text) : null;
}
