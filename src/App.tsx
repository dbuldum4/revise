import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

export const App: React.FC = () => {
  const [booted, setBooted] = useState(false);
  const [documents, setDocuments] = useState<PaperDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string>('');
  const [assets, setAssets] = useState<LocalAsset[]>([]);
  const [snapshots, setSnapshots] = useState<DocumentSnapshot[]>([]);
  const [prefs, setPrefs] = useState<AppPreferences>(DEFAULT_PREFERENCES);
  const [health, setHealth] = useState<StorageHealth>(() => storageManager.getHealth());

  const [viewMode, setViewMode] = useState<ViewMode>('write');
  const [rawMode, setRawMode] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  const editorRef = useRef<ReviseEditorHandle | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const mdImportInputRef = useRef<HTMLInputElement | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => {
    const unsub = storageManager.subscribeHealth(setHealth);
    void storageManager.boot().then((res) => {
      setDocuments(res.documents);
      setPrefs(res.preferences);
      setAssets(res.assets);
      const preferredId =
        res.preferences.lastOpenDocumentId &&
        res.documents.some((d) => d.id === res.preferences.lastOpenDocumentId)
          ? res.preferences.lastOpenDocumentId
          : res.documents[0]?.id || '';
      setActiveDocId(preferredId);
      setBooted(true);
      if (res.recoveredFromWal) {
        notify('Recovered latest edits from local crash journal');
      }
    });
    return unsub;
  }, [notify]);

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
    () => documents.find((d) => d.id === activeDocId) || documents[0],
    [documents, activeDocId],
  );

  useEffect(() => {
    if (!activeDoc) return;
    void storageManager.listSnapshots(activeDoc.id).then(setSnapshots);
  }, [activeDoc?.id]);

  const updatePrefs = useCallback((patch: Partial<AppPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      void storageManager.savePreferences(next);
      return next;
    });
  }, []);

  const persistDocument = useCallback(
    (nextDoc: PaperDocument, immediate = false) => {
      setDocuments((prev) => prev.map((d) => (d.id === nextDoc.id ? nextDoc : d)));
      storageManager.mirrorSync(nextDoc);

      const flush = () => {
        void storageManager
          .saveDocument(nextDoc, { autoSnapshotMinutes: prefs.autoSnapshotMinutes })
          .then(() => {
            void storageManager.listSnapshots(nextDoc.id).then(setSnapshots);
          });
      };

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (immediate) {
        flush();
      } else {
        saveTimerRef.current = window.setTimeout(flush, 420);
      }
    },
    [prefs.autoSnapshotMinutes],
  );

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
    setActiveDocId(fresh.id);
    updatePrefs({ lastOpenDocumentId: fresh.id });
    void storageManager.saveDocument(fresh, { createAutoSnapshot: false });
    setViewMode('write');
    setMenuOpen(false);
    notify('Created new document');
  }, [notify, updatePrefs]);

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
      setActiveDocId(imported.id);
      updatePrefs({ lastOpenDocumentId: imported.id });
      void storageManager.saveDocument(imported, { createAutoSnapshot: false });
      setViewMode('write');
      notify(`Opened ${filename}`);
    },
    [notify, updatePrefs],
  );

  const handleOpenMarkdown = useCallback(async () => {
    setMenuOpen(false);
    if (window.reviseDesktop?.isElectron) {
      const res = await window.reviseDesktop.openFileDialog({
        filters: [{ name: 'Markdown Files', extensions: ['md', 'markdown', 'txt'] }],
      });
      if (res) handleImportMarkdownText(res.name, res.content);
      return;
    }
    mdImportInputRef.current?.click();
  }, [handleImportMarkdownText]);

  const handleUploadAssetFile = useCallback(
    async (file: File): Promise<string | null> => {
      if (!activeDoc) return null;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const cleanName = sanitizeFilename(file.name.replace(/\.[^.]+$/, ''));
      const ext = file.name.split('.').pop()?.toLowerCase() || 'png';
      const filename = `figures/${cleanName}.${ext}`;
      const asset: LocalAsset = {
        id: `asset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        documentId: activeDoc.id,
        filename,
        mimeType: file.type || 'image/png',
        dataUrl,
        sizeBytes: file.size,
        createdAt: Date.now(),
      };
      await storageManager.saveAsset(asset);
      setAssets((prev) => [
        ...prev.filter((a) => !(a.documentId === activeDoc.id && a.filename === filename)),
        asset,
      ]);
      notify(`Saved figure ${filename}`);
      return filename;
    },
    [activeDoc, notify],
  );

  const handleDeleteAsset = useCallback(
    async (id: string) => {
      await storageManager.deleteAsset(id);
      setAssets((prev) => prev.filter((a) => a.id !== id));
      notify('Removed figure');
    },
    [notify],
  );

  const handleCreateSnapshot = useCallback(
    async (label: string) => {
      if (!activeDoc) return;
      await storageManager.createSnapshot(activeDoc, label, 'manual');
      setSnapshots(await storageManager.listSnapshots(activeDoc.id));
      notify(`Saved checkpoint "${label}"`);
    },
    [activeDoc, notify],
  );

  const handleRestoreSnapshot = useCallback(
    async (snap: DocumentSnapshot) => {
      if (!activeDoc) return;
      await storageManager.createSnapshot(activeDoc, 'Auto-backup before restore', 'pre-restore');
      persistDocument(
        {
          ...activeDoc,
          metadata: structuredClone(snap.metadata),
          body: snap.body,
          bibtex: snap.bibtex,
          updatedAt: Date.now(),
        },
        true,
      );
      notify(`Restored "${snap.label}"`);
    },
    [activeDoc, persistDocument, notify],
  );

  const handleDeleteSnapshot = useCallback(
    async (id: string) => {
      if (!activeDoc) return;
      await storageManager.deleteSnapshot(id);
      setSnapshots(await storageManager.listSnapshots(activeDoc.id));
    },
    [activeDoc],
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
    } catch {
      notify('Folder selection cancelled');
    }
  }, [documents, notify]);

  const handleExportVault = useCallback(async () => {
    const { bytes, filename } = await storageManager.exportFullVaultBackup();
    const saved = await saveBytesLocally(filename, bytes);
    if (saved) notify(`Exported ${filename}`);
  }, [notify]);

  const handleImportVault = useCallback(
    async (file: File) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const importedDocs = await storageManager.importFullVaultBackup(bytes);
        setDocuments((prev) => {
          const map = new Map(prev.map((d) => [d.id, d]));
          for (const d of importedDocs) map.set(d.id, d);
          return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
        });
        notify(`Restored ${importedDocs.length} document(s)`);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to import backup');
      }
    },
    [notify],
  );

  const handlePrintPdf = useCallback(
    async (overrideColumns?: 1 | 2) => {
      let needsLayoutFlush = false;
      if (overrideColumns !== undefined && overrideColumns !== prefs.previewColumns) {
        updatePrefs({ previewColumns: overrideColumns });
        needsLayoutFlush = true;
      }
      if (viewMode === 'write') {
        setViewMode('preview');
        needsLayoutFlush = true;
      }
      if (needsLayoutFlush) {
        await new Promise((r) => setTimeout(r, 120));
      }
      if (window.reviseDesktop?.isElectron && activeDoc) {
        const res = await window.reviseDesktop.printToPdf(`${activeDoc.slug || 'document'}.pdf`);
        if (res.saved) notify('Saved PDF');
      } else {
        window.print();
      }
    },
    [viewMode, activeDoc, notify, prefs.previewColumns, updatePrefs],
  );

  const cycleColorScheme = useCallback(() => {
    const order: ColorScheme[] = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(prefs.colorScheme) + 1) % order.length];
    updatePrefs({ colorScheme: next });
    notify(`Appearance: ${next[0].toUpperCase()}${next.slice(1)}`);
  }, [prefs.colorScheme, updatePrefs, notify]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (menuOpen) setMenuOpen(false);
        else if (viewMode === 'preview' && !exportOpen && !storageOpen && !docModalOpen && !paletteOpen) {
          setViewMode('write');
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;

      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setExportOpen(true);
      } else if (e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setViewMode((m) => (m === 'write' ? 'preview' : 'write'));
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (activeDoc) {
          persistDocument(activeDoc, true);
          notify('Saved locally');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeDoc, persistDocument, notify, menuOpen, viewMode, exportOpen, storageOpen, docModalOpen, paletteOpen]);

  useEffect(() => {
    if (!window.reviseDesktop?.onMenuAction) return;
    return window.reviseDesktop.onMenuAction((action) => {
      switch (action) {
        case 'new-document':
          handleNewDocument();
          break;
        case 'import-markdown':
          void handleOpenMarkdown();
          break;
        case 'open-export':
          setExportOpen(true);
          break;
        case 'open-details':
          setDocModalOpen(true);
          break;
        case 'open-storage':
          setStorageOpen(true);
          break;
        case 'print-pdf':
          void handlePrintPdf();
          break;
        case 'open-palette':
          setPaletteOpen(true);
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
  }, [handleNewDocument, handleOpenMarkdown, handlePrintPdf]);

  const bibEntries = useMemo(
    () => (activeDoc ? parseBibtex(activeDoc.bibtex) : []),
    [activeDoc?.bibtex],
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
        run: () => setExportOpen(true),
      },
      {
        id: 'details',
        category: 'Document',
        label: 'Document Details, Authors, Abstract, BibTeX & Snapshots',
        run: () => setDocModalOpen(true),
      },
      {
        id: 'storage',
        category: 'Storage',
        label: 'Local Storage Layers, Disk Folder Sync & Vault Backup',
        run: () => setStorageOpen(true),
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
          editorRef.current?.insertSnippet('\n$$\n\\label{eq:new}\n$$\n', 4),
      },
      {
        id: 'ins-thm',
        category: 'Insert',
        label: 'Insert Theorem Block',
        run: () =>
          editorRef.current?.insertSnippet('\n::: theorem {#thm:main "Title"}\n\n:::\n', 35),
      },
      {
        id: 'ins-proof',
        category: 'Insert',
        label: 'Insert Proof Block',
        run: () => editorRef.current?.insertSnippet('\n::: proof\n\n:::\n', 11),
      },
      {
        id: 'ins-table',
        category: 'Insert',
        label: 'Insert Booktabs Table',
        run: () =>
          editorRef.current?.insertSnippet(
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
    updatePrefs,
  ]);

  if (!booted || !activeDoc) {
    return null;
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
          if (f) void f.text().then((txt) => handleImportMarkdownText(f.name, txt));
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
              onClick={() => setExportOpen(true)}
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
                type="button"
                className="ghost-icon-btn"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="More Options"
                title="More Options"
              >
                <MoreHorizontal size={15} />
              </button>

              {menuOpen && (
                <div className="zen-popover-menu" role="menu">
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      setDocModalOpen(true);
                    }}
                  >
                    <SlidersHorizontal size={13} />
                    <span>Document Details &amp; BibTeX…</span>
                  </button>
                  <button
                    type="button"
                    className="zen-menu-item"
                    onClick={() => {
                      setMenuOpen(false);
                      setStorageOpen(true);
                    }}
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
                    onClick={() => {
                      setMenuOpen(false);
                      setPaletteOpen(true);
                    }}
                  >
                    <Command size={13} />
                    <span>Command Palette</span>
                    <span className="zen-menu-kbd">⌘K</span>
                  </button>
                </div>
              )}
            </div>
          </nav>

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
        </>
      ) : (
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
          onOpenExport={() => setExportOpen(true)}
          onPrintPdf={() => void handlePrintPdf()}
        />
      )}

      {docModalOpen && (
        <DocumentModal
          document={activeDoc}
          bibEntries={bibEntries}
          assets={assets}
          snapshots={snapshots}
          onChangeMetadata={handleChangeMetadata}
          onChangeBibtex={handleChangeBibtex}
          onInsertCitation={(key) => {
            editorRef.current?.insertSnippet(`[@${key}]`);
            notify(`Inserted [@${key}]`);
          }}
          onUploadAsset={(f) => void handleUploadAssetFile(f)}
          onInsertFigure={(filename) => {
            const slug = filename
              .replace(/^figures\//, '')
              .replace(/\.[^.]+$/, '')
              .replace(/[^a-z0-9-]/gi, '-');
            editorRef.current?.insertSnippet(
              `\n![Figure caption](${filename}){#fig:${slug} width=85%}\n`,
            );
          }}
          onDeleteAsset={(id) => void handleDeleteAsset(id)}
          onCreateSnapshot={(label) => void handleCreateSnapshot(label)}
          onRestoreSnapshot={(snap) => void handleRestoreSnapshot(snap)}
          onDeleteSnapshot={(id) => void handleDeleteSnapshot(id)}
          onClose={() => setDocModalOpen(false)}
        />
      )}

      {exportOpen && (
        <ExportModal
          document={activeDoc}
          assets={assets}
          initialColumns={prefs.previewColumns}
          onClose={() => setExportOpen(false)}
          onPrintPdf={(cols) => void handlePrintPdf(cols)}
          onNotify={notify}
        />
      )}

      {storageOpen && (
        <StorageModal
          health={health}
          onConnectFolder={() => void handleConnectFolder()}
          onReconnectFolder={() =>
            void storageManager.reconnectDiskFolder().then((ok) => {
              if (ok) notify('Reconnected local folder');
            })
          }
          onDisconnectFolder={() =>
            void storageManager.disconnectDiskFolder().then(() => notify('Disconnected folder'))
          }
          onExportVault={() => void handleExportVault()}
          onImportVault={(f) => void handleImportVault(f)}
          onClose={() => setStorageOpen(false)}
        />
      )}

      {paletteOpen && (
        <CommandPalette commands={paletteCommands} onClose={() => setPaletteOpen(false)} />
      )}

      {toast && (
        <div className="toast-banner no-print" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
};
