import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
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
  DEFAULT_PREFERENCES,
  idbStore,
  isIndexedDbAvailable,
  sanitizeFilename,
  storageManager,
} from './core/storage';
import { saveBytesLocally } from './core/utils/download';
import { ReviseEditor, type ReviseEditorHandle } from './editor/ReviseEditor';
import { PaperPreview } from './preview/PaperPreview';
import { DocumentModal } from './components/DocumentModal';
import { ExportModal } from './components/ExportModal';
import { StorageModal } from './components/StorageModal';
import { CommandPalette, type PaletteCommand } from './components/CommandPalette';

type Modal = 'document' | 'export' | 'storage' | 'palette';

class SurfaceBoundary extends React.Component<
  { children: React.ReactNode; name: string; onBack?: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app-recovery no-print" role="alert">
        <p>Could not render the {this.props.name}.</p>
        <button className="btn-accent" onClick={() => this.setState({ failed: false })}>
          Try again
        </button>
        {this.props.onBack && (
          <button className="btn-subtle" onClick={this.props.onBack}>Back to Write</button>
        )}
      </div>
    );
  }
}

export const App: React.FC = () => {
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
  const activeSelection = useRef({ id: '' });
  const snapshotRequest = useRef(0);
  const prefsRef = useRef(DEFAULT_PREFERENCES);
  const pendingSaves = useRef(new Map<string, { timer?: number; doc: PaperDocument }>());
  const savingDocuments = useRef(new Map<string, { doc: PaperDocument; promise: Promise<void> }>());
  const assetsRef = useRef<LocalAsset[]>([]);
  const assetWrites = useRef(Promise.resolve());
  const restoringVault = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const mdImportInputRef = useRef<HTMLInputElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const bootRequest = useRef<ReturnType<typeof storageManager.boot> | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current ?? undefined), []);

  const activateDocument = useCallback((id: string) => {
    if (activeSelection.current.id === id) return;
    activeSelection.current = { id };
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
      setDocuments(res.documents);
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

  const queueDocumentSave = useCallback((doc: PaperDocument, createAutoSnapshot = true) => {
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
          if (!pendingSaves.current.has(doc.id)) pendingSaves.current.set(doc.id, { doc });
          notify(`Could not save ${doc.metadata.title}.`);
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
    return queueDocumentSave(pending.doc);
  }, [queueDocumentSave]);

  const flushPendingSaves = useCallback(async () => {
    const ids = new Set([...pendingSaves.current.keys(), ...savingDocuments.current.keys()]);
    await Promise.all(Array.from(ids, flushDocumentSave));
  }, [flushDocumentSave]);

  useEffect(() => {
    const flush = () => { void flushPendingSaves().catch(() => {}); };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flush();
    };
  }, [flushPendingSaves]);

  const persistDocument = useCallback(
    (nextDoc: PaperDocument, immediate = false) => {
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

  const closeModal = useCallback(() => setModal(null), []);
  const openModal = useCallback((next: Modal) => {
    if (menuOpen) moreButtonRef.current?.focus();
    setMenuOpen(false);
    setModal(next);
  }, [menuOpen]);

  const switchDocument = useCallback((id: string) => {
    closeModal();
    setMenuOpen(false);
    if (activeSelection.current.id === id) return;
    void flushPendingSaves().catch(() => {});
    activateDocument(id);
    updatePrefs({ lastOpenDocumentId: id });
  }, [activateDocument, closeModal, flushPendingSaves, updatePrefs]);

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
    const now = Date.now();
    const fresh: PaperDocument = {
      id: `doc-${now}-${Math.random().toString(36).slice(2, 6)}`,
      slug: `untitled-${now % 10000}`,
      metadata: {
        title: 'Untitled',
        authors: [{ name: 'Author Name', affiliation: '' }],
        date: new Date().toISOString().slice(0, 10),
        abstract: '',
        keywords: [],
        bibliographyStyle: 'authoryear',
      },
      body: `# Untitled\n\nStart writing here with inline math like $E = mc^2$, display equations, and sections.\n`,
      bibtex: '',
      createdAt: now,
      updatedAt: now,
    };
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
    setMenuOpen(false);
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
  }, [closeModal, handleImportMarkdownText, notify]);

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
        const asset: LocalAsset = {
          id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          documentId: selection.id,
          filename,
          mimeType: file.type || 'image/png',
          dataUrl,
          sizeBytes: file.size,
          createdAt: Date.now(),
        };
        const matches = (existing: LocalAsset) =>
          existing.documentId === selection.id && existing.filename === filename;
        await storageManager.saveAsset(asset);
        try {
          for (const oldAsset of assetsRef.current.filter(matches)) {
            await storageManager.deleteAsset(oldAsset.id);
          }
        } catch (error) {
          await storageManager.deleteAsset(asset.id);
          throw error;
        }
        replaceAssets([...assetsRef.current.filter((existing) => !matches(existing)), asset]);
      });
      assetWrites.current = write.catch(() => {});
      try {
        await write;
        notify(`Saved figure ${filename}`);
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
      if (selection.id !== activeDoc?.id || snap.documentId !== selection.id) return;
      try {
        await storageManager.createSnapshot(activeDoc, 'Auto-backup before restore', 'pre-restore');
        if (activeSelection.current !== selection) return;
        await persistDocument({
          ...activeDoc,
          metadata: structuredClone(snap.metadata),
          body: snap.body,
          bibtex: snap.bibtex,
          updatedAt: Date.now(),
        }, true);
        if (activeSelection.current === selection) notify(`Restored "${snap.label}"`);
      } catch {
        if (activeSelection.current === selection) notify('Could not restore the checkpoint.');
      }
    },
    [activeDoc, persistDocument, notify],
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
              if (!existing || imp.updatedAt > existing.updatedAt) byId.set(imp.id, imp);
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
        activeSelection.current = { id: activeSelection.current.id };
        const importedDocs = await storageManager.importFullVaultBackup(bytes);
        setDocuments((prev) => {
          const map = new Map(prev.map((d) => [d.id, d]));
          for (const d of importedDocs) map.set(d.id, d);
          return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
        });
        if (isIndexedDbAvailable()) {
          try {
            replaceAssets(await idbStore.listAssets());
          } catch {
            notify('Backup restored, but could not reload its figures.');
            return;
          }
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
        await new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())),
        );
        await document.fonts?.ready;
        if (activeSelection.current !== selection || !document.querySelector('.academic-paper-sheet')) {
          notify('Could not print because the preview is no longer available.');
          return;
        }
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
      handleChangeBody(body + separator + snippet.replace(/^\n/, ''));
      closeModal();
      setViewMode('write');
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
        if (menuOpen) setMenuOpen(false);
        else if (viewMode === 'preview') setViewMode('write');
        return;
      }

      if (!e.metaKey && !e.ctrlKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'k' && key !== 'e' && key !== 's' && !(key === 'p' && e.shiftKey)) return;
      e.preventDefault();
      if (modal || restoringVault.current) return;

      if (key === 'k') {
        openModal('palette');
      } else if (key === 'e') {
        openModal('export');
      } else if (key === 'p') {
        setViewMode((m) => (m === 'write' ? 'preview' : 'write'));
        setMenuOpen(false);
      } else {
        void persistDocument(activeDoc, true)?.then(() => notify('Saved locally'), () => {});
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDoc, menuOpen, modal, notify, openModal, persistDocument, viewMode]);

  useEffect(() => {
    if (!window.reviseDesktop?.onMenuAction) return;
    return window.reviseDesktop.onMenuAction((action) => {
      if (restoringVault.current || !activeDoc) return;
      switch (action) {
        case 'new-document':
          handleNewDocument();
          break;
        case 'import-markdown':
          void handleOpenMarkdown();
          break;
        case 'open-export':
          if (!modal) openModal('export');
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
          if (!modal) openModal('palette');
          break;
        case 'mode-write':
          setViewMode('write');
          break;
        case 'mode-preview':
          setViewMode('preview');
          break;
        default:
          break;
      }
    });
  }, [activeDoc, handleNewDocument, handleOpenMarkdown, handlePrintPdf, modal, openModal]);

  const bibEntries = useMemo(
    () => (activeDoc ? parseBibtex(activeDoc.bibtex) : []),
    [activeDoc?.bibtex],
  );

  const otherDocuments = useMemo(
    () => documents.filter((doc) => doc.id !== activeDocId),
    [documents, activeDocId],
  );

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const cmds: PaletteCommand[] = [
      {
        id: 'preview',
        category: 'View',
        label: viewMode === 'write' ? 'Open Typeset LaTeX Preview' : 'Return to Editor',
        shortcut: '⌘⇧P',
        run: () => setViewMode((m) => (m === 'write' ? 'preview' : 'write')),
      },
      {
        id: 'export',
        category: 'Export',
        label: 'Export LaTeX (.tex / .zip), Markdown, or PDF',
        shortcut: '⌘E',
        run: () => openModal('export'),
      },
      {
        id: 'details',
        category: 'Document',
        label: 'Document Details, Authors, Abstract, BibTeX & Snapshots',
        run: () => openModal('document'),
      },
      {
        id: 'storage',
        category: 'Storage',
        label: 'Local Storage Layers, Disk Folder Sync & Vault Backup',
        run: () => openModal('storage'),
      },
      {
        id: 'new',
        category: 'File',
        label: 'New Blank Document',
        run: handleNewDocument,
      },
      {
        id: 'open',
        category: 'File',
        label: 'Open Local .md File…',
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
        shortcut: '⌘⇧M',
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
      className={`app-shell${isElectronMac ? ' is-electron-mac' : ''}`}
      onClick={() => menuOpen && setMenuOpen(false)}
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
              title="Typeset Preview (⌘⇧P)"
            >
              <Eye size={14} />
              <span>Preview</span>
            </button>

            <button
              type="button"
              className="ghost-btn"
              onClick={() => openModal('export')}
              title="Export LaTeX / Markdown / PDF (⌘E)"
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
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="More Options"
                aria-expanded={menuOpen}
                title="More Options"
              >
                <MoreHorizontal size={15} />
              </button>

              {menuOpen && (
                <div className="zen-popover-menu" role="menu">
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
                    onClick={() => void handleOpenMarkdown()}
                  >
                    <Upload size={13} />
                    <span>Open .md File…</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      void handleConnectFolder();
                    }}
                  >
                    <FolderOpen size={13} />
                    <span>Sync Local Folder…</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={handleNewDocument}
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
                            moreButtonRef.current?.focus();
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
                      setMenuOpen(false);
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
                    <span className="zen-menu-kbd">⌘K</span>
                  </button>
                </div>
              )}
            </div>
          </nav>

          <SurfaceBoundary key={activeDoc.id} name="editor">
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
        <SurfaceBoundary key={activeDoc.id} name="preview" onBack={() => setViewMode('write')}>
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
            onOpenExport={() => openModal('export')}
            onPrintPdf={() => void handlePrintPdf()}
          />
        </SurfaceBoundary>
      )}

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

      {toast && (
        <div className="toast-banner no-print" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
};
