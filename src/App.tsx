import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { EditorView } from '@codemirror/view';
import {
  Command,
  Download,
  Eye,
  FileCode,
  FilePlus2,
  FolderOpen,
  HardDrive,
  Monitor,
  Moon,
  MoreHorizontal,
  SlidersHorizontal,
  Sun,
  Upload,
} from 'lucide-react';
import type {
  AppPreferences,
  ColorScheme,
  DocumentSnapshot,
  LocalAsset,
  PaperDocument,
  PaperMetadata,
  StorageHealth,
  ViewMode,
} from './types/document';
import {
  parseAcademicMarkdown,
  parseBibtex,
  parseFrontmatterDocument,
} from './core/parser';
import {
  createBlankDocument,
  DEFAULT_PREFERENCES,
  idbStore,
  isIndexedDbAvailable,
  sanitizeFilename,
  storageManager,
} from './core/storage';
import { saveBytesLocally } from './core/utils/download';
import { ReviseEditor, type ReviseEditorHandle } from './editor/ReviseEditor';
import { fitPrintEquations, PaperPreview } from './preview/PaperPreview';
import { DocumentModal } from './components/DocumentModal';
import { ExportModal } from './components/ExportModal';
import { StorageModal } from './components/StorageModal';
import { CommandPalette, useModalFocus, type PaletteCommand } from './components/CommandPalette';

type Modal = 'document' | 'export' | 'storage' | 'palette';
const MODAL_NAMES: Record<Modal, string> = {
  document: 'Document Details',
  export: 'Export Document',
  storage: 'Local Storage',
  palette: 'Command Palette',
};

interface PendingSave {
  doc: PaperDocument;
  timer?: number;
  attempt?: number;
  createAutoSnapshot?: boolean;
}

function normalizeMetadata(metadata: PaperMetadata): PaperMetadata {
  return {
    ...metadata,
    title: typeof metadata?.title === 'string' ? metadata.title : 'Untitled',
    date: typeof metadata?.date === 'string' ? metadata.date : '',
    abstract: typeof metadata?.abstract === 'string' ? metadata.abstract : '',
    authors: Array.isArray(metadata?.authors)
      ? metadata.authors.filter((author) => typeof author?.name === 'string').map((author) => ({
        ...author,
        affiliation: typeof author.affiliation === 'string' ? author.affiliation : '',
        email: typeof author.email === 'string' ? author.email : undefined,
      }))
      : [],
    keywords: Array.isArray(metadata?.keywords)
      ? metadata.keywords.filter((keyword) => typeof keyword === 'string')
      : [],
  };
}

function normalizeDocument(doc: PaperDocument): PaperDocument {
  return { ...doc, metadata: normalizeMetadata(doc.metadata) };
}

function isMacPlatform(): boolean {
  if (typeof window !== 'undefined' && window.reviseDesktop?.platform) {
    return window.reviseDesktop.platform === 'darwin';
  }
  if (typeof navigator !== 'undefined') {
    return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  }
  return false;
}

function formatShortcut(mac: boolean, key: string, shift = false): string {
  if (mac) return `⌘${shift ? '⇧' : ''}${key}`;
  return `Ctrl+${shift ? 'Shift+' : ''}${key}`;
}

type RecoveryAction = { label: string; run: () => void };

