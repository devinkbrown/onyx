import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { makeLocalPhysicalEpoch, makeNetworkId, makeRequestId, type ConversationId, type OwnerSnapshot, type RequestContext } from './contracts';
import type { LocalNamespaceTicket } from './local-workspace-owner';
import { LEGACY_MESSAGES, LEGACY_OUTBOX, OWNED_OUTBOX, openVaultV5 } from './migrations';
import { createOwnedStorage } from './owned-storage';

const owner: OwnerSnapshot = {
  networkId: makeNetworkId('network-legacy')!, accountId: 'alice' as NonNullable<OwnerSnapshot['accountId']>,
  accountGeneration: 1 as OwnerSnapshot['accountGeneration'], connectionGeneration: 1 as OwnerSnapshot['connectionGeneration'],
  physicalRef: makeLocalPhysicalEpoch('0123456789abcdef0123456789abcdef')!, ownerRef: 'owner-legacy' as OwnerSnapshot['ownerRef'],
};
const request: RequestContext = { schemaVersion: 1, requestId: makeRequestId('0123456789abcdef0123456789abcdef')!, owner };
const ticket: LocalNamespaceTicket = {
  scope: { kind: 'account', networkId: owner.networkId, accountId: owner.accountId!, physicalRef: null, workspaceRef: 'workspace-legacy', installationDeviceId: 'device-legacy', localWorkspaceEpoch: 1 },
  ownerKey: 'legacy-owner', workspaceEpoch: 1,
  conversationScheme: { name: 'ascii', revision: 'irc-casemapping-v1:ascii' }, access: 'read-write', ref: Symbol('ticket'),
};

function storage(indexedDB: IDBFactory) {
  return createOwnedStorage({
    indexedDB, ownerSnapshot: () => owner, isCurrent: () => true,
    namespaceForRequest: () => ticket, isNamespaceCurrent: () => true,
    canonicalConversationKey: (_owner, conversation) => conversation.toLowerCase(),
    projectForPersistence: async ({ candidate }) => {
      const { wireBodyRef: _ref, ...row } = candidate;
      return { kind: 'persistable', row, policyRevision: 'policy-legacy' };
    },
    currentPolicyRevision: () => 'policy-legacy',
    retentionPolicy: () => ({ keep: 400, ephemeralSeconds: null, complete: true }),
    now: () => 100_000,
  });
}

async function withVault<T>(indexedDB: IDBFactory, work: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const opened = await openVaultV5({ indexedDB });
  if (opened.kind !== 'ready') throw new Error('vault unavailable');
  try { return await work(opened.database); } finally { opened.database.close(); }
}
const putRows = (db: IDBDatabase, store: string, rows: readonly Record<string, unknown>[]) => new Promise<void>((resolve, reject) => {
  const tx = db.transaction(store, 'readwrite');
  for (const row of rows) tx.objectStore(store).put(row);
  tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
});
const allRows = (db: IDBDatabase, store: string) => new Promise<Record<string, unknown>[]>((resolve, reject) => {
  const req = db.transaction(store, 'readonly').objectStore(store).getAll();
  req.onsuccess = () => resolve(req.result as Record<string, unknown>[]); req.onerror = () => reject(req.error);
});

describe('legacy v1-v3 plaintext stores', () => {
  it('are purged when the owned vault opens', async () => {
    const indexedDB = new IDBFactory();
    await withVault(indexedDB, async (db) => {
      await putRows(db, LEGACY_MESSAGES, [{ id: 'legacy-message', target: '#room', body: 'old plaintext history' }]);
      await putRows(db, LEGACY_OUTBOX, [{ id: 'legacy-outbox', target: 'bob', text: 'queued DM plaintext' }]);
    });
    const service = storage(indexedDB);
    try {
      expect((await service.open()).status).toBe('ready');
      await withVault(indexedDB, async (db) => {
        expect(await allRows(db, LEGACY_MESSAGES)).toEqual([]);
        expect(await allRows(db, LEGACY_OUTBOX)).toEqual([]);
      });
    } finally { service.dispose(); }
  });

  it('discard deletes the legacy row and outbox recovery never writes plaintext text', async () => {
    const indexedDB = new IDBFactory();
    const service = storage(indexedDB);
    try {
      expect((await service.open()).status).toBe('ready');
      // Rows that appear after open (e.g. written before this tab's purge ran).
      await withVault(indexedDB, async (db) => {
        await putRows(db, LEGACY_MESSAGES, [{ id: 'late-message', target: '#room', body: 'late plaintext' }]);
        await putRows(db, LEGACY_OUTBOX, [{ id: 'late-outbox', target: 'bob', text: 'late queued plaintext' }]);
      });
      const recovered = await service.recoverExplicit({ ...request, sourceStore: 'outbox', legacyRecordId: 'late-outbox', reviewed: true,
        mapping: { conversationId: 'bob' as ConversationId, privacy: 'plain' } });
      expect(recovered.status).toBe('invalid');
      const discarded = await service.discardQuarantine({ ...request, sourceStore: 'messages', legacyRecordId: 'late-message', reviewed: true });
      expect(discarded).toMatchObject({ status: 'ready', affected: 1 });
      await withVault(indexedDB, async (db) => {
        expect(await allRows(db, LEGACY_MESSAGES)).toEqual([]);
        expect(JSON.stringify(await allRows(db, OWNED_OUTBOX))).not.toContain('late queued plaintext');
      });
    } finally { service.dispose(); }
  });
});
