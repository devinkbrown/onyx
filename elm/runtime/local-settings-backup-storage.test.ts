import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { makeLocalPhysicalEpoch, makeNetworkId, makeRequestId, type OwnerSnapshot, type RequestContext } from './contracts';
import type { LocalNamespaceTicket } from './local-workspace-owner';
import { createSettingsStore } from './settings-store';
import { createPrivateBackupStorage } from './private-backup-storage';

const owner: OwnerSnapshot = {
  networkId: makeNetworkId('network-a')!, accountId: 'alice' as NonNullable<OwnerSnapshot['accountId']>,
  accountGeneration: 2 as OwnerSnapshot['accountGeneration'], connectionGeneration: 4 as OwnerSnapshot['connectionGeneration'],
  physicalRef: makeLocalPhysicalEpoch('0123456789abcdef0123456789abcdef')!, ownerRef: 'owner-a' as OwnerSnapshot['ownerRef'],
};
const request: RequestContext = { schemaVersion: 1, requestId: makeRequestId('0123456789abcdef0123456789abcdef')!, owner };
const ticketFor = (ownerKey: string, kind: 'account' | 'guest' = 'account'): LocalNamespaceTicket => ({
  scope: kind === 'account'
    ? { kind: 'account', networkId: owner.networkId, accountId: owner.accountId!, physicalRef: null, workspaceRef: `workspace-${ownerKey}`, installationDeviceId: 'device-a', localWorkspaceEpoch: 1 }
    : { kind: 'guest', networkId: owner.networkId, accountId: null, physicalRef: owner.physicalRef, workspaceRef: `workspace-${ownerKey}`, installationDeviceId: 'device-a', localWorkspaceEpoch: 1 },
  ownerKey, workspaceEpoch: 1,
  conversationScheme: { name: 'ascii', revision: 'irc-casemapping-v1:ascii' }, access: 'read-write', ref: Symbol('ticket'),
} as LocalNamespaceTicket);

describe('settings store bounds and owner fencing', () => {
  const setup = (ticket: LocalNamespaceTicket, isCurrent: () => boolean = () => true) => createSettingsStore({
    indexedDB: new IDBFactory(), ownerSnapshot: () => owner, isCurrent: () => true,
    namespaceForRequest: () => ticket, isNamespaceCurrent: isCurrent, installationId: 'install-a',
    canonicalConversationKey: (_owner, target) => target.toLowerCase(),
  });

  it('accepts only known keys with valid values', async () => {
    const store = setup(ticketFor('owner-a'));
    expect(await store.save(request, 'installation', '', { theme: 'ocean', showTimestamps: true }, 1)).toBe(true);
    expect(await store.get(request)).toEqual({ theme: 'ocean', showTimestamps: true });
    expect(await store.save(request, 'installation', '', { theme: 'ocean', unknownKey: 1 }, 2)).toBe(false);
    expect(await store.save(request, 'installation', '', { theme: '<script>' }, 3)).toBe(false);
    expect(await store.save(request, 'installation', '', { motion: 'sideways' }, 4)).toBe(false);
    expect(await store.save(request, 'installation', '', { theme: 'ocean' }, -1)).toBe(false);
    store.dispose();
  });

  it('refuses account-scoped settings for a guest and writes nothing once the namespace is stale', async () => {
    const guestStore = setup(ticketFor('guest-a', 'guest'));
    expect(await guestStore.save(request, 'account', 'alice', { theme: 'ocean' }, 1)).toBe(false);
    expect(await guestStore.get(request, 'account', 'alice')).toBeNull();
    guestStore.dispose();
    const staleStore = setup(ticketFor('owner-b'), () => false);
    expect(await staleStore.save(request, 'installation', '', { theme: 'ocean' }, 1)).toBe(false);
    expect(await staleStore.get(request)).toBeNull();
    staleStore.dispose();
  });

  it('keeps privacy opt-ins inert in an import preview until confirmed', async () => {
    const store = setup(ticketFor('owner-c'));
    const preview = store.previewImport({ schemaVersion: 1, scope: 'installation', values: { linkPreviews: true, theme: 'ocean' } });
    expect(preview).toMatchObject({ accepted: true, requiresOptInConfirmation: ['linkPreviews'] });
    expect(await store.applyImport(request, preview, false)).toBe(false);
    expect(await store.applyImport(request, preview, true)).toBe(true);
    expect(store.previewImport({ schemaVersion: 1, scope: 'installation', values: { evil: true } }).accepted).toBe(false);
    store.dispose();
  });
});

describe('private backup storage bounds and owner fencing', () => {
  const setup = (ticketForRequest: () => LocalNamespaceTicket, factory = new IDBFactory()) => createPrivateBackupStorage({
    indexedDB: factory, ownerSnapshot: () => owner, isCurrent: () => true,
    namespaceForRequest: () => ticketForRequest(), isNamespaceCurrent: () => true,
    validateEncryptedBackup: bytes => bytes[0] === 0x4f, now: () => 1000,
  });
  const backup = (size = 64) => { const bytes = new Uint8Array(size); bytes[0] = 0x4f; return bytes; };

  it('rejects plaintext-shaped, undersized and guest backups', async () => {
    const store = setup(() => ticketFor('owner-a'));
    expect(await store.save({ ...request, bytes: new Uint8Array(64), userSelected: true })).toBe('invalid');
    expect(await store.save({ ...request, bytes: backup(63), userSelected: true })).toBe('invalid');
    store.dispose();
    const guestStore = setup(() => ticketFor('guest-a', 'guest'));
    expect(await guestStore.save({ ...request, bytes: backup(), userSelected: true })).toBe('unavailable');
    guestStore.dispose();
  });

  it('reports quota once the per-owner backup count is reached', async () => {
    const store = setup(() => ticketFor('owner-q'));
    for (let index = 0; index < 20; index += 1) expect(await store.save({ ...request, bytes: backup(), userSelected: true })).toBe('saved');
    expect(await store.save({ ...request, bytes: backup(), userSelected: true })).toBe('quota');
    expect((await store.listResult(request)).items).toHaveLength(20);
    store.dispose();
  });

  it('never lists or loads another owner\'s backup', async () => {
    const factory = new IDBFactory();
    let ticket = ticketFor('owner-a');
    const store = setup(() => ticket, factory);
    expect(await store.save({ ...request, bytes: backup(), userSelected: true })).toBe('saved');
    const [saved] = (await store.listResult(request)).items;
    expect(saved).toBeDefined();
    ticket = ticketFor('owner-b');
    expect((await store.listResult(request)).items).toEqual([]);
    expect(await store.load({ ...request, backupId: saved!.backupId, userSelected: true })).toEqual({ status: 'invalid', bytes: null });
    ticket = ticketFor('owner-a');
    expect((await store.load({ ...request, backupId: saved!.backupId, userSelected: true })).status).toBe('loaded');
    store.dispose();
  });
});
