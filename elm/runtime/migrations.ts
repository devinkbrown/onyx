import { canonicalTupleKey } from './contracts';

export const VAULT_DATABASE = 'onyx-vault';
export const VAULT_VERSION = 6;
export const LEGACY_MESSAGES = 'messages';
export const LEGACY_OUTBOX = 'outbox';
export const SCHEDULED = 'scheduled';
export const VAULT_META = 'vault_meta';
export const OWNED_MESSAGES = 'messages_owned';
export const OWNED_OUTBOX = 'outbox_owned';
export const QUARANTINE_DECISIONS = 'quarantine_decisions';
export const OWNED_DRAFTS = 'drafts_owned';
export const OWNED_READ_ANCHORS = 'read_anchors_owned';
export const OWNED_SETTINGS = 'settings_owned';
export const OWNED_BACKUPS = 'private_backups_owned';

export interface DatabaseOpenOptions {
  readonly indexedDB: IDBFactory;
  readonly onVersionChange?: () => void;
}

export type OpenDatabaseResult =
  | { readonly kind: 'ready'; readonly database: IDBDatabase }
  | { readonly kind: 'blocked' | 'unavailable' | 'incompatible' };

function createOwnedStore(database: IDBDatabase, name: string): void {
  const store = database.createObjectStore(name, { keyPath: 'id' });
  store.createIndex('by-owner', 'ownerKey', { unique: false });
  store.createIndex('by-owner-target', ['ownerKey', 'targetKey'], { unique: false });
}

/** Additive v5 migration. The legacy v1-v3 stores are kept so the upgrade
 * stays additive; their plaintext rows are removed after open by
 * `purgeLegacyPlaintextStores` (messages/outbox) and the scheduled custody
 * scrub (legacy scheduled bodies). */
export function openVaultV5(options: DatabaseOpenOptions): Promise<OpenDatabaseResult> {
  return new Promise((resolve) => {
    let settled = false;
    let blockedTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: OpenDatabaseResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (blockedTimer !== null) { clearTimeout(blockedTimer); blockedTimer = null; }
      resolve(result);
    };
    const deadline: ReturnType<typeof setTimeout> = setTimeout(() => finish({ kind: 'unavailable' }), 10_000);
    let request: IDBOpenDBRequest;
    try {
      request = options.indexedDB.open(VAULT_DATABASE, VAULT_VERSION);
    } catch {
      finish({ kind: 'unavailable' });
      return;
    }
    request.onupgradeneeded = () => {
      if (blockedTimer !== null) { clearTimeout(blockedTimer); blockedTimer = null; }
      const database = request.result;
      if (!database.objectStoreNames.contains(LEGACY_MESSAGES)) {
        const messages = database.createObjectStore(LEGACY_MESSAGES, { keyPath: 'id' });
        messages.createIndex('by-target', 'target', { unique: false });
      }
      if (!database.objectStoreNames.contains(LEGACY_OUTBOX)) database.createObjectStore(LEGACY_OUTBOX, { keyPath: 'id' });
      if (!database.objectStoreNames.contains(SCHEDULED)) database.createObjectStore(SCHEDULED, { keyPath: 'id' });
      if (!database.objectStoreNames.contains(VAULT_META)) database.createObjectStore(VAULT_META, { keyPath: 'id' });
      if (!database.objectStoreNames.contains(OWNED_MESSAGES)) createOwnedStore(database, OWNED_MESSAGES);
      const ownedMessages = request.transaction?.objectStore(OWNED_MESSAGES);
      if (ownedMessages) {
        if (!ownedMessages.indexNames.contains('by-owner-target-at')) ownedMessages.createIndex('by-owner-target-at', ['ownerKey', 'targetKey', 'row.atMs'], { unique: false });
        if (!ownedMessages.indexNames.contains('by-owner-at')) ownedMessages.createIndex('by-owner-at', ['ownerKey', 'row.atMs'], { unique: false });
      }
      if (!database.objectStoreNames.contains(OWNED_OUTBOX)) createOwnedStore(database, OWNED_OUTBOX);
      const outbox = request.transaction?.objectStore(OWNED_OUTBOX);
      if (outbox && !outbox.indexNames.contains('by-owner-intent')) outbox.createIndex('by-owner-intent', ['ownerKey', 'clientIntentId'], { unique: true });
      if (!database.objectStoreNames.contains(OWNED_DRAFTS)) createOwnedStore(database, OWNED_DRAFTS);
      if (!database.objectStoreNames.contains(OWNED_READ_ANCHORS)) createOwnedStore(database, OWNED_READ_ANCHORS);
      if (!database.objectStoreNames.contains(OWNED_SETTINGS)) {
        const settings = database.createObjectStore(OWNED_SETTINGS, { keyPath: 'id' });
        settings.createIndex('by-installation', 'installationKey', { unique: true });
        settings.createIndex('by-owner', 'ownerKey', { unique: false });
      }
      if (!database.objectStoreNames.contains(OWNED_BACKUPS)) createOwnedStore(database, OWNED_BACKUPS);
      if (!database.objectStoreNames.contains(QUARANTINE_DECISIONS)) {
        const decisions = database.createObjectStore(QUARANTINE_DECISIONS, { keyPath: 'id' });
        decisions.createIndex('by-store', 'storeName', { unique: false });
      }
    };
    request.onblocked = () => {
      blockedTimer ??= setTimeout(() => finish({ kind: 'blocked' }), 1_500);
    };
    request.onerror = () => finish({ kind: 'unavailable' });
    request.onsuccess = () => {
      if (blockedTimer !== null) { clearTimeout(blockedTimer); blockedTimer = null; }
      const database = request.result;
      if (settled) { database.close(); return; }
      const required = [LEGACY_MESSAGES, LEGACY_OUTBOX, SCHEDULED, VAULT_META, OWNED_MESSAGES, OWNED_OUTBOX, OWNED_DRAFTS, OWNED_READ_ANCHORS, OWNED_SETTINGS, OWNED_BACKUPS, QUARANTINE_DECISIONS];
      let complete = required.every((name) => database.objectStoreNames.contains(name));
      if (complete) {
        try {
          const check = database.transaction([OWNED_MESSAGES, OWNED_OUTBOX, OWNED_DRAFTS, OWNED_READ_ANCHORS, OWNED_SETTINGS, OWNED_BACKUPS], 'readonly');
          complete = ['by-owner', 'by-owner-target', 'by-owner-target-at', 'by-owner-at'].every((name) => check.objectStore(OWNED_MESSAGES).indexNames.contains(name))
            && ['by-owner', 'by-owner-intent'].every((name) => check.objectStore(OWNED_OUTBOX).indexNames.contains(name))
            && check.objectStore(OWNED_DRAFTS).indexNames.contains('by-owner')
            && check.objectStore(OWNED_READ_ANCHORS).indexNames.contains('by-owner')
            && check.objectStore(OWNED_BACKUPS).indexNames.contains('by-owner')
            && check.objectStore(OWNED_SETTINGS).indexNames.contains('by-installation');
        } catch { complete = false; }
      }
      database.onversionchange = () => {
        database.close();
        options.onVersionChange?.();
      };
      if (!complete) { database.close(); finish({ kind: 'incompatible' }); }
      else finish({ kind: 'ready', database });
    };
  });
}

