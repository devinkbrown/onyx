import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import {
  makeLocalPhysicalEpoch, makeNetworkId, makeReadMarkerTimestamp, makeRequestId,
  type ConversationId, type OwnerSnapshot, type ReadMarkerTimestamp, type RequestContext,
} from './contracts';
import type { LocalNamespaceTicket } from './local-workspace-owner';
import { createReadAnchorStore, type AcceptedMarkerProof, type MarkerProofRef } from './read-anchor-store';
import { OWNED_READ_ANCHORS, openVaultV5, transactionPromise } from './migrations';

const network = makeNetworkId('network-anchor')!;
const conversationId = '#room' as ConversationId;
const stamp = (value: string): ReadMarkerTimestamp => makeReadMarkerTimestamp(value)!;

function ownerFor(physical: string, accountId: string | null, ownerRef: string): OwnerSnapshot {
  return {
    networkId: network,
    accountId: accountId as OwnerSnapshot['accountId'],
    accountGeneration: 1 as OwnerSnapshot['accountGeneration'],
    connectionGeneration: 1 as OwnerSnapshot['connectionGeneration'],
    physicalRef: makeLocalPhysicalEpoch(physical)!,
    ownerRef: ownerRef as OwnerSnapshot['ownerRef'],
  };
}

function requestFor(owner: OwnerSnapshot, id: string): RequestContext {
  return { schemaVersion: 1, requestId: makeRequestId(id)!, owner };
}

function accountTicket(owner: OwnerSnapshot): LocalNamespaceTicket {
  return {
    scope: { kind: 'account', networkId: owner.networkId, accountId: owner.accountId!, physicalRef: null, workspaceRef: 'workspace-anchor', installationDeviceId: 'device-anchor', localWorkspaceEpoch: 1 },
    ownerKey: 'anchor-owner-account', workspaceEpoch: 1,
    conversationScheme: { name: 'ascii', revision: 'irc-casemapping-v1:ascii' }, access: 'read-write', ref: Symbol('account-ticket'),
  };
}

function guestTicket(owner: OwnerSnapshot, ownerKey: string): LocalNamespaceTicket {
  return {
    scope: { kind: 'guest', networkId: owner.networkId, accountId: null, physicalRef: owner.physicalRef!, workspaceRef: `${ownerKey}-workspace`, installationDeviceId: `${ownerKey}-device`, localWorkspaceEpoch: 1 },
    ownerKey, workspaceEpoch: 1,
    conversationScheme: { name: 'ascii', revision: 'irc-casemapping-v1:ascii' }, access: 'read-write', ref: Symbol(ownerKey),
  };
}

