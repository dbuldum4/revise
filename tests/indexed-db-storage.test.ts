// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBlankDocument } from '../src/core/storage';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('IndexedDB transaction lifecycle', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('rejects a blocked database open and closes the outdated request if it later succeeds', async () => {
    const request: Partial<IDBOpenDBRequest> = {};
    const open = vi.fn(() => request);
    vi.stubGlobal('indexedDB', { open });
    const { idbStore } = await import('../src/core/storage/indexedDb');
    const read = idbStore.listDocuments();
    const rejected = expect(read).rejects.toThrow('blocked by another tab');
    request.onblocked?.call(request as IDBOpenDBRequest, {} as IDBVersionChangeEvent);
    await rejected;

    const close = vi.fn();
    Object.defineProperty(request, 'result', { value: { close } });
    request.onsuccess?.call(request as IDBOpenDBRequest, {} as Event);
    expect(close).toHaveBeenCalledOnce();
  });

  it('waits for transaction completion and rejects a successful request when the transaction aborts', async () => {
    const openRequest: Partial<IDBOpenDBRequest> = {};
    const request: Partial<IDBRequest> = {};
    const transaction: Partial<IDBTransaction> = {};
    const index = { getAll: () => request };
    const store = { getAll: () => request, index: () => index };
    Object.defineProperty(transaction, 'objectStore', { value: () => store });
    const db = { transaction: () => transaction, close: vi.fn() };
    Object.defineProperty(openRequest, 'result', { value: db });
    vi.stubGlobal('indexedDB', { open: () => openRequest });
    vi.stubGlobal('IDBKeyRange', { only: vi.fn() });
    const { idbStore } = await import('../src/core/storage/indexedDb');
    const assets = idbStore.listAssets('doc');
    const fulfilled = vi.fn();
    void assets.then(fulfilled);
    openRequest.onsuccess?.call(openRequest as IDBOpenDBRequest, {} as Event);
    await tick();

    Object.defineProperty(request, 'result', { value: [], configurable: true });
    request.onsuccess?.call(request as IDBRequest, {} as Event);
    await tick();
    expect(fulfilled).not.toHaveBeenCalled();
    transaction.oncomplete?.call(transaction as IDBTransaction, {} as Event);
    await expect(assets).resolves.toEqual([]);

    const snapshots = idbStore.listSnapshots('doc');
    const rejected = expect(snapshots).rejects.toThrow('IndexedDB transaction failed');
    await tick();
    request.onsuccess?.call(request as IDBRequest, {} as Event);
    transaction.onabort?.call(transaction as IDBTransaction, {} as Event);
    await rejected;
  });

  it('stages archive documents, snapshots, asset replacement, and tombstone changes in one transaction', async () => {
    const doc = createBlankDocument({ id: 'doc-revise-main', slug: 'untitled' });
    const openRequest: Partial<IDBOpenDBRequest> = {};
    const assetRequest: Partial<IDBRequest> = {};
    const metaRequest: Partial<IDBRequest> = {};
    const tx: Partial<IDBTransaction> = {};
    const asset = {
      id: 'new', documentId: doc.id, filename: 'figures/example.png', mimeType: 'image/png',
      sizeBytes: 1, dataUrl: 'data:image/png;base64,AA==', createdAt: 1,
    };
    const snapshot = {
      id: 'snapshot', documentId: doc.id, label: 'Before import', reason: 'pre-import' as const,
      metadata: doc.metadata, body: doc.body, bibtex: doc.bibtex, timestamp: 1, wordCount: 0,
    };
    const stores = {
      documents: { put: vi.fn() },
      snapshots: { put: vi.fn() },
      assets: { put: vi.fn(), delete: vi.fn(), index: () => ({ getAll: () => assetRequest }) },
      meta: { put: vi.fn(), get: () => metaRequest },
    };
    Object.defineProperty(tx, 'objectStore', { value: (name: keyof typeof stores) => stores[name] });
    const transaction = vi.fn(() => tx);
    Object.defineProperty(openRequest, 'result', { value: { transaction } });
    Object.defineProperty(assetRequest, 'result', { value: [{ ...asset, id: 'old' }] });
    Object.defineProperty(metaRequest, 'result', { value: { value: [doc.id, 'other'] } });
    vi.stubGlobal('indexedDB', { open: () => openRequest });
    vi.stubGlobal('IDBKeyRange', { only: vi.fn() });
    const { idbStore } = await import('../src/core/storage/indexedDb');
    const restore = idbStore.restoreVault([doc], [snapshot], [asset]);
    const rejected = expect(restore).rejects.toThrow('IndexedDB transaction failed');
    openRequest.onsuccess?.call(openRequest as IDBOpenDBRequest, {} as Event);
    await tick();

    assetRequest.onsuccess?.call(assetRequest as IDBRequest, {} as Event);
    metaRequest.onsuccess?.call(metaRequest as IDBRequest, {} as Event);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(['documents', 'snapshots', 'assets', 'meta'], 'readwrite');
    expect(stores.documents.put).toHaveBeenCalledWith(doc);
    expect(stores.snapshots.put).toHaveBeenCalledWith(snapshot);
    expect(stores.assets.delete).toHaveBeenCalledWith('old');
    expect(stores.assets.put).toHaveBeenCalledWith(asset);
    expect(stores.meta.put).toHaveBeenCalledWith({ key: 'deleted-document-ids', value: ['other'] });
    tx.onabort?.call(tx as IDBTransaction, {} as Event);
    await rejected;
  });
});
