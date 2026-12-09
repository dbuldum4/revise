import type {
  AppPreferences,
  DocumentSnapshot,
  LocalAsset,
  PaperDocument,
  StorageHealth,
} from '../../types/document';
import { createStarterDocuments } from '../samples/starterPapers';
import { computeDocumentStats } from '../utils/textStats';
import { exportVaultZip, parseVaultBackup } from './backupVault';
import { diskFolderSync } from './fileSystemSync';
import { idbStore, isIndexedDbAvailable } from './indexedDb';
import { isOpfsAvailable, normalizeDocumentTimes, opfsStore, quickHash, revisionTime } from './opfs';
import { isLocalStorageAvailable, recoveryMirror } from './recoveryMirror';

export const DEFAULT_PREFERENCES: AppPreferences = {
  colorScheme: 'system',
  previewAlwaysLightPaper: false,
  previewColumns: 1,
  fontSizePx: 18,
  autoSnapshotMinutes: 5,
};

export interface BootResult {
  documents: PaperDocument[];
  preferences: AppPreferences;
  assets: LocalAsset[];
  health: StorageHealth;
  recoveredFromWal: boolean;
}

interface DocumentLayers {
  documents: Map<string, PaperDocument>;
  idb: Map<string, PaperDocument>;
  opfs: Map<string, PaperDocument>;
  wal: PaperDocument[];
  deleted: Set<string>;
  idbReadable: boolean;
}

class LocalStorageManager {
  private health: StorageHealth = {
    indexedDb: {
      available: isIndexedDbAvailable(),
      status: isIndexedDbAvailable() ? 'ok' : 'unavailable',
      detail: isIndexedDbAvailable() ? 'Ready' : 'Unavailable in this environment',
    },
    opfs: {
      available: isOpfsAvailable(),
      status: isOpfsAvailable() ? 'ok' : 'unavailable',
      detail: isOpfsAvailable() ? 'Ready' : 'Not supported by this browser',
    },
    recoveryMirror: {
      available: isLocalStorageAvailable(),
      status: isLocalStorageAvailable() ? 'ok' : 'unavailable',
      detail: isLocalStorageAvailable() ? 'Write-ahead journal active' : 'Unavailable',
    },
    diskFolder: {
      available: diskFolderSync.isSupported(),
      connected: false,
      mode: 'none',
      status: diskFolderSync.isSupported() ? 'ok' : 'unavailable',
      detail: diskFolderSync.isSupported()
        ? 'No folder linked (optional)'
        : 'Use Export / Import files in this browser',
    },
    totalDocuments: 0,
    totalSnapshots: 0,
  };

  private lastSnapshots = new Map<string, { timestamp: number; hash: string }>();
  private healthListeners = new Set<(h: StorageHealth) => void>();
  private pendingOperation: Promise<unknown> = Promise.resolve();
  private corruptOpfsRecords = new Set<string>();
  private failedLayers = new Set<'indexedDb' | 'opfs' | 'recoveryMirror'>();

  subscribeHealth(listener: (h: StorageHealth) => void): () => void {
    this.healthListeners.add(listener);
    listener(this.health);
    return () => this.healthListeners.delete(listener);
  }

  private emitHealth() {
    const snapshot = { ...this.health };
    for (const listener of this.healthListeners) listener(snapshot);
  }

  getHealth(): StorageHealth {
    return { ...this.health };
  }