describe('read anchor store', () => {
  it('keeps the accepted marker monotonic: a lower marker after a higher one is unchanged', async () => {
    const owner = ownerFor('0123456789abcdef0123456789abcdef', 'alice', 'owner-anchor-a');
    const ticket = accountTicket(owner);
    const proofs = new Map<MarkerProofRef, AcceptedMarkerProof>();
    const store = createReadAnchorStore({
      indexedDB: new IDBFactory(),
      namespaceForRequest: () => ticket,
      isNamespaceCurrent: () => true,
      canonicalConversationKey: (_owner, target) => target.toLowerCase(),
      conversationMappingRevision: () => 'mapping-1',
      consumeMarkerProof: (ref) => { const proof = proofs.get(ref) ?? null; proofs.delete(ref); return proof; },
    });
    const proofAt = (timestamp: string): MarkerProofRef => {
      const ref: MarkerProofRef = Symbol(timestamp);
      proofs.set(ref, { timestamp: stamp(timestamp), targetKey: '#room', mappingRevision: 'mapping-1' });
      return ref;
    };
    const t1 = '2026-11-05T10:00:00.000Z';
    const t2 = '2026-11-05T11:00:00.000Z';

    expect(await store.persistAccepted({ ...requestFor(owner, '0123456789abcdef0123456789abcde1'), conversationId, proofRef: proofAt(t2) })).toBe('persisted-accepted');
    expect(await store.persistAccepted({ ...requestFor(owner, '0123456789abcdef0123456789abcde2'), conversationId, proofRef: proofAt(t1) })).toBe('unchanged');
    expect(await store.persistAccepted({ ...requestFor(owner, '0123456789abcdef0123456789abcde3'), conversationId, proofRef: proofAt(t2) })).toBe('unchanged');
    expect((await store.get({ ...requestFor(owner, '0123456789abcdef0123456789abcde4'), conversationId }))?.timestamp).toBe(t2);
    store.dispose();
  });

  it('restores the newest viewed target per account after reopening storage', async () => {
    const alice = ownerFor('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'alice', 'owner-anchor-a');
    const bob = ownerFor('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'bob', 'owner-anchor-b');
    const guest = ownerFor('cccccccccccccccccccccccccccccccc', null, 'owner-anchor-g');
    const aliceTicket = accountTicket(alice);
    const tickets = new Map([
      [alice, aliceTicket],
      [bob, { ...accountTicket(bob), ownerKey: 'anchor-owner-bob' }],
      [guest, guestTicket(guest, 'anchor-owner-guest')],
    ]);
    const indexedDB = new IDBFactory();
    let activeOwner = alice;
    let clock = Date.parse('2026-11-05T12:00:00.000Z');
    const openStore = () => createReadAnchorStore({
      indexedDB,
      now: () => clock,
      namespaceForRequest: ({ owner }) => tickets.get(owner) ?? null,
      isNamespaceCurrent: (_ticket, { owner }) => owner === activeOwner,
      canonicalConversationKey: (_owner, target) => target.toLowerCase(),
      conversationMappingRevision: () => 'mapping-1',
      consumeMarkerProof: () => ({
        timestamp: stamp('2026-11-05T15:00:00.000Z'), targetKey: '#room', mappingRevision: 'mapping-1',
      }),
    });
    const request = (owner: OwnerSnapshot) => requestFor(owner, '0123456789abcdef0123456789abcdef');
    const viewed = (owner: OwnerSnapshot, target: string, hour: number) => ({
      ...request(owner),
      conversationId: target as ConversationId,
      anchor: { messageId: null, timestamp: stamp(`2026-11-05T${hour}:00:00.000Z`), viewportRef: null, firstUnreadRef: null },
    });

    const initial = openStore();
    expect(await initial.persistViewedCandidate(viewed(alice, '#room', 10))).toBe('local-saved');
    expect(await initial.persistViewedCandidate(viewed(alice, 'Peer', 10))).toBe('local-saved');
    expect(await initial.persistAccepted({ ...request(alice), conversationId, proofRef: Symbol() })).toBe('persisted-accepted');
    activeOwner = guest;
    expect(await initial.persistViewedCandidate(viewed(guest, '#guest', 13))).toBe('local-saved');
    initial.dispose();

    // Simulate a row saved before the store started recording actual view time.
    const vault = await openVaultV5({ indexedDB });
    if (vault.kind !== 'ready') throw new Error('Expected the test vault to open');
    const tx = vault.database.transaction(OWNED_READ_ANCHORS, 'readwrite');
    const done = transactionPromise(tx);
    const bobKey = tickets.get(bob)!.ownerKey;
    tx.objectStore(OWNED_READ_ANCHORS).put({
      id: JSON.stringify([bobKey, '#elsewhere', 'viewed']),
      ownerKey: bobKey, targetKey: '#elsewhere', conversationId: '#elsewhere', kind: 'viewed',
      timestamp: stamp('2026-11-05T12:00:00.000Z'), messageId: null, viewportRef: null, firstUnreadRef: null,
    });
    await done;
    vault.database.close();

    const reopened = openStore();
    expect(await reopened.latestViewedConversation(request(guest))).toBeNull();
    activeOwner = alice;
    expect(await reopened.latestViewedConversation(request(alice))).toBe('Peer');
    clock += 1000;
    const visit = (target: string) => {
      const candidate = viewed(alice, target, 10);
      return reopened.persistViewedCandidate({ ...candidate, anchor: { ...candidate.anchor, timestamp: null } });
    };
    expect(await visit('#empty')).toBe('local-saved');
    expect(await reopened.latestViewedConversation(request(alice))).toBe('#empty');
    expect(await reopened.getViewedCandidate({ ...request(alice), conversationId: '#empty' as ConversationId })).toBeNull();
    expect(await visit('#room')).toBe('local-saved');
    expect(await reopened.getViewedCandidate({ ...request(alice), conversationId })).toMatchObject({ timestamp: '2026-11-05T10:00:00.000Z' });
    const retiringLookup = reopened.latestViewedConversation(request(alice));
    activeOwner = bob;
    expect(await retiringLookup).toBeNull();
    expect(await reopened.latestViewedConversation(request(bob))).toBe('#elsewhere');
    reopened.dispose();
  });

  it('isolates guest anchors by physical owner even when the nick is reused', async () => {
    const guestA = ownerFor('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', null, 'owner-guest-a');
    const guestB = ownerFor('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', null, 'owner-guest-b');
    const tickets = new Map<string, LocalNamespaceTicket>([
      [String(guestA.physicalRef), guestTicket(guestA, 'guest-owner-a')],
      [String(guestB.physicalRef), guestTicket(guestB, 'guest-owner-b')],
    ]);
    const store = createReadAnchorStore({
      indexedDB: new IDBFactory(),
      namespaceForRequest: (request) => tickets.get(String(request.owner.physicalRef)) ?? null,
      isNamespaceCurrent: () => true,
      canonicalConversationKey: (_owner, target) => target.toLowerCase(),
      conversationMappingRevision: () => 'mapping-1',
      consumeMarkerProof: () => ({ timestamp: stamp('2026-11-05T12:00:00.000Z'), targetKey: '#room', mappingRevision: 'mapping-1' }),
    });
    const anchor = { messageId: null, timestamp: stamp('2026-11-05T12:00:00.000Z'), viewportRef: 'viewport-1', firstUnreadRef: null };

    expect(await store.persistViewedCandidate({ ...requestFor(guestA, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1'), conversationId, anchor })).toBe('local-saved');
    expect(await store.getViewedCandidate({ ...requestFor(guestA, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2'), conversationId })).toEqual(anchor);
    expect(await store.getViewedCandidate({ ...requestFor(guestB, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1'), conversationId })).toBeNull();
    expect(store.localViewed(requestFor(guestB, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2'), conversationId)).toBeNull();
    // Guests never persist or read an accepted (server) anchor.
    expect(await store.persistAccepted({ ...requestFor(guestA, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3'), conversationId, proofRef: Symbol('guest') })).toBe('stale-owner');
    expect(await store.get({ ...requestFor(guestA, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4'), conversationId })).toBeNull();
    store.dispose();
  });
});
