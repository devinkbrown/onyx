// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { toB64url } from './dmCipher';
import { signGroupControlPayload, type GroupControlRouting } from './groupControlPayload';
import { decodeGroupDeviceDirectoryEntry, deriveGroupDeviceId, encodeGroupDeviceDirectoryEntry } from './groupDeviceDirectory';
import {
  createInMemoryTrustedGroupSignerStore,
  pinFirstUseSigner,
  resolveTrustedGroupControl,
  withAccountPinLane,
  type TrustedGroupSignerStore,
} from './trustedGroupSigner';

const P256_GENERATOR_HEX = '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function signedCase(account = 'Alice', kind: GroupControlRouting['kind'] = 'commit') {
  const keyPair = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair;
  const signerPub = new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey));
  const encryptionPub = fromHex(P256_GENERATOR_HEX);
  const publicKey = encodeGroupDeviceDirectoryEntry({ signerPub, encryptionPub })!;
  const entry = decodeGroupDeviceDirectoryEntry(publicKey)!;
  const deviceId = (await deriveGroupDeviceId(entry))!;
  const route = { channel: '#room', kind, fromAccount: account, fromDevice: deviceId } as GroupControlRouting;
  const payload = await signGroupControlPayload({ routing: route, epoch: 1, body: new TextEncoder().encode('public-control'), signerPub, privateKey: keyPair.privateKey });
  const directory = new Map([[toB64url(signerPub), { account, deviceId, algorithm: 'onyx-ogc1-v1', publicKey, signerPub, trusted: true, entry }]]);
  return { payload: payload!, signerPub, directory, route };
}