  // Folder names and boot recovery are shared by every document. Use the same queue for
  // all mutations, and take the origin-wide lock when multiple tabs can access the vault.
  private withStorageLock<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.pendingOperation.then(async () => {
      const execute = () => {
        this.failedLayers.clear();
        return operation();
      };
      return typeof navigator !== 'undefined' && navigator.locks
        ? navigator.locks.request('revise-local-vault', execute)
        : execute();
    });
    this.pendingOperation = run.catch(() => {});
    return run;
  }

  boot(): Promise<BootResult> {
    if (typeof navigator !== 'undefined') {
      void navigator.storage?.persist?.().catch(() => {});
    }
    return this.withStorageLock(async () => {
      const layers = await this.readDocumentLayers();
      const { idb, wal, documents } = layers;
      const recoveredFromWal = wal.some((doc) =>
        documents.get(doc.id) === doc && !sameDocument(idb.get(doc.id), doc));
      await this.healLayers(layers);

      const walPrefs = recoveryMirror.readPreferences();
      const idbPrefs = await this.readIdb(() => idbStore.getPreferences(), undefined);
      const preferences = {
        ...DEFAULT_PREFERENCES,
        ...idbPrefs,
        ...walPrefs,
        ...((idbPrefs?.updatedAt ?? 0) >= (walPrefs?.updatedAt ?? 0) ? idbPrefs : walPrefs),
      };
      const assets = await this.readIdb(() => idbStore.listAssets(), []);
      this.lastSnapshots.clear();
      for (const snapshot of await this.readIdb(() => idbStore.listSnapshots(), [])) {
        if (!this.lastSnapshots.has(snapshot.documentId)) this.rememberSnapshot(snapshot);
      }

      const state = await diskFolderSync.init();
      this.updateDiskHealth(state);
      if (state.connected) {
        await this.reconcileDiskFolder(layers, assets);
      }

      if (!documents.size) {
        const starters = createStarterDocuments().filter((doc) =>
          !layers.deleted.has(doc.id) && !recoveryMirror.isDeleted(doc.id));
        for (const doc of starters) {
          documents.set(doc.id, doc);
          await this.healDocument(doc);
          if (state.connected) await this.syncDocumentToDisk(doc, assets);
        }
        for (const doc of starters) {
          // Snapshot failures degrade IndexedDB, while the starter remains usable.
          if (isIndexedDbAvailable()) {
            await this.createSnapshotLocked(doc, 'Initial draft', 'manual').catch(() => {});
          }
        }
      }

      await this.refreshQuotaAndCounts(documents.size);
      return {
        documents: sortDocuments(documents),
        preferences,
        assets,
        health: this.getHealth(),
        recoveredFromWal,
      };
    });
  }

  mirrorSync(doc: PaperDocument): void {
    this.writeRecovery(doc);
  }

  private writeRecovery(doc: PaperDocument): boolean {
    if (recoveryMirror.isDeleted(doc.id) || (recoveryMirror.readDocument(doc.id)?.updatedAt ?? -Infinity) > doc.updatedAt) {
      return false;
    }
    const saved = recoveryMirror.writeDocumentSync(doc);
    if (saved && !this.failedLayers.has('recoveryMirror')) {
      this.health.recoveryMirror = {
        available: true,
        status: 'ok',
        lastSavedAt: Date.now(),
        detail: 'Write-ahead crash journal up to date',
      };
    } else if (!saved && (this.health.recoveryMirror.available || typeof localStorage !== 'undefined')) {
      this.recoveryFailed('Could not update the write-ahead crash journal');
    }
    return saved;
  }

  private recoveryFailed(detail: string) {
    this.failedLayers.add('recoveryMirror');
    const changed = this.health.recoveryMirror.status !== 'degraded';
    this.health.recoveryMirror = { available: true, status: 'degraded', detail };
    if (changed) this.emitHealth();
  }

  saveDocument(
    incoming: PaperDocument,
    options: { createAutoSnapshot?: boolean; autoSnapshotMinutes?: number } = {},
  ): Promise<void> {
    return this.withStorageLock(async () => {
      const doc = normalizeDocumentTimes(incoming);
      const idb = await this.readIdb(() => idbStore.getDocument(doc.id), undefined);
      const deleted = await this.readIdb(() => idbStore.listDeletedDocumentIds(), []);
      if (deleted.includes(doc.id) || (!idb && recoveryMirror.isDeleted(doc.id))) return;
      const opfs = await this.readOpfsDocument(doc.id);
      const wal = recoveryMirror.readDocument(doc.id);
      const previous = latestDocument(idb, opfs);
      const latest = latestDocument(previous, wal);
      if (latest && latest.updatedAt > doc.updatedAt) return;

      const layers = diskFolderSync.getState().connected ? await this.readDocumentLayers() : undefined;
      await this.healDocument(doc, idb, opfs);
      if (layers) await this.syncDocumentToDisk(doc, [], previous, layers);

      if (options.createAutoSnapshot !== false && isIndexedDbAvailable()) {
        const intervalMs = (options.autoSnapshotMinutes ?? 5) * 60_000;
        const latestSnapshot = (await this.readIdb(() => idbStore.listSnapshots(doc.id), []))[0];
        if (latestSnapshot) this.rememberSnapshot(latestSnapshot);
        const last = this.lastSnapshots.get(doc.id);
        if (Date.now() - (last?.timestamp ?? 0) >= intervalMs && documentHash(doc) !== last?.hash) {
          await this.createSnapshotLocked(doc, 'Auto-snapshot', 'auto').catch(() => {});
        }
      }
      await this.refreshQuotaAndCounts();
    });
  }

  deleteDocument(doc: PaperDocument): Promise<void> {
    return this.withStorageLock(async () => {
      const layers = await this.readDocumentLayers();
      const latest = layers.documents.get(doc.id) ?? doc;
      if (diskFolderSync.getState().connected) {
        const allAssets = isIndexedDbAvailable() ? await idbStore.listAssets() : [];
        try {
          const folder = await diskFolderSync.readFolder(this.diskIdentityCandidates(layers, latest));
          await diskFolderSync.deleteDocumentFromDisk(latest, folder);
          for (const filename of new Set(allAssets.filter((asset) => asset.documentId === doc.id)
            .map((asset) => asset.filename))) {
            if (!allAssets.some((asset) => asset.documentId !== doc.id && asset.filename === filename)) {
              await diskFolderSync.deleteAssetFromDisk(filename);
            }
          }
        } catch (error) {
          this.diskFailed('Could not delete all files from the connected folder');
          throw error;
        }
      }
      const hasIdb = isIndexedDbAvailable();
      if (hasIdb) await this.writeIdb(() => idbStore.deleteDocument(doc.id), 'Could not delete the paper from IndexedDB');
      if (!recoveryMirror.deleteDocumentSync(doc.id)) {
        this.recoveryFailed('Could not record the deletion in the crash journal');
        if (!hasIdb) throw new Error('Could not record the paper deletion');
      }
      if (isOpfsAvailable()) {
        try {
          await opfsStore.deleteDocument(latest);
        } catch {
          this.setOpfsHealth('Could not remove the deleted paper from OPFS');
        }
      }
      this.lastSnapshots.delete(doc.id);
      await this.refreshQuotaAndCounts();
    });
  }

  createSnapshot(
    doc: PaperDocument,
    label: string,
    reason: DocumentSnapshot['reason'] = 'manual',
  ): Promise<DocumentSnapshot> {
    return this.withStorageLock(async () => {
      const snapshot = await this.createSnapshotLocked(doc, label, reason);
      await this.refreshQuotaAndCounts();
      return snapshot;
    });
  }

  private async createSnapshotLocked(
    doc: PaperDocument,
    label: string,
    reason: DocumentSnapshot['reason'],
  ): Promise<DocumentSnapshot> {
    const snapshot = makeSnapshot(doc, label, reason);
    await this.writeIdb(() => idbStore.putSnapshot(snapshot), 'Could not save the snapshot');
    this.rememberSnapshot(snapshot);
    if (reason === 'auto') {
      const all = await this.readIdb(() => idbStore.listSnapshots(doc.id), []);
      for (const old of all.filter((entry) => entry.reason === 'auto').slice(40)) {
        await this.writeIdb(() => idbStore.deleteSnapshot(old.id), 'Could not prune old snapshots');
      }
    }
    return snapshot;
  }

  private rememberSnapshot(snapshot: DocumentSnapshot) {
    const timestamp = revisionTime(snapshot.timestamp);
    const previous = this.lastSnapshots.get(snapshot.documentId);
    if (!previous || timestamp >= previous.timestamp) {
      this.lastSnapshots.set(snapshot.documentId, {
        timestamp,
        hash: documentHash(snapshot),
      });
    }
  }

  async listSnapshots(documentId: string): Promise<DocumentSnapshot[]> {
    if (!isIndexedDbAvailable()) return [];
    return idbStore.listSnapshots(documentId);
  }

  deleteSnapshot(id: string): Promise<void> {
    return this.withStorageLock(async () => {
      if (!isIndexedDbAvailable()) return;
      await idbStore.deleteSnapshot(id);
      this.lastSnapshots.clear();
      await this.refreshQuotaAndCounts();
    });
  }

  saveAsset(asset: LocalAsset): Promise<void> {
    return this.withStorageLock(async () => {
      await this.writeIdb(() => idbStore.replaceAsset(asset), 'Could not save the figure');
      if (diskFolderSync.getState().connected) {
        try {
          await diskFolderSync.writeAsset(asset);
        } catch {
          this.diskFailed('Figure saved locally but could not be synced to the connected folder');
        }
      }
    });
  }

  deleteAsset(id: string): Promise<void> {
    return this.withStorageLock(async () => {
      if (!isIndexedDbAvailable()) return;
      const assets = await idbStore.listAssets();
      const asset = assets.find((entry) => entry.id === id);
      if (asset && diskFolderSync.getState().connected &&
        !assets.some((entry) => entry.id !== id && entry.filename === asset.filename)) {
        try {
          await diskFolderSync.deleteAssetFromDisk(asset.filename);
        } catch (error) {
          this.diskFailed('Could not delete the figure from the connected folder');
          throw error;
        }
      }
      await idbStore.deleteAsset(id);
    });
  }

  savePreferences(prefs: AppPreferences): Promise<void> {
    const stamped: AppPreferences = { ...prefs, updatedAt: Date.now() };
    recoveryMirror.writePreferences(stamped);
    return this.withStorageLock(async () => {
      if (isIndexedDbAvailable()) {
        const journal = recoveryMirror.readPreferences();
        const latest = journal && revisionTime(journal.updatedAt ?? 0) >= revisionTime(stamped.updatedAt ?? 0)
          ? journal : stamped;
        const stored = await this.readIdb(() => idbStore.getPreferences(), undefined);
        if (revisionTime(latest.updatedAt ?? 0) >= revisionTime(stored?.updatedAt ?? 0)) {
          await this.writeIdb(() => idbStore.setPreferences(latest), 'Could not save preferences').catch(() => {});
        }
      }
    });
  }

  async connectDiskFolder(currentDocs: PaperDocument[]): Promise<{
    connected: boolean;
    importedDocs: PaperDocument[];
  }> {
    // The picker must start during the user gesture. The storage queue holds subsequent writes
    // behind the connection and its first scan.
    const selection = diskFolderSync.isElectron() ? undefined : diskFolderSync.pickWebFolder();
    void selection?.catch(() => {});
    return this.withStorageLock(async () => {
      const state = await diskFolderSync.connectFolder(selection);
      this.updateDiskHealth(state);
      if (!state.connected) return { connected: false, importedDocs: [] };

      const layers = await this.readDocumentLayers();
      const { documents } = layers;
      mergeDocuments(documents, currentDocs.filter((doc) =>
        !layers.deleted.has(doc.id) && (layers.idb.has(doc.id) || !recoveryMirror.isDeleted(doc.id))));
      await this.healLayers(layers);
      const assets = await this.readIdb(() => idbStore.listAssets(), []);
      const importedDocs = await this.reconcileDiskFolder(layers, assets);
      await this.refreshQuotaAndCounts(documents.size);
      return { connected: true, importedDocs };
    });
  }

  reconnectDiskFolder(): Promise<boolean> {
    return this.withStorageLock(async () => {
      let state: Awaited<ReturnType<typeof diskFolderSync.reconnectSavedWebFolder>>;
      try {
        state = await diskFolderSync.reconnectSavedWebFolder();
      } catch {
        this.diskFailed('Could not restore access to the connected folder');
        return false;
      }
      this.updateDiskHealth(state);
      if (state.connected) {
        const layers = await this.readDocumentLayers();
        await this.healLayers(layers);
        const assets = await this.readIdb(() => idbStore.listAssets(), []);
        await this.reconcileDiskFolder(layers, assets);
        await this.refreshQuotaAndCounts(layers.documents.size);
      } else {
        this.emitHealth();
      }
      return state.connected;
    });
  }

  disconnectDiskFolder(): Promise<void> {
    return this.withStorageLock(async () => {
      await diskFolderSync.disconnectFolder();
      this.updateDiskHealth(diskFolderSync.getState());
      this.emitHealth();
    });
  }

  async exportFullVaultBackup(): Promise<{ bytes: Uint8Array; filename: string }> {
    const vault = await this.withStorageLock(async () => {
      const { documents } = await this.readDocumentLayers(true);
      const snapshots = await this.readIdb(() => idbStore.listSnapshots(), undefined);
      const assets = await this.readIdb(() => idbStore.listAssets(), undefined);
      if (isIndexedDbAvailable() && (!snapshots || !assets)) {
        throw new Error('Could not export the full vault because IndexedDB history or figures could not be read');
      }
      this.emitHealth();
      return { documents: sortDocuments(documents), snapshots: snapshots ?? [], assets: assets ?? [] };
    });
    return exportVaultZip(vault);
  }

  async importFullVaultBackup(bytes: Uint8Array | string): Promise<PaperDocument[]> {
    const archive = await parseVaultBackup(bytes);
    return this.withStorageLock(async () => {
      const layers = await this.readDocumentLayers();
      if (!layers.idbReadable) {
        throw new Error('Could not restore the vault because IndexedDB could not be read');
      }
      const { documents, opfs } = layers;
      const safetySnapshots: DocumentSnapshot[] = [];
      const stamped = Date.now();
      const imported = archive.documents.map((doc) => {
        const persisted = documents.get(doc.id);
        const current = persisted && latestDocument(recoveryMirror.readDocument(doc.id), persisted);
        if (current) safetySnapshots.push(makeSnapshot(current, 'Before vault import', 'pre-import'));
        return { ...doc, updatedAt: stamped };
      });
      // Only IndexedDB can commit the whole archive and its safety snapshots together.
      await this.writeIdb(() => idbStore.restoreVault(imported, [...archive.snapshots, ...safetySnapshots], archive.assets),
        'Could not restore the vault and its safety snapshots');
      for (const snapshot of safetySnapshots) this.rememberSnapshot(snapshot);
      for (const doc of imported) {
        recoveryMirror.clearDeletion(doc.id);
        await this.healDocument(doc, doc, opfs.get(doc.id));
      }
      for (const doc of imported) {
        const previous = documents.get(doc.id);
        documents.set(doc.id, doc);
        if (diskFolderSync.getState().connected) {
          await this.syncDocumentToDisk(doc, archive.assets, previous, layers);
        }
      }
      await this.refreshQuotaAndCounts(documents.size);
      return imported;
    });
  }

  private async readDocumentLayers(requireComplete = false): Promise<DocumentLayers> {
    const stored = await this.readIdb(() => idbStore.listDocuments(), undefined);
    const deletedIds = await this.readIdb(() => idbStore.listDeletedDocumentIds(), undefined);
    const idbReadable = Boolean(stored && deletedIds);
    if (idbReadable && stored && !this.failedLayers.has('indexedDb')) {
      this.health.indexedDb = {
        available: true,
        status: 'ok',
        detail: `${stored.length} document(s) stored locally`,
      };
    }
    const idb = new Map(stored?.map((doc) => [doc.id, doc]));
    const deleted = new Set(deletedIds);
    const opfs = new Map<string, PaperDocument>();
    let opfsReadable = true;
    if (isOpfsAvailable()) {
      try {
        const corrupt = new Set<string>();
        for (const doc of await opfsStore.recoverAllDocuments((name) => corrupt.add(name))) opfs.set(doc.id, doc);
        this.corruptOpfsRecords = corrupt;
        opfsReadable = corrupt.size === 0;
        this.setOpfsHealth();
      } catch {
        opfsReadable = false;
        this.setOpfsHealth('Could not read the OPFS mirror');
      }
    }
    let walReadable = true;
    const wal = typeof localStorage === 'undefined' ? [] : recoveryMirror.readAllDocuments(() => { walReadable = false; });
    if (!walReadable) this.recoveryFailed('Some crash journal entries could not be read');
    if (requireComplete && ((isIndexedDbAvailable() && !idbReadable) || !opfsReadable || !walReadable)) {
      this.emitHealth();
      throw new Error('Could not export the full vault because a local storage layer could not be read');
    }
    const documents = new Map<string, PaperDocument>();
    mergeDocuments(documents, idb.values());
    mergeDocuments(documents, opfs.values());
    mergeDocuments(documents, wal, true);
    for (const id of documents.keys()) {
      if (deleted.has(id) || (!idb.has(id) && recoveryMirror.isDeleted(id))) documents.delete(id);
    }
    return { idb, opfs, wal, documents, deleted, idbReadable };
  }

  private async healLayers({ documents, idb, opfs }: DocumentLayers) {
    for (const doc of documents.values()) {
      await this.healDocument(doc, idb.get(doc.id), opfs.get(doc.id));
    }
  }

  private async healDocument(doc: PaperDocument, idb?: PaperDocument, opfs?: PaperDocument): Promise<boolean> {
    let saved = this.writeRecovery(doc);
    if (isIndexedDbAvailable()) {
      try {
        if (!sameDocument(idb, doc)) {
          await this.writeIdb(() => idbStore.putDocument(doc), 'Could not save the document to IndexedDB');
        }
        saved = true;
      } catch {
        // Reported through IndexedDB health. Continue to the other layers.
      }
    }
    if (isOpfsAvailable()) {
      try {
        if (!sameDocument(opfs, doc) || !await opfsStore.hasPortableCopy(doc)) {
          await opfsStore.writeDocument(doc, opfs);
          this.corruptOpfsRecords.delete(`${doc.id}.revise.json`);
          this.setOpfsHealth();
        }
        saved = true;
      } catch {
        this.setOpfsHealth('Could not write the OPFS mirror');
      }
    }
    return saved;
  }

  private async readOpfsDocument(id: string): Promise<PaperDocument | undefined> {
    if (!isOpfsAvailable()) return;
    try {
      return await opfsStore.readDocument(id);
    } catch {
      this.setOpfsHealth('Could not read the OPFS document');
    }
  }

  private setOpfsHealth(error?: string) {
    if (error) this.failedLayers.add('opfs');
    else if (this.failedLayers.has('opfs')) return;
    const corrupt = this.corruptOpfsRecords.size;
    this.health.opfs = {
      available: true,
      status: error || corrupt ? 'degraded' : 'ok',
      detail: error ?? (corrupt ? `Could not recover ${corrupt} OPFS document file(s)` : 'OPFS mirror active'),
    };
  }

  private async readIdb<T>(read: () => Promise<T>, fallback: T): Promise<T> {
    if (!isIndexedDbAvailable()) return fallback;
    try {
      return await read();
    } catch {
      this.idbFailed('Could not read IndexedDB');
      return fallback;
    }
  }

  private async writeIdb(write: () => Promise<void>, errorMessage: string) {
    try {
      if (!isIndexedDbAvailable()) throw new Error('IndexedDB is unavailable');
      await write();
      if (!this.failedLayers.has('indexedDb')) {
        this.health.indexedDb = {
          available: true,
          status: 'ok',
          lastSavedAt: Date.now(),
          detail: 'Saved to the local IndexedDB vault',
        };
      }
    } catch (cause) {
      this.idbFailed(errorMessage);
      throw new Error(errorMessage, { cause });
    }
  }

  private idbFailed(detail: string) {
    this.failedLayers.add('indexedDb');
    const available = isIndexedDbAvailable();
    this.health.indexedDb = { available, status: available ? 'degraded' : 'unavailable', detail };
    this.emitHealth();
  }

  private diskIdentityCandidates(layers: DocumentLayers, ...extra: Array<PaperDocument | undefined>) {
    return [...layers.idb.values(), ...layers.opfs.values(), ...layers.documents.values(),
      ...extra.filter((doc): doc is PaperDocument => doc !== undefined)];
  }

  private async reconcileDiskFolder(layers: DocumentLayers, assets: LocalAsset[]) {
    const { documents, idb, opfs, deleted } = layers;
    const imported: PaperDocument[] = [];
    try {
      const folder = await diskFolderSync.readFolder(this.diskIdentityCandidates(layers), true, true);
      let hadErrors = folder.unreadable.size > 0;
      const diskById = new Map<string, (typeof folder.records)[number]>();
      for (const record of folder.records) {
        if (deleted.has(record.doc.id) || (!idb.has(record.doc.id) && recoveryMirror.isDeleted(record.doc.id))) continue;
        const previous = diskById.get(record.doc.id);
        if (!previous || record.doc.updatedAt > previous.doc.updatedAt) diskById.set(record.doc.id, record);
      }
      for (const { doc, matches } of diskById.values()) {
        const local = latestDocument(documents.get(doc.id), recoveryMirror.readDocument(doc.id));
        if (local) documents.set(doc.id, local);
        if (!local || (doc.updatedAt > local.updatedAt && !matches(local))) {
          const next = local ? { ...doc, createdAt: local.createdAt } : doc;
          if (local) {
            try {
              await this.createSnapshotLocked(local, 'Before folder sync', 'pre-import');
            } catch {
              hadErrors = true;
              continue;
            }
          }
          if (await this.healDocument(next, idb.get(next.id), opfs.get(next.id))) {
            documents.set(next.id, next);
            imported.push(next);
          } else {
            hadErrors = true;
          }
        }
      }

      for (const doc of documents.values()) {
        const disk = diskById.get(doc.id);
        if (!disk || doc.updatedAt > disk.doc.updatedAt) {
          try {
            if (disk?.matchedByLegacyTitle && !disk.matches(doc)) {
              await this.createSnapshotLocked(disk.doc, 'Disk version before folder sync', 'pre-import');
            }
            if (!await diskFolderSync.writeDocumentToDisk(doc, [], folder)) hadErrors = true;
          } catch {
            hadErrors = true;
          }
        }
      }
      if (!await this.reconcileDiskFigures(folder.figures, documents, assets)) hadErrors = true;
      if (hadErrors) this.diskFailed('Some connected folder files could not be synced');
    } catch {
      this.diskFailed('Could not read the connected folder');
    }
    return imported;
  }

  private async reconcileDiskFigures(
    files: Awaited<ReturnType<typeof diskFolderSync.readFolder>>['figures'],
    documents: Map<string, PaperDocument>,
    assets: LocalAsset[],
  ): Promise<boolean> {
    let ok = true;
    const boundedFiles = files.map((file) => ({ ...file, updatedAt: revisionTime(Math.floor(file.updatedAt)) }));
    const disk = new Map(boundedFiles.map((file) => [file.relativePath, file]));
    const newest = new Map<string, LocalAsset>();
    for (const asset of assets) {
      const current = newest.get(asset.filename);
      if (!current || revisionTime(current.createdAt) < revisionTime(asset.createdAt)) newest.set(asset.filename, asset);
    }
    for (const file of boundedFiles) {
      if (file.unreadable) {
        ok = false;
        continue;
      }
      for (const doc of documents.values()) {
        const local = assets.find((a) => a.documentId === doc.id && a.filename === file.relativePath);
        if (!local && !doc.body.includes(file.relativePath)) continue;
        if (local?.dataUrl.split(',')[1] === file.content || (local && revisionTime(local.createdAt) >= file.updatedAt)) continue;
        const mimeType = local?.mimeType ?? figureMimeType(file.relativePath);
        const asset: LocalAsset = {
          id: local?.id ?? `asset-${crypto.randomUUID()}`,
          documentId: doc.id,
          filename: file.relativePath,
          mimeType,
          dataUrl: `data:${mimeType};base64,${file.content}`,
          sizeBytes: Math.floor(file.content.replace(/=+$/, '').length * 3 / 4),
          createdAt: file.updatedAt,
        };
        try {
          await this.writeIdb(() => idbStore.replaceAsset(asset), 'Could not import a figure');
          if (local) assets.splice(assets.indexOf(local), 1, asset);
          else assets.push(asset);
        } catch {
          ok = false;
        }
      }
    }
    for (const asset of newest.values()) {
      const file = disk.get(asset.filename);
      if (file && (file.unreadable || file.updatedAt >= revisionTime(asset.createdAt))) continue;
      try {
        await diskFolderSync.writeAsset(asset);
      } catch {
        ok = false;
      }
    }
    return ok;
  }

  private async syncDocumentToDisk(
    doc: PaperDocument, assets: LocalAsset[], previous?: PaperDocument, layers?: DocumentLayers,
  ) {
    try {
      const folder = await diskFolderSync.readFolder(this.diskIdentityCandidates(layers ?? await this.readDocumentLayers(), doc, previous));
      if (await diskFolderSync.writeDocumentToDisk(doc, assets, folder, previous)) {
        this.health.diskFolder.lastSavedAt = Date.now();
      } else {
        this.diskFailed(`A newer disk revision of "${doc.metadata.title}" was left in the connected folder`);
      }
    } catch {
      this.diskFailed('Could not write to the connected folder');
    }
  }

  private diskFailed(detail: string) {
    this.health.diskFolder = { ...this.health.diskFolder, status: 'degraded', detail };
    this.emitHealth();
  }

  private updateDiskHealth(
    state: ReturnType<typeof diskFolderSync.getState> & { needsPermissionReconnect?: boolean },
  ) {
    this.health.diskFolder = {
      available: diskFolderSync.isSupported(),
      connected: state.connected,
      folderName: state.folderName,
      mode: state.mode,
      status: state.connected
        ? 'ok'
        : state.needsPermissionReconnect
          ? 'degraded'
          : diskFolderSync.isSupported()
            ? 'ok'
            : 'unavailable',
      detail: state.connected
        ? `Synced to "${state.folderName}" (${state.mode === 'electron-fs' ? 'Native macOS FS' : 'File System Access API'})`
        : state.needsPermissionReconnect
          ? `Click Reconnect to re-authorize "${state.folderName}"`
          : diskFolderSync.isSupported()
            ? 'Connect a local folder for real-time .md + .bib files on disk'
            : 'Folder picker not available in this browser; use ZIP / .md export',
    };
  }

  private async refreshQuotaAndCounts(knownDocCount?: number) {
    if (knownDocCount !== undefined) this.health.totalDocuments = knownDocCount;
    try {
      if (isIndexedDbAvailable()) {
        const docs = knownDocCount ?? (await idbStore.listDocuments()).length;
        const snaps = (await idbStore.listSnapshots()).length;
        this.health.totalDocuments = docs;
        this.health.totalSnapshots = snaps;
      } else {
        this.health.totalDocuments = knownDocCount ?? recoveryMirror.listIds().length;
      }
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        this.health.estimatedQuotaBytes = est.quota;
        this.health.estimatedUsageBytes = est.usage;
      }
    } catch {
      // Non-fatal
    }
    this.emitHealth();
  }
}