/**
 * Delete every row of the legacy v1-v3 `messages` and `outbox` stores. Those
 * rows were written by the pre-v5 ports.js path and hold plaintext history and
 * plaintext queued text; nothing in the client reads them any more (there is
 * no shipped quarantine review UI), so keeping them only leaves plaintext on
 * disk. Idempotent and cheap on empty stores. Resolves false on any failure.
 */
export function purgeLegacyPlaintextStores(database: IDBDatabase): Promise<boolean> {
  return new Promise((resolve) => {
    let tx: IDBTransaction;
    try { tx = database.transaction([LEGACY_MESSAGES, LEGACY_OUTBOX], 'readwrite'); } catch { resolve(false); return; }
    try {
      tx.objectStore(LEGACY_MESSAGES).clear();
      tx.objectStore(LEGACY_OUTBOX).clear();
    } catch { try { tx.abort(); } catch { /* finished */ } resolve(false); return; }
    tx.oncomplete = () => resolve(true);
    tx.onerror = tx.onabort = () => resolve(false);
  });
}

export function ownerStorageKey(networkId: string, accountId: string | null, ownerRef: string, _connectionGeneration: number): string {
  return accountId === null
    ? canonicalTupleKey([networkId, 'guest-physical-epoch', ownerRef])
    : canonicalTupleKey([networkId, 'account', accountId]);
}

export function scopedRecordId(ownerKey: string, id: string): string {
  return canonicalTupleKey([ownerKey, id]);
}

export function requestPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexeddb_request_failed'));
  });
}

export function transactionPromise(transaction: IDBTransaction): Promise<void> {
  const promise = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('indexeddb_transaction_failed'));
    transaction.onabort = () => reject(transaction.error ?? new Error('indexeddb_transaction_aborted'));
  });
  void promise.catch(() => undefined);
  return promise;
}
