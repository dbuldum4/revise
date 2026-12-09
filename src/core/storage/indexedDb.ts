import type {
  AppPreferences,
  DocumentSnapshot,
  LocalAsset,
  PaperDocument,
} from '../../types/document';

const DB_NAME = 'revise-local-vault-v1';
const DB_VERSION = 1;
const DELETED_DOCUMENTS_KEY = 'deleted-document-ids';

const STORES = {
  documents: 'documents',
  snapshots: 'snapshots',
  assets: 'assets',
  meta: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
  }
  if (dbPromise) return dbPromise;

  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    let blocked = false;
    req.onupgradeneeded = () => {
      if (blocked) {
        req.transaction?.abort();
        return;
      }
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.documents)) {
        db.createObjectStore(STORES.documents, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.snapshots)) {
        const snapStore = db.createObjectStore(STORES.snapshots, { keyPath: 'id' });
        snapStore.createIndex('byDocument', 'documentId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.assets)) {
        const assetStore = db.createObjectStore(STORES.assets, { keyPath: 'id' });
        assetStore.createIndex('byDocument', 'documentId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.meta)) {
        db.createObjectStore(STORES.meta, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        if (dbPromise === opening) dbPromise = null;
      };
      db.onclose = () => {
        if (dbPromise === opening) dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
    req.onblocked = () => {
      blocked = true;
      reject(new Error('IndexedDB upgrade is blocked by another tab'));
    };
  });
  dbPromise = opening;
  void opening.catch(() => {
    if (dbPromise === opening) dbPromise = null;
  });
  return opening;
}

async function transaction<T>(
  stores: string | string[],
  mode: IDBTransactionMode,
  executor: (tx: IDBTransaction, capture: (value: T) => void) => void,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result: T;
    const fail = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.oncomplete = () => resolve(result);
    tx.onabort = fail;
    tx.onerror = fail;
    try {
      executor(tx, (value) => { result = value; });
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}

function txRequest<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return transaction<T>(storeName, mode, (tx, capture) => {
    const req = executor(tx.objectStore(storeName));
    req.onsuccess = () => capture(req.result);
  });
}

export const idbStore = {
  async listDocuments(): Promise<PaperDocument[]> {
    const docs = await txRequest<PaperDocument[]>(STORES.documents, 'readonly', (s) => s.getAll());
    return docs.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async putDocument(doc: PaperDocument): Promise<void> {
    await txRequest(STORES.documents, 'readwrite', (s) => s.put(doc));
  },

  getDocument(id: string): Promise<PaperDocument | undefined> {
    return txRequest(STORES.documents, 'readonly', (store) => store.get(id));
  },

  async deleteDocument(id: string): Promise<void> {
    await transaction([STORES.documents, STORES.snapshots, STORES.assets, STORES.meta], 'readwrite', (tx) => {
      tx.objectStore(STORES.documents).delete(id);
      updateDeletedDocuments(tx, (ids) => ids.add(id));
      for (const name of [STORES.snapshots, STORES.assets]) {
        const store = tx.objectStore(name);
        const request = store.index('byDocument').getAllKeys(IDBKeyRange.only(id));
        request.onsuccess = () => {
          for (const key of request.result) store.delete(key);
        };
      }
    });
  },

  async listDeletedDocumentIds(): Promise<string[]> {
    return await this.getMeta<string[]>(DELETED_DOCUMENTS_KEY) ?? [];
  },

  async restoreVault(documents: PaperDocument[], snapshots: DocumentSnapshot[], assets: LocalAsset[]): Promise<void> {
    await transaction([STORES.documents, STORES.snapshots, STORES.assets, STORES.meta], 'readwrite', (tx) => {
      const papers = tx.objectStore(STORES.documents);
      const versions = tx.objectStore(STORES.snapshots);
      for (const doc of documents) papers.put(doc);
      for (const snapshot of snapshots) versions.put(snapshot);
      replaceAssets(tx.objectStore(STORES.assets), assets);
      updateDeletedDocuments(tx, (ids) => {
        for (const doc of documents) ids.delete(doc.id);
      });
    });
  },

  async listSnapshots(documentId?: string): Promise<DocumentSnapshot[]> {
    const items = await txRequest<DocumentSnapshot[]>(STORES.snapshots, 'readonly', (store) => documentId
        ? store.index('byDocument').getAll(IDBKeyRange.only(documentId))
        : store.getAll());
    return items.sort((a, b) => b.timestamp - a.timestamp);
  },

  async putSnapshot(snapshot: DocumentSnapshot): Promise<void> {
    await txRequest(STORES.snapshots, 'readwrite', (s) => s.put(snapshot));
  },

  async deleteSnapshot(id: string): Promise<void> {
    await txRequest(STORES.snapshots, 'readwrite', (s) => s.delete(id));
  },

  async listAssets(documentId?: string): Promise<LocalAsset[]> {
    return txRequest<LocalAsset[]>(STORES.assets, 'readonly', (store) => documentId
        ? store.index('byDocument').getAll(IDBKeyRange.only(documentId))
        : store.getAll());
  },

  async putAsset(asset: LocalAsset): Promise<void> {
    await txRequest(STORES.assets, 'readwrite', (s) => s.put(asset));
  },

  async replaceAsset(asset: LocalAsset): Promise<void> {
    await transaction(STORES.assets, 'readwrite', (tx) => replaceAssets(tx.objectStore(STORES.assets), [asset]));
  },

  async deleteAsset(id: string): Promise<void> {
    await txRequest(STORES.assets, 'readwrite', (s) => s.delete(id));
  },

  async getMeta<T>(key: string): Promise<T | undefined> {
    const record = await txRequest<{ key: string; value: T } | undefined>(
      STORES.meta,
      'readonly',
      (s) => s.get(key),
    );
    return record?.value;
  },

  async setMeta<T>(key: string, value: T): Promise<void> {
    await txRequest(STORES.meta, 'readwrite', (s) => s.put({ key, value }));
  },

  async deleteMeta(key: string): Promise<void> {
    await txRequest(STORES.meta, 'readwrite', (s) => s.delete(key));
  },

  async getPreferences(): Promise<AppPreferences | undefined> {
    return this.getMeta<AppPreferences>('preferences');
  },

  async setPreferences(prefs: AppPreferences): Promise<void> {
    await this.setMeta('preferences', prefs);
  },
};

function updateDeletedDocuments(tx: IDBTransaction, update: (ids: Set<string>) => void) {
  const meta = tx.objectStore(STORES.meta);
  const request = meta.get(DELETED_DOCUMENTS_KEY);
  request.onsuccess = () => {
    const ids = new Set<string>(request.result?.value);
    update(ids);
    meta.put({ key: DELETED_DOCUMENTS_KEY, value: [...ids] });
  };
}

function replaceAssets(store: IDBObjectStore, assets: LocalAsset[]) {
  const byDocument = new Map<string, Map<string, LocalAsset>>();
  for (const asset of assets) {
    const byName = byDocument.get(asset.documentId) ?? new Map<string, LocalAsset>();
    const previous = byName.get(asset.filename);
    if (!previous || asset.createdAt >= previous.createdAt) byName.set(asset.filename, asset);
    byDocument.set(asset.documentId, byName);
  }
  for (const [documentId, byName] of byDocument) {
    const request = store.index('byDocument').getAll(IDBKeyRange.only(documentId));
    request.onsuccess = () => {
      for (const current of request.result as LocalAsset[]) {
        const replacement = byName.get(current.filename);
        if (replacement && replacement.id !== current.id) store.delete(current.id);
      }
      for (const asset of byName.values()) store.put(asset);
    };
  }
}
