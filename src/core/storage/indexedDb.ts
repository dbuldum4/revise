import type {
  AppPreferences,
  DocumentSnapshot,
  LocalAsset,
  PaperDocument,
} from '../../types/document';

const DB_NAME = 'revise-local-vault-v1';
const DB_VERSION = 1;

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

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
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
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open IndexedDB'));
    };
  });

  return dbPromise;
}

function txRequest<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = executor(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export const idbStore = {
  async listDocuments(): Promise<PaperDocument[]> {
    const docs = await txRequest<PaperDocument[]>(STORES.documents, 'readonly', (s) => s.getAll());
    return docs.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  async putDocument(doc: PaperDocument): Promise<void> {
    await txRequest(STORES.documents, 'readwrite', (s) => s.put(doc));
  },

  async deleteDocument(id: string): Promise<void> {
    await txRequest(STORES.documents, 'readwrite', (s) => s.delete(id));
  },

  async listSnapshots(documentId?: string): Promise<DocumentSnapshot[]> {
    const db = await openDb();
    return new Promise<DocumentSnapshot[]>((resolve, reject) => {
      const tx = db.transaction(STORES.snapshots, 'readonly');
      const store = tx.objectStore(STORES.snapshots);
      const req = documentId
        ? store.index('byDocument').getAll(IDBKeyRange.only(documentId))
        : store.getAll();
      req.onsuccess = () => {
        const items = (req.result as DocumentSnapshot[]).sort((a, b) => b.timestamp - a.timestamp);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  },

  async putSnapshot(snapshot: DocumentSnapshot): Promise<void> {
    await txRequest(STORES.snapshots, 'readwrite', (s) => s.put(snapshot));
  },

  async deleteSnapshot(id: string): Promise<void> {
    await txRequest(STORES.snapshots, 'readwrite', (s) => s.delete(id));
  },

  async listAssets(documentId?: string): Promise<LocalAsset[]> {
    const db = await openDb();
    return new Promise<LocalAsset[]>((resolve, reject) => {
      const tx = db.transaction(STORES.assets, 'readonly');
      const store = tx.objectStore(STORES.assets);
      const req = documentId
        ? store.index('byDocument').getAll(IDBKeyRange.only(documentId))
        : store.getAll();
      req.onsuccess = () => resolve(req.result as LocalAsset[]);
      req.onerror = () => reject(req.error);
    });
  },

  async putAsset(asset: LocalAsset): Promise<void> {
    await txRequest(STORES.assets, 'readwrite', (s) => s.put(asset));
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