export const storageManager = new LocalStorageManager();

function mergeDocuments(target: Map<string, PaperDocument>, source: Iterable<PaperDocument>, preferTies = false) {
  for (const candidate of source) {
    const doc = normalizeDocumentTimes(candidate);
    const previous = target.get(doc.id)?.updatedAt ?? -Infinity;
    if (doc.updatedAt > previous || (preferTies && doc.updatedAt === previous)) target.set(doc.id, doc);
  }
}

function sortDocuments(documents: Map<string, PaperDocument>): PaperDocument[] {
  return [...documents.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

function latestDocument(...docs: Array<PaperDocument | undefined>): PaperDocument | undefined {
  let latest: PaperDocument | undefined;
  for (const candidate of docs) {
    if (!candidate) continue;
    const doc = normalizeDocumentTimes(candidate);
    if (!latest || doc.updatedAt > latest.updatedAt) latest = doc;
  }
  return latest;
}

function sameDocument(current: PaperDocument | undefined, doc: PaperDocument): boolean {
  return current !== undefined && current.updatedAt === doc.updatedAt && current.slug === doc.slug &&
    current.createdAt === doc.createdAt && documentHash(current) === documentHash(doc);
}

function makeSnapshot(doc: PaperDocument, label: string, reason: DocumentSnapshot['reason']): DocumentSnapshot {
  const timestamp = Date.now();
  return {
    id: `snap-${timestamp}-${crypto.randomUUID()}`,
    documentId: doc.id,
    label,
    reason,
    timestamp,
    metadata: structuredClone(doc.metadata),
    body: doc.body,
    bibtex: doc.bibtex,
    wordCount: computeDocumentStats(doc.body, doc.metadata.abstract).words,
  };
}

function documentHash(doc: Pick<PaperDocument, 'metadata' | 'body' | 'bibtex'>): string {
  const { title, shortTitle, authors, date, abstract, keywords, bibliographyStyle } = doc.metadata;
  return quickHash(JSON.stringify([
    title, shortTitle, authors.map(({ name, affiliation, email, equalContribution, corresponding }) =>
      [name, affiliation, email, equalContribution, corresponding]), date, abstract, keywords,
    bibliographyStyle, doc.body, doc.bibtex,
  ]));
}

function figureMimeType(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase();
  switch (extension) {
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'svg': return 'image/svg+xml';
    case 'png':
    case 'gif':
    case 'webp':
    case 'avif': return `image/${extension}`;
    default: return 'application/octet-stream';
  }
}
