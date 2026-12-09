// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
});
