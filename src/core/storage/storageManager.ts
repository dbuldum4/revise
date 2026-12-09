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
import { isOpfsAvailable, opfsStore } from './opfs';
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

  private lastSnapshotTime = new Map<string, number>();
  private lastSnapshotHash = new Map<string, string>();
  private healthListeners = new Set<(h: StorageHealth) => void>();

  subscribeHealth(listener: (h: StorageHealth) => void): () => void {
    this.healthListeners.add(listener);
    listener(this.health);
    return () => this.healthListeners.delete(listener);
  }

  private emitHealth() {
    const snapshot = { ...this.health };
    for (const listener of this.healthListeners) {
      listener(snapshot);
    }
  }

  getHealth(): StorageHealth {
    return { ...this.health };
  }

  async boot(): Promise<BootResult> {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      try {
        await navigator.storage.persist();
      } catch {
        // Non-fatal
      }
    }

    let idbDocs: PaperDocument[] = [];
    let opfsDocs: PaperDocument[] = [];
    const walDocs = recoveryMirror.readAllDocuments();

    if (isIndexedDbAvailable()) {
      try {
        idbDocs = await idbStore.listDocuments();
        this.health.indexedDb = {
          available: true,
          status: 'ok',
          detail: `${idbDocs.length} document${idbDocs.length === 1 ? '' : 's'} stored locally`,
        };
      } catch {
        this.health.indexedDb = {
          available: true,
          status: 'degraded',
          detail: 'IndexedDB read failed — using fallback layers',
        };
      }
    }

    if (isOpfsAvailable()) {
      try {
        opfsDocs = await opfsStore.recoverAllDocuments();
        this.health.opfs = {
          available: true,
          status: 'ok',
          detail: `Origin Private File System active (${opfsDocs.length} mirrored)`,
        };
      } catch {
        this.health.opfs = {
          available: true,
          status: 'degraded',
          detail: 'OPFS mirror unavailable',
        };
      }
    }

    const mergedMap = new Map<string, PaperDocument>();
    let recoveredFromWal = false;

    for (const doc of idbDocs) mergedMap.set(doc.id, doc);
    for (const doc of opfsDocs) {
      const cur = mergedMap.get(doc.id);
      if (!cur || doc.updatedAt > cur.updatedAt) mergedMap.set(doc.id, doc);
    }
    for (const doc of walDocs) {
      const cur = mergedMap.get(doc.id);
      if (!cur || doc.updatedAt > cur.updatedAt) {
        mergedMap.set(doc.id, doc);
        if (idbDocs.length > 0) recoveredFromWal = true;
      }
    }

    let documents = Array.from(mergedMap.values()).sort((a, b) => b.updatedAt - a.updatedAt);

    if (documents.length === 0) {
      documents = createStarterDocuments();
      for (const doc of documents) {
        await this.saveDocument(doc, { createAutoSnapshot: false });
        await this.createSnapshot(doc, 'Initial draft', 'manual');
      }
    } else if (recoveredFromWal) {
      for (const doc of documents) {
        await this.saveDocument(doc, { createAutoSnapshot: false });
      }
    }

    const folderState = await diskFolderSync.init();
    this.updateDiskHealth(folderState);

    let preferences = DEFAULT_PREFERENCES;
    let assets: LocalAsset[] = [];

    const walPrefs = recoveryMirror.readPreferences();
    if (walPrefs) preferences = { ...DEFAULT_PREFERENCES, ...walPrefs };

    if (isIndexedDbAvailable()) {
      try {
        const idbPrefs = await idbStore.getPreferences();
        if (idbPrefs) {
          const walTs = walPrefs?.updatedAt ?? 0;
          const idbTs = idbPrefs.updatedAt ?? 0;
          if (!walPrefs || idbTs >= walTs) {
            preferences = { ...preferences, ...idbPrefs };
          } else {
            preferences = { ...DEFAULT_PREFERENCES, ...idbPrefs, ...walPrefs };
          }
        }
        assets = await idbStore.listAssets();
      } catch {
        // Non-fatal
      }
    }

    await this.refreshQuotaAndCounts(documents.length);
    return {
      documents,
      preferences,
      assets,
      health: this.getHealth(),
      recoveredFromWal,
    };
  }

  mirrorSync(doc: PaperDocument): void {
    const ok = recoveryMirror.writeDocumentSync(doc);
    if (ok) {
      this.health.recoveryMirror = {
        available: true,
        status: 'ok',
        lastSavedAt: Date.now(),
        detail: 'Write-ahead crash journal up to date',
      };
    }
  }

  async saveDocument(
    doc: PaperDocument,
    options: { createAutoSnapshot?: boolean; autoSnapshotMinutes?: number } = {},
  ): Promise<void> {
    const now = Date.now();
    this.mirrorSync(doc);

    if (isIndexedDbAvailable()) {
      try {
        await idbStore.putDocument(doc);
        this.health.indexedDb = {
          available: true,
          status: 'ok',
          lastSavedAt: now,
          detail: 'Saved to local IndexedDB vault',
        };
      } catch {
        this.health.indexedDb = {
          available: true,
          status: 'degraded',
          detail: 'IndexedDB write failed — preserved in crash mirror',
        };
      }
    }

    if (isOpfsAvailable()) {
      try {
        await opfsStore.writeDocument(doc);
        this.health.opfs = {
          available: true,
          status: 'ok',
          lastSavedAt: now,
          detail: 'Mirrored to Origin Private File System',
        };
      } catch {
        this.health.opfs = {
          available: true,
          status: 'degraded',
          detail: 'OPFS write failed',
        };
      }
    }

    const diskState = diskFolderSync.getState();
    if (diskState.connected) {
      try {
        const docAssets = isIndexedDbAvailable() ? await idbStore.listAssets(doc.id) : [];
        await diskFolderSync.writeDocumentToDisk(doc, docAssets);
        this.health.diskFolder = {
          available: true,
          connected: true,
          folderName: diskState.folderName,
          mode: diskState.mode,
          status: 'ok',
          lastSavedAt: now,
          detail: `Synced to disk folder "${diskState.folderName}"`,
        };
      } catch {
        this.health.diskFolder = {
          ...this.health.diskFolder,
          status: 'degraded',
          detail: 'Disk folder write failed — re-link folder',
        };
      }
    }

    if (options.createAutoSnapshot !== false) {
      const intervalMs = (options.autoSnapshotMinutes ?? 5) * 60_000;
      const lastTime = this.lastSnapshotTime.get(doc.id) || 0;
      const hash = quickHash(doc.metadata.title + doc.metadata.abstract + doc.body + doc.bibtex);
      const prevHash = this.lastSnapshotHash.get(doc.id);
      if (now - lastTime >= intervalMs && hash !== prevHash) {
        await this.createSnapshot(doc, 'Auto-snapshot', 'auto');
        this.lastSnapshotTime.set(doc.id, now);
        this.lastSnapshotHash.set(doc.id, hash);
      }
    }

    await this.refreshQuotaAndCounts();
  }

  async deleteDocument(doc: PaperDocument): Promise<void> {
    recoveryMirror.deleteDocumentSync(doc.id);
    if (isIndexedDbAvailable()) {
      await idbStore.deleteDocument(doc.id);
    }
    if (isOpfsAvailable()) {
      await opfsStore.deleteDocument(doc);
    }
    await this.refreshQuotaAndCounts();
  }

  async createSnapshot(
    doc: PaperDocument,
    label: string,
    reason: DocumentSnapshot['reason'] = 'manual',
  ): Promise<DocumentSnapshot> {
    const stats = computeDocumentStats(doc.body, doc.metadata.abstract);
    const snapshot: DocumentSnapshot = {
      id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      documentId: doc.id,
      label,
      reason,
      timestamp: Date.now(),
      metadata: structuredClone(doc.metadata),
      body: doc.body,
      bibtex: doc.bibtex,
      wordCount: stats.words,
    };

    if (isIndexedDbAvailable()) {
      await idbStore.putSnapshot(snapshot);
      const all = await idbStore.listSnapshots(doc.id);
      const autos = all.filter((s) => s.reason === 'auto');
      if (autos.length > 40) {
        for (const old of autos.slice(40)) {
          await idbStore.deleteSnapshot(old.id);
        }
      }
    }

    this.lastSnapshotTime.set(doc.id, snapshot.timestamp);
    this.lastSnapshotHash.set(
      doc.id,
      quickHash(doc.metadata.title + doc.metadata.abstract + doc.body + doc.bibtex),
    );
    await this.refreshQuotaAndCounts();
    return snapshot;
  }

  async listSnapshots(documentId: string): Promise<DocumentSnapshot[]> {
    if (!isIndexedDbAvailable()) return [];
    return idbStore.listSnapshots(documentId);
  }

  async deleteSnapshot(id: string): Promise<void> {
    if (!isIndexedDbAvailable()) return;
    await idbStore.deleteSnapshot(id);
    await this.refreshQuotaAndCounts();
  }

  async saveAsset(asset: LocalAsset): Promise<void> {
    if (isIndexedDbAvailable()) {
      await idbStore.putAsset(asset);
    }
  }

  async deleteAsset(id: string): Promise<void> {
    if (isIndexedDbAvailable()) {
      await idbStore.deleteAsset(id);
    }
  }

  async savePreferences(prefs: AppPreferences): Promise<void> {
    const stamped: AppPreferences = { ...prefs, updatedAt: Date.now() };
    recoveryMirror.writePreferences(stamped);
    if (isIndexedDbAvailable()) {
      try {
        await idbStore.setPreferences(stamped);
      } catch {
        // Non-fatal
      }
    }
  }

  async connectDiskFolder(currentDocs: PaperDocument[]): Promise<{
    connected: boolean;
    importedDocs: PaperDocument[];
  }> {
    const state = await diskFolderSync.connectFolder();
    this.updateDiskHealth(state);
    if (!state.connected) {
      return { connected: false, importedDocs: [] };
    }

    const importedDocs = await diskFolderSync.importDocumentsFromDisk();
    for (const doc of currentDocs) {
      await diskFolderSync.writeDocumentToDisk(doc);
    }
    for (const imp of importedDocs) {
      await this.saveDocument(imp, { createAutoSnapshot: false });
    }
    this.emitHealth();
    return { connected: true, importedDocs };
  }

  async reconnectDiskFolder(): Promise<boolean> {
    const state = await diskFolderSync.reconnectSavedWebFolder();
    this.updateDiskHealth(state);
    this.emitHealth();
    return state.connected;
  }

  async disconnectDiskFolder(): Promise<void> {
    await diskFolderSync.disconnectFolder();
    this.updateDiskHealth(diskFolderSync.getState());
    this.emitHealth();
  }

  async exportFullVaultBackup(): Promise<{ bytes: Uint8Array; filename: string }> {
    const documents = isIndexedDbAvailable()
      ? await idbStore.listDocuments()
      : recoveryMirror.readAllDocuments();
    const snapshots = isIndexedDbAvailable() ? await idbStore.listSnapshots() : [];
    const assets = isIndexedDbAvailable() ? await idbStore.listAssets() : [];
    return exportVaultZip({ documents, snapshots, assets });
  }

  async importFullVaultBackup(bytes: Uint8Array | string): Promise<PaperDocument[]> {
    const archive = await parseVaultBackup(bytes);
    for (const doc of archive.documents) {
      await this.saveDocument(doc, { createAutoSnapshot: false });
    }
    if (isIndexedDbAvailable()) {
      for (const snap of archive.snapshots) await idbStore.putSnapshot(snap);
      for (const asset of archive.assets) await idbStore.putAsset(asset);
    }
    await this.refreshQuotaAndCounts();
    return archive.documents;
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

function quickHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export const storageManager = new LocalStorageManager();