describe('owner-scoped trusted group signer resolver', () => {
  it('resolves first use read-only, pins only through pinFirstUseSigner, then requires exact owner and wire signer', async () => {
    const fixture = await signedCase();
    const store = createInMemoryTrustedGroupSignerStore();
    const first = await resolveTrustedGroupControl({ account: 'ALICE', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store });
    expect(first.status).toBe('verified');
    if (first.status !== 'verified') return;
    expect(first.trust).toBe('first-use');
    // Resolution never writes a pin; the caller pins after authorization.
    expect(await store.get('alice', fixture.route.fromDevice)).toBeNull();
    expect(await pinFirstUseSigner(store, first)).toBe('pinned');
    expect(await store.get('alice', fixture.route.fromDevice)).toMatchObject({ signerPub: toB64url(fixture.signerPub), provenance: 'first-use' });

    const second = await resolveTrustedGroupControl({ account: 'alice', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store });
    expect(second.status).toBe('verified');
    if (second.status === 'verified') expect(second.trust).toBe('pinned');

    const other = await resolveTrustedGroupControl({ account: 'bob', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: { ...fixture.route, fromAccount: 'bob' }, directory: fixture.directory, store });
    expect(other.status).toBe('locked');
  });

  it('serializes concurrent first-use calls so a key change cannot win the race', async () => {
    const a = await signedCase();
    const b = await signedCase();
    const store = createInMemoryTrustedGroupSignerStore({ delayMs: 1 });
    const directory = new Map([
      ...a.directory.entries(),
      [toB64url(b.signerPub), { ...b.directory.get(toB64url(b.signerPub))!, deviceId: a.route.fromDevice, account: 'Alice' }],
    ]);
    const [first, second] = await Promise.all([
      resolveTrustedGroupControl({ account: 'Alice', deviceId: a.route.fromDevice, wireSigner: a.signerPub, payload: a.payload, routing: a.route, directory, store }),
      resolveTrustedGroupControl({ account: 'Alice', deviceId: a.route.fromDevice, wireSigner: b.signerPub, payload: b.payload, routing: { ...b.route, fromDevice: a.route.fromDevice }, directory, store }),
    ]);
    expect([first.status, second.status].sort()).toEqual(['locked', 'verified']);
  });

  it('locks absent, deleted, unsupported, key-changed, and storage-failure states', async () => {
    const fixture = await signedCase();
    const deletedStore = createInMemoryTrustedGroupSignerStore();
    await deletedStore.put({ account: 'alice', deviceId: fixture.route.fromDevice, signerPub: toB64url(fixture.signerPub), deleted: true });
    expect((await resolveTrustedGroupControl({ account: 'Alice', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store: deletedStore })).status).toBe('locked');

    const changedStore = createInMemoryTrustedGroupSignerStore();
    await changedStore.put({ account: 'alice', deviceId: fixture.route.fromDevice, signerPub: toB64url(new Uint8Array(32).fill(0x42)) });
    expect((await resolveTrustedGroupControl({ account: 'Alice', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store: changedStore })).status).toBe('locked');

    const failing: TrustedGroupSignerStore = { async get() { throw new Error('IDB unavailable'); }, async put() { throw new Error('IDB unavailable'); } };
    expect((await resolveTrustedGroupControl({ account: 'Alice', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store: failing })).status).toBe('locked');

    const unsupported = new Map([[toB64url(fixture.signerPub), { ...fixture.directory.get(toB64url(fixture.signerPub))!, algorithm: 'mls-x25519', trusted: false }]]);
    expect((await resolveTrustedGroupControl({ account: 'Alice', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: unsupported, store: createInMemoryTrustedGroupSignerStore() })).status).toBe('locked');

    const absent = await resolveTrustedGroupControl({ account: 'Alice', deviceId: 'missing', wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store: createInMemoryTrustedGroupSignerStore() });
    expect(absent.status).toBe('locked');
  });

  it('never pins a KEYPACKAGE signer: resolution is read-only', async () => {
    const fixture = await signedCase('Bob', 'key-package');
    const store = createInMemoryTrustedGroupSignerStore();
    const result = await resolveTrustedGroupControl({ account: 'bob', deviceId: fixture.route.fromDevice, wireSigner: fixture.signerPub, payload: fixture.payload, routing: fixture.route, directory: fixture.directory, store });
    expect(result.status).toBe('verified');
    expect(await store.get('bob', fixture.route.fromDevice)).toBeNull();
    expect(await store.hasAnyForAccount!('bob')).toBe(false);
  });

  it('locks a new directory device for an account that already has a pin (no silent second device)', async () => {
    const known = await signedCase('Bob');
    const rogue = await signedCase('Bob');
    const store = createInMemoryTrustedGroupSignerStore();
    await store.put({ account: 'bob', deviceId: known.route.fromDevice, signerPub: toB64url(known.signerPub), provenance: 'user-confirmed' });
    // The server lists the rogue device in Bob's directory and delivers a validly signed control message from it.
    const directory = new Map([...known.directory.entries(), ...rogue.directory.entries()]);
    const result = await resolveTrustedGroupControl({ account: 'bob', deviceId: rogue.route.fromDevice, wireSigner: rogue.signerPub, payload: rogue.payload, routing: rogue.route, directory, store });
    expect(result).toMatchObject({ status: 'locked', reason: 'untrusted-device' });
    expect(await store.get('bob', rogue.route.fromDevice)).toBeNull();
    expect(await pinFirstUseSigner(store, { account: 'bob', deviceId: rogue.route.fromDevice, directoryKey: toB64url(rogue.signerPub) })).toBe('blocked');
    expect(await store.get('bob', rogue.route.fromDevice)).toBeNull();
    // The already-pinned device still verifies.
    const pinned = await resolveTrustedGroupControl({ account: 'bob', deviceId: known.route.fromDevice, wireSigner: known.signerPub, payload: known.payload, routing: known.route, directory, store });
    expect(pinned).toMatchObject({ status: 'verified', trust: 'pinned' });
  });

  it('treats a tombstoned account and a store without hasAnyForAccount as already known', async () => {
    const removed = await signedCase('Bob');
    const fresh = await signedCase('Bob');
    const store = createInMemoryTrustedGroupSignerStore();
    await store.put({ account: 'bob', deviceId: removed.route.fromDevice, signerPub: toB64url(removed.signerPub), deleted: true });
    expect(await resolveTrustedGroupControl({ account: 'bob', deviceId: fresh.route.fromDevice, wireSigner: fresh.signerPub, payload: fresh.payload, routing: fresh.route, directory: fresh.directory, store }))
      .toMatchObject({ status: 'locked', reason: 'untrusted-device' });
    const minimal: TrustedGroupSignerStore = { async get() { return null; }, async put() { throw new Error('must not write'); } };
    expect(await resolveTrustedGroupControl({ account: 'bob', deviceId: fresh.route.fromDevice, wireSigner: fresh.signerPub, payload: fresh.payload, routing: fresh.route, directory: fresh.directory, store: minimal }))
      .toMatchObject({ status: 'locked', reason: 'untrusted-device' });
    expect(await pinFirstUseSigner(minimal, { account: 'bob', deviceId: fresh.route.fromDevice, directoryKey: toB64url(fresh.signerPub) })).toBe('blocked');
  });

  it('serializes concurrent first-use pins so only one device of a new account wins', async () => {
    const a = await signedCase('Carol');
    const b = await signedCase('Carol');
    const store = createInMemoryTrustedGroupSignerStore({ delayMs: 1 });
    const results = await Promise.all([
      pinFirstUseSigner(store, { account: 'carol', deviceId: a.route.fromDevice, directoryKey: toB64url(a.signerPub) }),
      pinFirstUseSigner(store, { account: 'carol', deviceId: b.route.fromDevice, directoryKey: toB64url(b.signerPub) }),
    ]);
    expect(results.sort()).toEqual(['blocked', 'pinned']);
  });

  it('serializes an explicit confirmation write with a concurrent first-use pin for the same account', async () => {
    const a = await signedCase('Dana');
    const b = await signedCase('Dana');
    const store = createInMemoryTrustedGroupSignerStore({ delayMs: 1 });
    const [confirmed, firstUse] = await Promise.all([
      withAccountPinLane('Dana', async () => {
        if (await store.get('dana', a.route.fromDevice)) return 'already-pinned';
        await store.put({ account: 'dana', deviceId: a.route.fromDevice, signerPub: toB64url(a.signerPub), provenance: 'user-confirmed' });
        return 'pinned';
      }),
      pinFirstUseSigner(store, { account: 'dana', deviceId: b.route.fromDevice, directoryKey: toB64url(b.signerPub) }),
    ]);
    expect(confirmed).toBe('pinned');
    expect(firstUse).toBe('blocked');
    expect(await store.get('dana', b.route.fromDevice)).toBeNull();
    await expect(withAccountPinLane('not an account!', async () => true)).rejects.toThrow();
  });
});