function RecoveryDialog({ name, onClose }: { name: string; onClose: () => void }) {
  const focus = useModalFocus(onClose);
  return (
    <div {...focus} className="modal-backdrop no-print" role="dialog" aria-modal="true" aria-label={name}>
      <div className="modal-panel">
        <div className="modal-content" role="alert">Could not open {name.toLowerCase()}.</div>
        <div className="modal-footer">
          <button className="btn-accent" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

class SurfaceBoundary extends React.Component<
  { children: React.ReactNode; name: string; recovery?: RecoveryAction; onClose?: () => void },
  { failed: boolean; retried: boolean }
> {
  state = { failed: false, retried: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { name, onClose, recovery } = this.props;
    if (onClose) return <RecoveryDialog name={name} onClose={onClose} />;
    return (
      <div className="app-recovery no-print" role="alert">
        <p>Could not render the {name}.</p>
        {!this.state.retried && (
          <button className="btn-accent" onClick={() => this.setState({ failed: false, retried: true })}>
            Try again
          </button>
        )}
        {recovery && (
          <button className="btn-subtle" onClick={recovery.run}>{recovery.label}</button>
        )}
      </div>
    );
  }
}

export const App: React.FC = () => (
  <SurfaceBoundary name="app" recovery={{ label: 'Reload Revise', run: () => window.location.reload() }}>
    <AppShell />
  </SurfaceBoundary>
);

const AppShell: React.FC = () => {
  const [bootStatus, setBootStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [bootAttempt, setBootAttempt] = useState(0);
  const [documents, setDocuments] = useState<PaperDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string>('');
  const [assets, setAssets] = useState<LocalAsset[]>([]);
  const [snapshots, setSnapshots] = useState<DocumentSnapshot[]>([]);
  const [prefs, setPrefs] = useState<AppPreferences>(DEFAULT_PREFERENCES);
  const [health, setHealth] = useState<StorageHealth>(() => storageManager.getHealth());

  const [viewMode, setViewMode] = useState<ViewMode>('write');
  const [rawMode, setRawMode] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [modal, setModal] = useState<Modal | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  const editorRef = useRef<ReviseEditorHandle | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const activeSelection = useRef({ id: '', revision: 0 });
  const committedDocument = useRef<PaperDocument | undefined>(undefined);
  const snapshotRequest = useRef(0);
  const prefsRef = useRef(DEFAULT_PREFERENCES);
  const pendingSaves = useRef(new Map<string, PendingSave>());
  const savingDocuments = useRef(new Map<string, { doc: PaperDocument; promise: Promise<void> }>());
  const saveTimersEnabled = useRef(false);
  const assetsRef = useRef<LocalAsset[]>([]);
  const assetWrites = useRef(Promise.resolve());
  const restoringVault = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const mdImportInputRef = useRef<HTMLInputElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const bootRequest = useRef<ReturnType<typeof storageManager.boot> | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current ?? undefined), []);

  const activateDocument = useCallback((id: string) => {
    if (activeSelection.current.id === id) return;
    activeSelection.current = { id, revision: 0 };
    setActiveDocId(id);
    setSnapshots([]);
  }, []);

  const replaceAssets = useCallback((next: LocalAsset[]) => {
    assetsRef.current = next;
    setAssets(next);
  }, []);

  useEffect(() => storageManager.subscribeHealth(setHealth), []);

  useEffect(() => {
    let current = true;
    bootRequest.current ??= storageManager.boot();
    void bootRequest.current.then((res) => {
      if (!current) return;
      setDocuments(res.documents.map(normalizeDocument));
      prefsRef.current = res.preferences;
      setPrefs(res.preferences);
      replaceAssets(res.assets);
      const preferredId =
        res.preferences.lastOpenDocumentId &&
        res.documents.some((d) => d.id === res.preferences.lastOpenDocumentId)
          ? res.preferences.lastOpenDocumentId
          : res.documents[0]?.id || '';
      activateDocument(preferredId);
      setBootStatus('ready');
      if (res.recoveredFromWal) {
        notify('Recovered latest edits from local crash journal');
      }
    }).catch(() => {
      if (current) setBootStatus('failed');
    });
    return () => { current = false; };
  }, [activateDocument, bootAttempt, notify, replaceAssets]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const resolvedDark =
    prefs.colorScheme === 'dark' || (prefs.colorScheme === 'system' && systemDark);

  useEffect(() => {
    document.documentElement.setAttribute('data-color-scheme', resolvedDark ? 'dark' : 'light');
  }, [resolvedDark]);

  const activeDoc = useMemo(
    () => documents.find((d) => d.id === activeDocId),
    [documents, activeDocId],
  );
  useLayoutEffect(() => {
    committedDocument.current = activeDoc;
  }, [activeDoc]);

  const refreshSnapshots = useCallback(async (id: string) => {
    const selection = activeSelection.current;
    if (!id || selection.id !== id) return;
    const request = ++snapshotRequest.current;
    const isCurrent = () =>
      activeSelection.current === selection && snapshotRequest.current === request;
    try {
      const next = await storageManager.listSnapshots(id);
      if (isCurrent()) setSnapshots(next);
    } catch {
      if (isCurrent()) notify('Could not load document snapshots.');
    }
  }, [notify]);

  useEffect(() => {
    void refreshSnapshots(activeDocId);
  }, [activeDocId, refreshSnapshots]);

  const updatePrefs = useCallback((patch: Partial<AppPreferences>) => {
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    void storageManager.savePreferences(next).catch(() => notify('Could not save preferences.'));
  }, [notify]);

  const queueDocumentSave = useCallback(function queueSave(
    doc: PaperDocument,
    createAutoSnapshot = true,
    attempt = 0,
  ) {
    const previous = savingDocuments.current.get(doc.id)?.promise;
    const save = () => {
      const latest = pendingSaves.current.get(doc.id)?.doc ??
        savingDocuments.current.get(doc.id)?.doc;
      const result = storageManager.saveDocument(doc, {
        createAutoSnapshot,
        autoSnapshotMinutes: prefsRef.current.autoSnapshotMinutes,
      });
      // saveDocument mirrors synchronously. Preserve any newer edit in the crash journal.
      if (latest && latest !== doc) storageManager.mirrorSync(latest);
      return result;
    };
    const promise = previous ? previous.then(save, save) : save();
    savingDocuments.current.set(doc.id, { doc, promise });
    void promise.then(
      () => {
        if (savingDocuments.current.get(doc.id)?.promise === promise) {
          savingDocuments.current.delete(doc.id);
          void refreshSnapshots(doc.id);
        }
      },
      () => {
        if (savingDocuments.current.get(doc.id)?.promise === promise) {
          savingDocuments.current.delete(doc.id);
          if (pendingSaves.current.has(doc.id) || !saveTimersEnabled.current) return;
          const pending: PendingSave = { doc, createAutoSnapshot, attempt };
          if (attempt < 2) {
            pending.timer = window.setTimeout(() => {
              if (pendingSaves.current.get(doc.id) !== pending) return;
              pendingSaves.current.delete(doc.id);
              void queueSave(doc, createAutoSnapshot, attempt + 1);
            }, 1000 * 2 ** attempt);
          }
          pendingSaves.current.set(doc.id, pending);
          if (pending.timer === undefined) notify(`Could not save ${doc.metadata.title}.`);
        }
      },
    );
    return promise;
  }, [notify, refreshSnapshots]);

  const flushDocumentSave = useCallback((id: string) => {
    const pending = pendingSaves.current.get(id);
    if (!pending) return savingDocuments.current.get(id)?.promise;
    window.clearTimeout(pending.timer);
    pendingSaves.current.delete(id);
    return queueDocumentSave(pending.doc, pending.createAutoSnapshot, pending.attempt);
  }, [queueDocumentSave]);

  const flushPendingSaves = useCallback(async () => {
    const ids = new Set([...pendingSaves.current.keys(), ...savingDocuments.current.keys()]);
    await Promise.all(Array.from(ids, flushDocumentSave));
  }, [flushDocumentSave]);

  useEffect(() => {
    saveTimersEnabled.current = true;
    const flush = () => { void flushPendingSaves().catch(() => {}); };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      saveTimersEnabled.current = false;
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, [flushPendingSaves]);

  const persistDocument = useCallback(
    (nextDoc: PaperDocument, immediate = false) => {
      if (activeSelection.current.id === nextDoc.id && committedDocument.current !== nextDoc) {
        activeSelection.current.revision++;
      }
      setDocuments((prev) => prev.map((d) => (d.id === nextDoc.id ? nextDoc : d)));
      storageManager.mirrorSync(nextDoc);

      window.clearTimeout(pendingSaves.current.get(nextDoc.id)?.timer);
      if (immediate) {
        pendingSaves.current.delete(nextDoc.id);
        return queueDocumentSave(nextDoc);
      } else {
        const timer = window.setTimeout(() => flushDocumentSave(nextDoc.id), 420);
        pendingSaves.current.set(nextDoc.id, { doc: nextDoc, timer });
      }
    },
    [flushDocumentSave, queueDocumentSave],
  );

  const closeMenu = useCallback((restoreFocus = false) => {
    if (restoreFocus || moreMenuRef.current?.contains(document.activeElement)) {
      moreButtonRef.current?.focus();
    }
    setMenuOpen(false);
  }, []);

  const closeModal = useCallback(() => setModal(null), []);
  const openModal = useCallback((next: Modal, trigger?: HTMLElement) => {
    trigger?.focus();
    closeMenu(menuOpen && !trigger);
    setModal(next);
  }, [closeMenu, menuOpen]);

  const switchDocument = useCallback((id: string) => {
    closeModal();
    closeMenu();
    if (activeSelection.current.id === id) return;
    void flushPendingSaves().catch(() => {});
    activateDocument(id);
    updatePrefs({ lastOpenDocumentId: id });
  }, [activateDocument, closeMenu, closeModal, flushPendingSaves, updatePrefs]);

  const handleChangeBody = useCallback(
    (nextBody: string) => {
      if (!activeDoc) return;
      const parsed = parseAcademicMarkdown(nextBody);
      const nextTitle = parsed.documentTitle || activeDoc.metadata.title;
      const nextMeta =
        nextTitle !== activeDoc.metadata.title
          ? { ...activeDoc.metadata, title: nextTitle }
          : activeDoc.metadata;
      persistDocument({
        ...activeDoc,
        slug: sanitizeFilename(nextTitle),
        metadata: nextMeta,
        body: nextBody,
        updatedAt: Date.now(),
      });
    },
    [activeDoc, persistDocument],
  );

  const handleChangeMetadata = useCallback(
    (patch: Partial<PaperMetadata>) => {
      if (!activeDoc) return;
      const nextMeta = { ...activeDoc.metadata, ...patch };
      persistDocument({
        ...activeDoc,
        slug: patch.title !== undefined ? sanitizeFilename(patch.title) : activeDoc.slug,
        metadata: nextMeta,
        updatedAt: Date.now(),
      });
    },
    [activeDoc, persistDocument],
  );

  const handleChangeBibtex = useCallback(
    (nextBib: string) => {
      if (!activeDoc) return;
      persistDocument({ ...activeDoc, bibtex: nextBib, updatedAt: Date.now() });
    },
    [activeDoc, persistDocument],
  );

  const handleNewDocument = useCallback(() => {
    const fresh = createBlankDocument();
    setDocuments((prev) => [fresh, ...prev]);
    switchDocument(fresh.id);
    void queueDocumentSave(fresh, false);
    setViewMode('write');
    notify('Created new document');
  }, [notify, queueDocumentSave, switchDocument]);

  const handleImportMarkdownText = useCallback(
    (filename: string, rawText: string) => {
      const { metadata, body } = parseFrontmatterDocument(rawText);
      const now = Date.now();
      const slug = sanitizeFilename(filename.replace(/\.md$/i, '') || metadata.title);
      const imported: PaperDocument = {
        id: `doc-imp-${now}`,
        slug,
        metadata,
        body,
        bibtex: '',
        createdAt: now,
        updatedAt: now,
      };
      setDocuments((prev) => [imported, ...prev]);
      switchDocument(imported.id);
      void queueDocumentSave(imported, false);
      setViewMode('write');
      notify(`Opened ${filename}`);
    },
    [notify, queueDocumentSave, switchDocument],
  );

  const handleOpenMarkdown = useCallback(async () => {
    closeModal();
    closeMenu();
    try {
      if (window.reviseDesktop?.isElectron) {
        const res = await window.reviseDesktop.openFileDialog({
          filters: [{ name: 'Markdown Files', extensions: ['md', 'markdown', 'txt'] }],
        });
        if (res) handleImportMarkdownText(res.name, res.content);
      } else {
        mdImportInputRef.current?.click();
      }
    } catch {
      notify('Could not open the Markdown file.');
    }
  }, [closeMenu, closeModal, handleImportMarkdownText, notify]);

  const handleUploadAssetFile = useCallback(
    async (file: File): Promise<string | null> => {
      const selection = activeSelection.current;
      if (!selection.id || restoringVault.current) return null;
      const cleanName = sanitizeFilename(file.name.replace(/\.[^.]+$/, ''));
      const ext = file.name.split('.').pop()?.toLowerCase() || 'png';
      const filename = `figures/${cleanName}.${ext}`;
      const write = assetWrites.current.then(async () => {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const matches = (existing: LocalAsset) =>
          existing.documentId === selection.id && existing.filename === filename;
        const existing = assetsRef.current.filter(matches);
        const asset: LocalAsset = {
          id: existing[0]?.id ?? `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          documentId: selection.id,
          filename,
          mimeType: file.type || 'image/png',
          dataUrl,
          sizeBytes: file.size,
          createdAt: Date.now(),
        };
        await storageManager.saveAsset(asset);
        const removedIds = new Set([asset.id]);
        let cleanupFailed = false;
        for (const duplicate of existing.slice(1)) {
          try {
            await storageManager.deleteAsset(duplicate.id);
            removedIds.add(duplicate.id);
          } catch {
            cleanupFailed = true;
          }
        }
        replaceAssets([...assetsRef.current.filter((entry) => !removedIds.has(entry.id)), asset]);
        return cleanupFailed;
      });
      assetWrites.current = write.then(() => {}, () => {});
      try {
        const cleanupFailed = await write;
        notify(cleanupFailed
          ? `Saved figure ${filename}, but could not remove an older duplicate.`
          : `Saved figure ${filename}`);
        return activeSelection.current === selection ? filename : null;
      } catch {
        notify(`Could not save figure ${filename}.`);
        return null;
      }
    },
    [notify, replaceAssets],
  );

  const handleDeleteAsset = useCallback(
    async (id: string) => {
      const remove = assetWrites.current.then(async () => {
        await storageManager.deleteAsset(id);
        replaceAssets(assetsRef.current.filter((asset) => asset.id !== id));
      });
      assetWrites.current = remove.catch(() => {});
      try {
        await remove;
        notify('Removed figure');
      } catch {
        notify('Could not remove the figure.');
      }
    },
    [notify, replaceAssets],
  );

  const handleCreateSnapshot = useCallback(
    async (label: string) => {
      if (!activeDoc) return;
      try {
        await storageManager.createSnapshot(activeDoc, label, 'manual');
        await refreshSnapshots(activeDoc.id);
        notify(`Saved checkpoint "${label}"`);
      } catch {
        notify('Could not save the checkpoint.');
      }
    },
    [activeDoc, notify, refreshSnapshots],
  );

  const handleRestoreSnapshot = useCallback(
    async (snap: DocumentSnapshot) => {
      const selection = activeSelection.current;
      const revision = selection.revision;
      if (selection.id !== activeDoc?.id || snap.documentId !== selection.id) return;
      try {
        await storageManager.createSnapshot(activeDoc, 'Auto-backup before restore', 'pre-restore');
        if (activeSelection.current !== selection || restoringVault.current) return;
        if (selection.revision !== revision || activeDoc !== committedDocument.current) {
          notify('Checkpoint restore canceled because the document changed. Try restoring it again.');
          void refreshSnapshots(activeDoc.id);
          return;
        }
        await persistDocument({
          ...activeDoc,
          metadata: normalizeMetadata(snap.metadata),
          body: snap.body,
          bibtex: snap.bibtex,
          updatedAt: Date.now(),
        }, true);
        if (activeSelection.current === selection) notify(`Restored "${snap.label}"`);
      } catch {
        if (activeSelection.current === selection) notify('Could not restore the checkpoint.');
      }
    },
    [activeDoc, persistDocument, notify, refreshSnapshots],
  );

  const handleDeleteSnapshot = useCallback(
    async (id: string) => {
      if (!activeDoc) return;
      try {
        await storageManager.deleteSnapshot(id);
        await refreshSnapshots(activeDoc.id);
      } catch {
        notify('Could not delete the checkpoint.');
      }
    },
    [activeDoc, notify, refreshSnapshots],
  );

  const handleConnectFolder = useCallback(async () => {
    try {
      const res = await storageManager.connectDiskFolder(documents);
      if (res.connected) {
        if (res.importedDocs.length > 0) {
          setDocuments((prev) => {
            const byId = new Map(prev.map((d) => [d.id, d]));
            for (const imp of res.importedDocs) {
              const existing = byId.get(imp.id);
              if (!existing || imp.updatedAt > existing.updatedAt) byId.set(imp.id, normalizeDocument(imp));
            }
            return Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
          });
        }
        notify('Connected local folder');
      }
    } catch (error) {
      if ((error instanceof Error || error instanceof DOMException) && error.name === 'AbortError') {
        notify('Folder selection cancelled');
      } else {
        notify('Could not connect the local folder.');
      }
    }
  }, [documents, notify]);

  const handleExportVault = useCallback(async () => {
    try {
      await Promise.all([flushPendingSaves(), assetWrites.current]);
      const { bytes, filename } = await storageManager.exportFullVaultBackup();
      const saved = await saveBytesLocally(filename, bytes);
      if (saved) notify(`Exported ${filename}`);
    } catch {
      notify('Could not export the vault backup.');
    }
  }, [flushPendingSaves, notify]);

  const handleImportVault = useCallback(
    async (file: File) => {
      if (restoringVault.current) return;
      restoringVault.current = true;
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        await Promise.all([flushPendingSaves(), assetWrites.current]);
        // Invalidate checkpoint reads or restores started before the vault changed.
        activeSelection.current = { id: activeSelection.current.id, revision: 0 };
        const importedDocs = await storageManager.importFullVaultBackup(bytes);
        const restoredIds = new Set(importedDocs.map((doc) => doc.id));
        setDocuments((prev) => {
          const map = new Map(prev.map((d) => [d.id, d]));
          for (const d of importedDocs) map.set(d.id, normalizeDocument(d));
          return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
        });
        const discardReplacedAssets = () =>
          replaceAssets(assetsRef.current.filter((asset) => !restoredIds.has(asset.documentId)));
        if (!isIndexedDbAvailable()) {
          discardReplacedAssets();
          notify(`Restored ${importedDocs.length} document(s). Figures require IndexedDB.`);
          return;
        }
        try {
          replaceAssets(await idbStore.listAssets());
        } catch {
          discardReplacedAssets();
          notify('Backup restored, but could not reload its figures.');
          return;
        }
        notify(`Restored ${importedDocs.length} document(s)`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to import backup');
      } finally {
        restoringVault.current = false;
        await refreshSnapshots(activeSelection.current.id);
      }
    },
    [flushPendingSaves, notify, refreshSnapshots, replaceAssets],
  );

  const handlePrintPdf = useCallback(
    async (overrideColumns?: 1 | 2) => {
      if (!activeDoc) return;
      const selection = activeSelection.current;
      try {
        flushSync(() => {
          closeModal();
          setViewMode('preview');
          if (overrideColumns !== undefined && overrideColumns !== prefsRef.current.previewColumns) {
            updatePrefs({ previewColumns: overrideColumns });
          }
        });
        if (document.visibilityState !== 'hidden') {
          await new Promise<void>((resolve) => {
            let frame: number;
            const finish = () => {
              window.clearTimeout(timeout);
              window.cancelAnimationFrame(frame);
              resolve();
            };
            const timeout = window.setTimeout(finish, 500);
            frame = window.requestAnimationFrame(() => {
              frame = window.requestAnimationFrame(finish);
            });
          });
        }
        await document.fonts?.ready;
        const sheet = shellRef.current?.querySelector<HTMLElement>('.academic-paper-sheet');
        if (activeSelection.current !== selection || !sheet) {
          notify('Could not print because the preview is no longer available.');
          return;
        }
        fitPrintEquations(sheet);
        if (window.reviseDesktop?.isElectron) {
          const res = await window.reviseDesktop.printToPdf(`${activeDoc.slug || 'document'}.pdf`);
          if (res.saved) notify('Saved PDF');
        } else {
          window.print();
        }
      } catch {
        notify('Could not print or save the PDF.');
      }
    },
    [activeDoc, closeModal, notify, updatePrefs],
  );

  const insertSnippet = useCallback((snippet: string, cursorOffset?: number) => {
    if (editorRef.current) {
      flushSync(closeModal);
      editorRef.current?.insertSnippet(snippet, cursorOffset);
    } else if (activeDoc) {
      const { body } = activeDoc;
      const separator = !body || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
      const insertion = snippet.replace(/^\n/, '');
      const base = body + separator;
      flushSync(() => {
        handleChangeBody(base + insertion);
        closeModal();
        setViewMode('write');
      });
      const editor = shellRef.current?.querySelector<HTMLElement>('.cm-editor');
      if (editor) {
        const offset = cursorOffset === undefined ? insertion.length :
          Math.max(0, cursorOffset - (snippet.length - insertion.length));
        const view = EditorView.findFromDOM(editor);
        view?.dispatch({
          selection: { anchor: base.length + offset },
          scrollIntoView: true,
        });
        view?.focus();
      }
    }
  }, [activeDoc, closeModal, handleChangeBody]);

  const cycleColorScheme = useCallback(() => {
    const order: ColorScheme[] = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(prefs.colorScheme) + 1) % order.length];
    updatePrefs({ colorScheme: next });
    notify(`Appearance: ${next[0].toUpperCase()}${next.slice(1)}`);
  }, [prefs.colorScheme, updatePrefs, notify]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeDoc || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        if (modal) return;
        if (menuOpen) closeMenu(true);
        else if (viewMode === 'preview') setViewMode('write');
        return;
      }

      const mac = isMacPlatform();
      const hasPrimaryMod = mac
        ? e.metaKey && !e.ctrlKey && !e.altKey
        : (e.ctrlKey || e.metaKey) && !e.altKey;
      if (!hasPrimaryMod) return;

      const key = e.key.toLowerCase();
      const isPlainShortcut =
        !e.shiftKey &&
        (key === 'k' || key === 'e' || key === 's' || key === 'p' || key === 'o' || key === ',' || key === '\\');
      const isShiftShortcut =
        e.shiftKey &&
        (key === 'p' || (key === 'i' && (mac || Boolean(window.reviseDesktop?.isElectron))));
      if (!isPlainShortcut && !isShiftShortcut) return;

      e.preventDefault();
      if (modal || restoringVault.current) return;

      if (e.shiftKey) {
        if (key === 'p') {
          setViewMode((m) => (m === 'write' ? 'preview' : 'write'));
          closeMenu();
        } else if (key === 'i') {
          openModal('document');
        }
        return;
      }

      if (key === 'k') {
        openModal('palette');
      } else if (key === 'e') {
        openModal('export');
      } else if (key === 'p') {
        void handlePrintPdf();
      } else if (key === 'o') {
        void handleOpenMarkdown();
      } else if (key === ',') {
        openModal('storage');
      } else if (key === '\\') {
        setRawMode((v) => !v);
        closeMenu();
      } else {
        void persistDocument(activeDoc, true)?.then(() => notify('Saved locally'), () => {});
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeDoc,
    closeMenu,
    handleOpenMarkdown,
    handlePrintPdf,
    menuOpen,
    modal,
    notify,
    openModal,
    persistDocument,
    viewMode,
  ]);

  useEffect(() => {
    if (!window.reviseDesktop?.onMenuAction) return;
    const runEditAction = (command: 'undo' | 'redo' | 'selectAll') => {
      const active = document.activeElement;
      const inNativeInput =
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
      if (!modal && viewMode === 'write' && editorRef.current && !inNativeInput) {
        if (command === 'undo') editorRef.current.undo();
        else if (command === 'redo') editorRef.current.redo();
        else editorRef.current.selectAll();
        return;
      }
      if (command === 'selectAll' && inNativeInput) {
        active.select();
        return;
      }
      if (window.reviseDesktop?.nativeEdit) {
        void window.reviseDesktop.nativeEdit(command);
      } else {
        document.execCommand?.(command);
      }
    };

    return window.reviseDesktop.onMenuAction((action) => {
      if (restoringVault.current || !activeDoc) return;
      if (action === 'edit-undo') {
        runEditAction('undo');
        return;
      }
      if (action === 'edit-redo') {
        runEditAction('redo');
        return;
      }
      if (action === 'edit-select-all') {
        runEditAction('selectAll');
        return;
      }
      if (modal && action !== 'new-document' && action !== 'import-markdown') return;
      switch (action) {
        case 'new-document':
          handleNewDocument();
          break;
        case 'import-markdown':
          void handleOpenMarkdown();
          break;
        case 'save-document':
          void persistDocument(activeDoc, true)?.then(() => notify('Saved locally'), () => {});
          break;
        case 'open-export':
          openModal('export');
          break;
        case 'open-details':
          openModal('document');
          break;
        case 'open-storage':
          openModal('storage');
          break;
        case 'print-pdf':
          void handlePrintPdf();
          break;
        case 'open-palette':
          openModal('palette');
          break;
        case 'mode-write':
          setViewMode('write');
          break;
        case 'mode-preview':
          setViewMode('preview');
          break;
        case 'toggle-preview':
          setViewMode((m) => (m === 'write' ? 'preview' : 'write'));
          closeMenu();
          break;
        case 'toggle-raw':
          setRawMode((v) => !v);
          closeMenu();
          break;
        case 'edit-find':
          if (viewMode === 'write') editorRef.current?.openSearch();
          break;
        case 'format-bold':
          if (viewMode === 'write') editorRef.current?.wrapSelection('**', '**', 'bold');
          break;
        case 'format-italic':
          if (viewMode === 'write') editorRef.current?.wrapSelection('*', '*', 'emphasis');
          break;
        case 'format-strikethrough':
          if (viewMode === 'write') editorRef.current?.wrapSelection('~~', '~~', 'strikethrough');
          break;
        case 'format-code':
          if (viewMode === 'write') editorRef.current?.wrapSelection('`', '`', 'code');
          break;
        case 'format-inline-math':
          if (viewMode === 'write') editorRef.current?.wrapSelection('$', '$', 'x');
          break;
        case 'format-display-math':
          if (viewMode === 'write') editorRef.current?.insertSnippet('\n$$\n\n$$\n', 4);
          break;
        default:
          break;
      }
    });
  }, [
    activeDoc,
    closeMenu,
    handleNewDocument,
    handleOpenMarkdown,
    handlePrintPdf,
    modal,
    notify,
    openModal,
    persistDocument,
    viewMode,
  ]);

  const bibEntries = useMemo(
    () => (activeDoc ? parseBibtex(activeDoc.bibtex) : []),
    [activeDoc?.bibtex],
  );

  const otherDocuments = useMemo(
    () => documents.filter((doc) => doc.id !== activeDocId),
    [documents, activeDocId],
  );

  const isMac = isMacPlatform();

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const isDesktop = typeof window !== 'undefined' && Boolean(window.reviseDesktop?.isElectron);
    const cmds: PaletteCommand[] = [
      {
        id: 'preview',
        category: 'View',
        label: viewMode === 'write' ? 'Open Typeset LaTeX Preview' : 'Return to Editor',
        shortcut: formatShortcut(isMac, 'P', true),
        run: () => setViewMode((m) => (m === 'write' ? 'preview' : 'write')),
      },
      {
        id: 'export',
        category: 'Export',
        label: 'Export LaTeX (.tex / .zip), Markdown, or PDF',
        shortcut: formatShortcut(isMac, 'E'),
        run: () => openModal('export'),
      },
      {
        id: 'details',
        category: 'Document',
        label: 'Document Details, Authors, Abstract, BibTeX & Snapshots',
        shortcut: isMac || isDesktop ? formatShortcut(isMac, 'I', true) : undefined,
        run: () => openModal('document'),
      },
      {
        id: 'storage',
        category: 'Storage',
        label: 'Local Storage Layers, Disk Folder Sync & Vault Backup',
        shortcut: formatShortcut(isMac, ','),
        run: () => openModal('storage'),
      },
      {
        id: 'new',
        category: 'File',
        label: 'New Blank Document',
        shortcut: isDesktop ? formatShortcut(isMac, 'N') : undefined,
        run: handleNewDocument,
      },
      {
        id: 'open',
        category: 'File',
        label: 'Open Local .md File…',
        shortcut: formatShortcut(isMac, 'O'),
        run: () => void handleOpenMarkdown(),
      },
      ...otherDocuments.map((doc) => ({
        id: `switch-${doc.id}`,
        category: 'Document',
        label: `Switch to: ${doc.metadata.title || 'Untitled'}`,
        run: () => switchDocument(doc.id),
      })),
      {
        id: 'snapshot',
        category: 'History',
        label: 'Save Local Checkpoint Snapshot',
        run: () => void handleCreateSnapshot('Manual checkpoint'),
      },
      {
        id: 'raw',
        category: 'Editor',
        label: rawMode ? 'Enable Live LaTeX Rendering' : 'Show Raw Markdown Source',
        shortcut: formatShortcut(isMac, '\\'),
        run: () => setRawMode((v) => !v),
      },
      {
        id: 'appearance',
        category: 'Appearance',
        label: `Cycle Dark / Light / System (current: ${prefs.colorScheme})`,
        run: cycleColorScheme,
      },
      {
        id: 'font-up',
        category: 'Typography',
        label: 'Increase Font Size',
        run: () => updatePrefs({ fontSizePx: Math.min(24, prefs.fontSizePx + 1) }),
      },
      {
        id: 'font-down',
        category: 'Typography',
        label: 'Decrease Font Size',
        run: () => updatePrefs({ fontSizePx: Math.max(14, prefs.fontSizePx - 1) }),
      },
      {
        id: 'ins-eq',
        category: 'Insert',
        label: 'Insert Numbered Display Equation',
        shortcut: formatShortcut(isMac, 'M', true),
        run: () =>
          insertSnippet('\n$$\n\\label{eq:new}\n$$\n', 4),
      },
      {
        id: 'ins-thm',
        category: 'Insert',
        label: 'Insert Theorem Block',
        run: () =>
          insertSnippet('\n::: theorem {#thm:main "Title"}\n\n:::\n', 33),
      },
      {
        id: 'ins-proof',
        category: 'Insert',
        label: 'Insert Proof Block',
        run: () => insertSnippet('\n::: proof\n\n:::\n', 11),
      },
      {
        id: 'ins-table',
        category: 'Insert',
        label: 'Insert Booktabs Table',
        run: () =>
          insertSnippet(
            '\n| Method | Score |\n| :--- | ---: |\n| Baseline | 82.1 |\n| **Ours** | **86.4** |\nTable: Results. {#tab:results}\n',
          ),
      },
    ];
    return cmds;
  }, [
    isMac,
    viewMode,
    rawMode,
    prefs.colorScheme,
    prefs.fontSizePx,
    cycleColorScheme,
    handleCreateSnapshot,
    handleNewDocument,
    handleOpenMarkdown,
    insertSnippet,
    openModal,
    otherDocuments,
    switchDocument,
    updatePrefs,
  ]);

  if (bootStatus === 'loading') {
    return <div className="app-recovery" role="status">Opening local documents…</div>;
  }

  if (bootStatus === 'failed' || !activeDoc) {
    return (
      <div className="app-recovery" role="alert">
        <p>Could not open your local documents.</p>
        <button className="btn-accent" onClick={() => {
          bootRequest.current = null;
          setBootStatus('loading');
          setBootAttempt((attempt) => attempt + 1);
        }}>
          Retry
        </button>
      </div>
    );
  }

  const isElectronMac =
    typeof window !== 'undefined' &&
    Boolean(window.reviseDesktop?.isElectron && window.reviseDesktop?.platform === 'darwin');

  return (
    <div
      ref={shellRef}
      className={`app-shell${isElectronMac ? ' is-electron-mac' : ''}`}
      onClick={() => menuOpen && closeMenu()}
    >
      {/* Subtle macOS window drag region across the very top */}
      {isElectronMac && <div className="mac-drag-strip no-print" />}

      <input
        ref={mdImportInputRef}
        type="file"
        accept=".md,.markdown,.txt"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void f.text().then((txt) => handleImportMarkdownText(f.name, txt)).catch(() => {
              notify('Could not open the Markdown file.');
            });
          }
          e.target.value = '';
        }}
      />

      {viewMode === 'write' ? (
        <>
          {/* Whisper-quiet floating top-right ghost controls — unobtrusive while writing */}
          <nav className="zen-ghost-nav no-print" aria-label="Document Actions">
            <button
              type="button"
              className="ghost-btn"
              onClick={() => setViewMode('preview')}
              title={`Typeset Preview (${formatShortcut(isMac, 'P', true)})`}
            >
              <Eye size={14} />
              <span>Preview</span>
            </button>

            <button
              type="button"
              className="ghost-btn"
              onClick={(event) => openModal('export', event.currentTarget)}
              title={`Export LaTeX / Markdown / PDF (${formatShortcut(isMac, 'E')})`}
            >
              <Download size={14} />
              <span>Export</span>
            </button>

            <button
              type="button"
              className="ghost-icon-btn"
              onClick={cycleColorScheme}
              title={`Appearance: ${prefs.colorScheme}`}
              aria-label="Toggle Light or Dark Mode"
            >
              {prefs.colorScheme === 'system' ? (
                <Monitor size={14} />
              ) : prefs.colorScheme === 'dark' ? (
                <Moon size={14} />
              ) : (
                <Sun size={14} />
              )}
            </button>

            <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
              <button
                ref={moreButtonRef}
                type="button"
                className="ghost-icon-btn"
                onClick={(event) => {
                  event.currentTarget.focus();
                  setMenuOpen((v) => !v);
                }}
                aria-label="More Options"
                aria-expanded={menuOpen}
                title="More Options"
              >
                <MoreHorizontal size={15} />
              </button>

              {menuOpen && (
                <div ref={moreMenuRef} className="zen-popover-menu" role="menu">
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => openModal('document')}
                  >
                    <SlidersHorizontal size={13} />
                    <span>Document Details &amp; BibTeX…</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => openModal('storage')}
                  >
                    <HardDrive size={13} />
                    <span>
                      {health.diskFolder.connected
                        ? `Local Storage (${health.diskFolder.folderName})`
                        : 'Local Storage & Backups…'}
                    </span>
                  </button>
                  <div className="zen-menu-sep" />
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      closeMenu(true);
                      void handleOpenMarkdown();
                    }}
                  >
                    <Upload size={13} />
                    <span>Open .md File…</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      closeMenu(true);
                      void handleConnectFolder();
                    }}
                  >
                    <FolderOpen size={13} />
                    <span>Sync Local Folder…</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      closeMenu(true);
                      handleNewDocument();
                    }}
                  >
                    <FilePlus2 size={13} />
                    <span>New Document</span>
                  </button>
                  {otherDocuments.length > 0 && (
                    <>
                      <div className="zen-menu-sep" />
                      <div className="zen-menu-label">Switch Document</div>
                      {otherDocuments.map((doc) => (
                        <button
                          key={doc.id}
                          type="button"
                          className="zen-menu-item"
                          onClick={() => {
                            closeMenu(true);
                            switchDocument(doc.id);
                          }}
                        >
                          {doc.metadata.title || 'Untitled'}
                        </button>
                      ))}
                    </>
                  )}
                  <div className="zen-menu-sep" />
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      setRawMode((v) => !v);
                      closeMenu(true);
                    }}
                  >
                    <FileCode size={13} />
                    <span>{rawMode ? 'Live LaTeX Mode' : 'Raw Markdown Mode'}</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => openModal('palette')}
                  >
                    <Command size={13} />
                    <span>Command Palette</span>
                    <span className="zen-menu-kbd">{formatShortcut(isMac, 'K')}</span>
                  </button>
                </div>
              )}
            </div>
          </nav>

          <SurfaceBoundary
            key={activeDoc.id}
            name="editor"
            recovery={{ label: 'Open Preview', run: () => setViewMode('preview') }}
          >
            <ReviseEditor
              ref={editorRef}
              documentId={activeDoc.id}
              body={activeDoc.body}
              bibliographyStyle={activeDoc.metadata.bibliographyStyle || 'authoryear'}
              bibEntries={bibEntries}
              assets={assets}
              fontSizePx={prefs.fontSizePx}
              rawMode={rawMode}
              onChangeBody={handleChangeBody}
              onDropImageFile={handleUploadAssetFile}
            />
          </SurfaceBoundary>
        </>
      ) : (
        <SurfaceBoundary
          key={activeDoc.id}
          name="preview"
          recovery={{ label: 'Back to Write', run: () => setViewMode('write') }}
        >
          <PaperPreview
            document={activeDoc}
            bibEntries={bibEntries}
            assets={assets}
            columns={prefs.previewColumns}
            onChangeColumns={(cols) => updatePrefs({ previewColumns: cols })}
            resolvedDark={resolvedDark}
            alwaysLightPaper={prefs.previewAlwaysLightPaper}
            onToggleAlwaysLightPaper={() =>
              updatePrefs({ previewAlwaysLightPaper: !prefs.previewAlwaysLightPaper })
            }
            onBackToWrite={() => setViewMode('write')}
            onOpenExport={(trigger) => openModal('export', trigger)}
            onPrintPdf={() => void handlePrintPdf()}
          />
        </SurfaceBoundary>
      )}

      {modal && (
        <SurfaceBoundary key={modal} name={MODAL_NAMES[modal]} onClose={closeModal}>
          {modal === 'document' && (
            <DocumentModal
              document={activeDoc}
              bibEntries={bibEntries}
              assets={assets}
              snapshots={snapshots}
              onChangeMetadata={handleChangeMetadata}
              onChangeBibtex={handleChangeBibtex}
              onInsertCitation={(key) => {
                insertSnippet(`[@${key}]`);
                notify(`Inserted [@${key}]`);
              }}
              onUploadAsset={(f) => void handleUploadAssetFile(f)}
              onInsertFigure={(filename) => {
                const slug = filename
                  .replace(/^figures\//, '')
                  .replace(/\.[^.]+$/, '')
                  .replace(/[^a-z0-9-]/gi, '-');
                insertSnippet(
                  `\n![Figure caption](${filename}){#fig:${slug} width=85%}\n`,
                );
              }}
              onDeleteAsset={(id) => void handleDeleteAsset(id)}
              onCreateSnapshot={(label) => void handleCreateSnapshot(label)}
              onRestoreSnapshot={(snap) => void handleRestoreSnapshot(snap)}
              onDeleteSnapshot={(id) => void handleDeleteSnapshot(id)}
              onClose={closeModal}
            />
          )}

          {modal === 'export' && (
            <ExportModal
              document={activeDoc}
              assets={assets}
              initialColumns={prefs.previewColumns}
              onClose={closeModal}
              onPrintPdf={(cols) => void handlePrintPdf(cols)}
              onNotify={notify}
            />
          )}

          {modal === 'storage' && (
            <StorageModal
              health={health}
              onConnectFolder={() => void handleConnectFolder()}
              onReconnectFolder={() =>
                void storageManager.reconnectDiskFolder().then(
                  (ok) => notify(ok ? 'Reconnected local folder' : 'Could not reconnect the local folder.'),
                  () => notify('Could not reconnect the local folder.'),
                )
              }
              onDisconnectFolder={() =>
                void storageManager.disconnectDiskFolder().then(
                  () => notify('Disconnected folder'),
                  () => notify('Could not disconnect the local folder.'),
                )
              }
              onExportVault={() => void handleExportVault()}
              onImportVault={handleImportVault}
              onClose={closeModal}
            />
          )}

          {modal === 'palette' && (
            <CommandPalette commands={paletteCommands} onClose={closeModal} />
          )}
        </SurfaceBoundary>
      )}

      {toast && (
        <div className="toast-banner no-print" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
};
