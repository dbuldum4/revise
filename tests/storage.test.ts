import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { DocumentSnapshot, LocalAsset, PaperDocument, ReviseDesktopAPI } from '../src/types/document';
import {
  exportVaultZip,
  idbStore,
  opfsStore,
  parseVaultBackup,
  recoveryMirror,
  storageManager,
} from '../src/core/storage';
import { serializeFrontmatterDocument } from '../src/core/parser';
import { createStarterDocuments } from '../src/core/samples/starterPapers';

describe('Multi-layer local storage engine', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists and recovers documents through the synchronous WAL crash mirror', () => {
    const [paper] = createStarterDocuments();
    const ok = recoveryMirror.writeDocumentSync(paper);
    expect(ok).toBe(true);

    const recovered = recoveryMirror.readAllDocuments();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].id).toBe(paper.id);
    expect(recovered[0].metadata.title).toBe(paper.metadata.title);

    recoveryMirror.deleteDocumentSync(paper.id);
    expect(recoveryMirror.readAllDocuments()).toHaveLength(0);
  });

  it('exports and restores a portable ZIP vault with human-readable .md + .bib files', async () => {
    const docs = createStarterDocuments();
    const { bytes, filename } = await exportVaultZip({
      documents: docs,
      snapshots: [],
      assets: [],
    });

    expect(filename).toMatch(/^revise-vault-\d{4}-\d{2}-\d{2}\.zip$/);
    const restored = await parseVaultBackup(bytes);
    expect(restored.schemaVersion).toBe(1);
    expect(restored.documents).toHaveLength(1);
    expect(restored.documents[0].metadata.title).toBe(docs[0].metadata.title);
  });

  it('boots cleanly and initializes starter document when local vault is empty', async () => {
    const boot = await storageManager.boot();
    expect(boot.documents.length).toBeGreaterThanOrEqual(1);
    expect(boot.health.recoveryMirror.available).toBe(true);
    expect(boot.health.recoveryMirror.status).toBe('ok');
  });
});

const time = 1_000;
function paper(slug = 'paper', id = 'paper', updatedAt = time): PaperDocument {
  const [starter] = createStarterDocuments();
  return { ...starter, id, slug, body: 'Local body\n', bibtex: '', createdAt: time, updatedAt };
}

function useIdb(initial: PaperDocument[] = []) {
  vi.stubGlobal('indexedDB', {});
  const documents = new Map(initial.map((doc) => [doc.id, doc]));
  const snapshots = new Map<string, DocumentSnapshot>();
  const assets = new Map<string, LocalAsset>();
  const meta = new Map<string, unknown>();
  vi.spyOn(idbStore, 'listDocuments').mockImplementation(async () => [...documents.values()]);
  vi.spyOn(idbStore, 'getDocument').mockImplementation(async (id) => documents.get(id));
  const write = async (doc: PaperDocument) => { documents.set(doc.id, doc); };
  const putDocument = vi.spyOn(idbStore, 'putDocument').mockImplementation(write);
  vi.spyOn(idbStore, 'deleteDocument').mockImplementation(async (id) => {
    documents.delete(id);
    for (const snap of snapshots.values()) if (snap.documentId === id) snapshots.delete(snap.id);
    for (const asset of assets.values()) if (asset.documentId === id) assets.delete(asset.id);
  });
  vi.spyOn(idbStore, 'listSnapshots').mockImplementation(async (id) => [...snapshots.values()]
    .filter((snap) => !id || snap.documentId === id).sort((a, b) => b.timestamp - a.timestamp));
  vi.spyOn(idbStore, 'putSnapshot').mockImplementation(async (snap) => { snapshots.set(snap.id, snap); });
  vi.spyOn(idbStore, 'deleteSnapshot').mockImplementation(async (id) => { snapshots.delete(id); });
  vi.spyOn(idbStore, 'listAssets').mockImplementation(async (id) => [...assets.values()]
    .filter((asset) => !id || asset.documentId === id));
  vi.spyOn(idbStore, 'putAsset').mockImplementation(async (asset) => { assets.set(asset.id, asset); });
  vi.spyOn(idbStore, 'deleteAsset').mockImplementation(async (id) => { assets.delete(id); });
  vi.spyOn(idbStore, 'getPreferences').mockResolvedValue(undefined);
  vi.spyOn(idbStore, 'getMeta').mockImplementation(async <T>(key: string) => meta.get(key) as T | undefined);
  vi.spyOn(idbStore, 'setMeta').mockImplementation(async (key, value) => { meta.set(key, value); });
  vi.spyOn(idbStore, 'deleteMeta').mockImplementation(async (key) => { meta.delete(key); });
  return { documents, snapshots, assets, putDocument, write };
}

type DiskFiles = Awaited<ReturnType<ReviseDesktopAPI['readFolderFiles']>>;
function useDesktop(initial: DiskFiles = [], figures: DiskFiles = []) {
  const files = new Map(initial.map((file) => [file.relativePath, file]));
  const binaries = new Map(figures.map((file) => [file.relativePath, file]));
  const folder = { path: '/papers', name: 'papers' };
  let connected = false;
  const writeFolderFile = vi.fn(async (relativePath: string, content: string | Uint8Array) => {
    const entries = typeof content === 'string' ? files : binaries;
    const text = typeof content === 'string' ? content : btoa(String.fromCharCode(...content));
    entries.set(relativePath, { relativePath, content: text, updatedAt: Date.now() });
  });
  window.reviseDesktop = {
    platform: 'test',
    isElectron: true,
    selectFolder: async () => {
      connected = true;
      return folder;
    },
    disconnectFolder: async () => { connected = false; },
    getConnectedFolder: async () => connected ? folder : null,
    readFolderFiles: async () => [...files.values()],
    readFolderAssets: async () => [...binaries.values()],
    writeFolderFile,
    deleteFolderFile: async (path) => {
      files.delete(path);
      binaries.delete(path);
    },
    saveFileDialog: async () => ({ saved: false }),
    openFileDialog: async () => null,
    printToPdf: async () => ({ saved: false }),
    onMenuAction: () => () => {},
  };
  return { files, binaries, writeFolderFile };
}

function diskPaper(doc: PaperDocument, relativePath = `${doc.slug}.md`): DiskFiles[number] {
  return { relativePath, content: serializeFrontmatterDocument(doc.metadata, doc.body), updatedAt: doc.updatedAt };
}

interface TestDirectory {
  handle: FileSystemDirectoryHandle;
  contents: Map<string, { text: string; bytes?: Uint8Array }>;
  dirs: Map<string, TestDirectory>;
  aborted: ReturnType<typeof vi.fn>;
}

function directory(name: string): TestDirectory {
  const contents: TestDirectory['contents'] = new Map();
  const dirs: TestDirectory['dirs'] = new Map();
  const aborted = vi.fn();
  const handle = {
    name,
    kind: 'directory',
    async getDirectoryHandle(child: string, options?: { create?: boolean }) {
      const existing = dirs.get(child);
      if (existing) return existing.handle;
      if (!options?.create) throw new DOMException('Missing directory', 'NotFoundError');
      const dir = directory(child);
      dirs.set(child, dir);
      return dir.handle;
    },
    async getFileHandle(filename: string, options?: { create?: boolean }) {
      if (!options?.create && !contents.has(filename)) throw new DOMException('Missing file', 'NotFoundError');
      return {
        name: filename,
        kind: 'file',
        async getFile() {
          const data = contents.get(filename);
          if (!data) throw new DOMException('Missing file', 'NotFoundError');
          return {
            text: async () => data.text,
            arrayBuffer: async () => data.bytes?.buffer ?? new ArrayBuffer(0),
            lastModified: 8_000,
          };
        },
        async createWritable() {
          let data: { text: string; bytes?: Uint8Array } | undefined;
          return {
            async write(content: string | Uint8Array) {
              if (filename === 'fail.md') throw new Error('Write failed');
              data = typeof content === 'string' ? { text: content } : { text: '', bytes: content };
            },
            async close() { if (data) contents.set(filename, data); },
            abort: async () => { aborted(); },
          };
        },
      };
    },
    async removeEntry(entry: string) {
      if (!contents.delete(entry) && !dirs.delete(entry)) throw new DOMException('Missing file', 'NotFoundError');
    },
    async *entries() {
      for (const [entry, dir] of dirs) yield [entry, dir.handle];
      for (const entry of contents.keys()) yield [entry, await handle.getFileHandle(entry)];
    },
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted',
  };
  return { handle: handle as unknown as FileSystemDirectoryHandle, contents, dirs, aborted };
}

function useOpfs() {
  const root = directory('root');
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => root.handle },
  });
  return root;
}

describe('Storage recovery and folder reconciliation', () => {
  beforeEach(() => localStorage.clear());

  afterEach(async () => {
    await storageManager.disconnectDiskFolder();
    delete window.reviseDesktop;
    Reflect.deleteProperty(window, 'showDirectoryPicker');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reads disk first, keeps newer local edits and updates a matching newer disk paper without duplicates', async () => {
    const local = paper('older-on-disk', 'retained-id', 4_000);
    const other = paper('newer-on-disk', 'matched-id', 2_000);
    const newer = { ...other, updatedAt: 5_000, body: 'Newer disk edits\n' };
    const { documents } = useIdb([local, other]);
    const disk = useDesktop([
      diskPaper({ ...local, updatedAt: 1_000, body: 'Old disk body\n' }, 'OLDER-on-DISK.MD'),
      diskPaper(newer, 'Newer On Disk.MD'),
      { relativePath: 'newer-on-disk.BIB', content: '@book{key}', updatedAt: 5_100 },
      { relativePath: 'broken.md', content: '', updatedAt: 0, unreadable: true },
    ]);

    const result = await storageManager.connectDiskFolder([local, other]);

    expect(result.importedDocs).toEqual([expect.objectContaining({
      id: other.id, body: newer.body, bibtex: '@book{key}', updatedAt: 5_100,
    })]);
    expect(documents.size).toBe(2);
    expect(documents.get(local.id)?.body).toBe(local.body);
    expect(disk.files.get('OLDER-on-DISK.MD')?.content).toContain(local.body);
    expect(disk.writeFolderFile.mock.calls.map(([name]) => name)).toEqual(['OLDER-on-DISK.MD']);
    expect(storageManager.getHealth().diskFolder.status).toBe('degraded');
    expect((await storageManager.boot()).documents.map((doc) => doc.id).sort()).toEqual(['matched-id', 'retained-id']);
  });

  it('uses stable paths across reconnect and cleans up renamed Markdown and cleared BibTeX', async () => {
    const doc = { ...paper('first-title'), bibtex: '@book{before}' };
    useIdb([doc]);
    const disk = useDesktop();
    await storageManager.connectDiskFolder([doc]);

    const recovered = { ...doc, slug: 'new-title', bibtex: '', updatedAt: 2_000, body: 'Recovered text\n' };
    storageManager.mirrorSync(recovered);
    expect(await storageManager.reconnectDiskFolder()).toBe(true);
    expect([...disk.files.keys()]).toEqual(['new-title.md']);
    expect(disk.files.get('new-title.md')?.content).toContain(recovered.body);
    expect((await storageManager.boot()).documents).toEqual([recovered]);

    await storageManager.saveDocument({ ...recovered, updatedAt: 2_001, bibtex: '@book{again}' });
    await storageManager.saveDocument({ ...recovered, updatedAt: 2_002 });
    expect([...disk.files.keys()]).toEqual(['new-title.md']);
  });

  it('preserves distinct papers whose slugs sanitize to the same name in every portable mirror', async () => {
    const first = { ...paper('原稿', 'first'), body: 'First manuscript\n', bibtex: '@book{first}' };
    const second = { ...paper('논문', 'second'), body: 'Second manuscript\n', bibtex: '@book{second}' };
    useIdb();
    const root = useOpfs();
    const disk = useDesktop();
    await storageManager.saveDocument(first, { createAutoSnapshot: false });
    await storageManager.saveDocument(second, { createAutoSnapshot: false });
    await storageManager.connectDiskFolder([first, second]);

    const files = [...disk.files.values()];
    expect(files.filter(({ relativePath }) => relativePath.endsWith('.md'))).toHaveLength(2);
    expect(files.filter(({ relativePath }) => relativePath.endsWith('.bib'))).toHaveLength(2);
    expect(files.some(({ content }) => content.includes(first.body))).toBe(true);
    expect(files.some(({ content }) => content.includes(second.body))).toBe(true);
    expect((await storageManager.boot()).documents).toHaveLength(2);

    const vaultDir = root.dirs.get('revise-vault');
    expect(vaultDir?.dirs.get('first.revise.json.files')?.contents.get('manuscript.md')?.text).toContain(first.body);
    expect(vaultDir?.dirs.get('second.revise.json.files')?.contents.get('manuscript.md')?.text).toContain(second.body);
    const result = await storageManager.exportFullVaultBackup();
    const zip = await JSZip.loadAsync(result.bytes);
    expect(Object.keys(zip.files).filter((name) => name.endsWith('.md'))).toHaveLength(2);
    expect(Object.keys(zip.files).filter((name) => name.endsWith('.bib'))).toHaveLength(2);
  });

  it('retains both unrelated legacy files with the same sanitized stem across boots', async () => {
    useIdb();
    useDesktop([
      diskPaper({ ...paper(), body: 'First\n' }, '稿.md'),
      diskPaper({ ...paper(), body: 'Second\n' }, '논문.MD'),
    ]);
    const { importedDocs } = await storageManager.connectDiskFolder([]);
    expect(new Set(importedDocs.map((doc) => doc.id)).size).toBe(2);
    expect((await storageManager.boot()).documents.map((doc) => doc.id).sort())
      .toEqual(importedDocs.map((doc) => doc.id).sort());
  });

  it('heals healthy layers from WAL and OPFS even when IndexedDB starts empty, and flushes to disk at boot', async () => {
    const { documents } = useIdb();
    useOpfs();
    const disk = useDesktop();
    await window.reviseDesktop!.selectFolder();
    const fromWal = paper('wal');
    const fromOpfs = { ...paper('opfs', 'second'), body: 'From OPFS\n' };
    recoveryMirror.writeDocumentSync(fromWal);
    await opfsStore.writeDocument(fromOpfs);

    const boot = await storageManager.boot();
    expect(boot.recoveredFromWal).toBe(true);
    expect(boot.documents).toHaveLength(2);
    expect([...documents.keys()].sort()).toEqual(['paper', 'second']);
    expect(await opfsStore.readDocument(fromWal.id)).toEqual(fromWal);
    expect(recoveryMirror.readDocument(fromOpfs.id)).toEqual(fromOpfs);
    expect([...disk.files.keys()].sort()).toEqual(['opfs.md', 'wal.md']);
  });

  it('does not import a partial folder write over the WAL revision', async () => {
    const old = { ...paper(), bibtex: '@book{old}' };
    useIdb([old]);
    const disk = useDesktop();
    await storageManager.connectDiskFolder([old]);
    const newer = { ...old, body: 'Recovered newer text\n', bibtex: '@book{new}', updatedAt: 2_000 };
    storageManager.mirrorSync(newer);
    await window.reviseDesktop!.writeFolderFile('paper.bib', newer.bibtex + '\n');
    expect((await storageManager.boot()).documents).toEqual([newer]);
    expect(disk.files.get('paper.md')?.content).toContain(newer.body);
  });

  it('returns a usable starter when IndexedDB document and snapshot writes fail', async () => {
    const { putDocument } = useIdb();
    putDocument.mockRejectedValue(new Error('disk full'));
    vi.mocked(idbStore.putSnapshot).mockRejectedValue(new Error('disk full'));

    const boot = await storageManager.boot();

    expect(boot.documents).toHaveLength(1);
    expect(recoveryMirror.readAllDocuments()).toEqual(boot.documents);
    expect(boot.health.indexedDb).toMatchObject({ status: 'degraded', detail: 'Could not save the snapshot' });
  });

  it('reports corrupt OPFS records while salvaging readable documents', async () => {
    useIdb();
    const root = useOpfs();
    const doc = paper();
    await opfsStore.writeDocument(doc);
    root.dirs.get('revise-vault')!.contents.set('damaged.revise.json', { text: '{' });

    const boot = await storageManager.boot();

    expect(boot.documents).toEqual([doc]);
    expect(boot.health.opfs.status).toBe('degraded');
  });

  it('rebuilds separate portable files for legacy OPFS papers with an already-colliding slug', async () => {
    const root = useOpfs();
    const first = { ...paper('untitled', 'first'), body: 'First document\n' };
    const second = { ...paper('untitled', 'second'), body: 'Second document\n' };
    useIdb([first, second]);
    await root.handle.getDirectoryHandle('revise-vault', { create: true });
    const vault = root.dirs.get('revise-vault')!;
    vault.contents.set('first.revise.json', { text: JSON.stringify(first) });
    vault.contents.set('second.revise.json', { text: JSON.stringify(second) });
    vault.contents.set('untitled.md', { text: second.body });

    await storageManager.boot();

    expect(vault.dirs.get('first.revise.json.files')?.contents.get('untitled.md')?.text).toContain(first.body);
    expect(vault.dirs.get('second.revise.json.files')?.contents.get('untitled.md')?.text).toContain(second.body);
  });

  it('rolls back a WAL entry when indexing runs out of quota and reports degraded health', () => {
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'revise:wal:index') throw new DOMException('Full', 'QuotaExceededError');
      original.call(this, key, value);
    });

    storageManager.mirrorSync(paper());

    expect(localStorage.getItem('revise:wal:doc:paper')).toBeNull();
    expect(storageManager.getHealth().recoveryMirror.status).toBe('degraded');
  });

  it('serializes overlapping saves and ignores an older revision submitted after a newer one', async () => {
    const { documents, putDocument, write } = useIdb();
    useOpfs();
    const disk = useDesktop();
    await storageManager.connectDiskFolder([]);
    let release!: () => void;
    let begin!: () => void;
    const began = new Promise<void>((resolve) => { begin = resolve; });
    const allowed = new Promise<void>((resolve) => { release = resolve; });
    putDocument.mockImplementationOnce(async (doc) => {
      begin();
      await allowed;
      await write(doc);
    });

    const older = paper();
    const newer = { ...older, updatedAt: 2_000, body: 'Second save\n' };
    const first = storageManager.saveDocument(older, { createAutoSnapshot: false });
    await began;
    const second = storageManager.saveDocument(newer, { createAutoSnapshot: false });
    const stale = storageManager.saveDocument(older, { createAutoSnapshot: false });
    expect(putDocument).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([first, second, stale]);

    expect(putDocument).toHaveBeenCalledTimes(2);
    expect(documents.get(older.id)).toEqual(newer);
    expect(await opfsStore.readDocument(older.id)).toEqual(newer);
    expect(recoveryMirror.readDocument(older.id)).toEqual(newer);
    expect(disk.files.get('paper.md')?.content).toContain(newer.body);
  });

  it('merges the latest document across layers when exporting a vault', async () => {
    const one = paper('one', 'one');
    const two = paper('two', 'two');
    const three = paper('three', 'three');
    useIdb([one, two]);
    useOpfs();
    const opfsEdit = { ...one, body: 'OPFS edit', updatedAt: 2_000 };
    const walEdit = { ...two, body: 'WAL edit', updatedAt: 3_000 };
    await opfsStore.writeDocument(opfsEdit);
    await opfsStore.writeDocument({ ...two, updatedAt: 2_000 });
    recoveryMirror.writeDocumentSync(walEdit);
    recoveryMirror.writeDocumentSync(three);

    const exported = await storageManager.exportFullVaultBackup();

    expect((await parseVaultBackup(exported.bytes)).documents).toEqual([walEdit, opfsEdit, three]);
  });

  it('validates each backup item before writes and snapshots the newest local version when restoring', async () => {
    const doc = paper();
    const local = { ...doc, body: 'Last local version\n', updatedAt: 2_000 };
    const { documents, snapshots } = useIdb([doc]);
    storageManager.mirrorSync(local);
    const invalid = [null, { ...doc, id: '../../unsafe' }, { ...doc, slug: null },
      { ...doc, metadata: { ...doc.metadata, authors: [null] } },
      { ...doc, body: undefined }, { ...doc, updatedAt: 'bad' }];
    for (const invalidDocument of invalid) {
      await expect(storageManager.importFullVaultBackup(JSON.stringify({ documents: [doc, invalidDocument] })))
        .rejects.toThrow('malformed documents[1]');
    }
    await expect(parseVaultBackup(JSON.stringify({ documents: [doc], snapshots: null })))
      .rejects.toThrow('snapshots must be an array');
    await expect(parseVaultBackup(JSON.stringify({ documents: [doc], snapshots: [{ documentId: doc.id }] })))
      .rejects.toThrow('malformed snapshots[0]');
    await expect(parseVaultBackup(JSON.stringify({ documents: [doc], assets: [{ documentId: doc.id }] })))
      .rejects.toThrow('malformed assets[0]');
    expect(snapshots.size).toBe(0);

    const [restored] = await storageManager.importFullVaultBackup(JSON.stringify({ documents: [doc] }));
    expect([...snapshots.values()]).toEqual([expect.objectContaining({ reason: 'pre-import', body: local.body })]);
    expect(documents.get(doc.id)).toEqual(restored);
    expect(restored.body).toBe(doc.body);
    expect(restored.updatedAt).toBeGreaterThan(local.updatedAt);
  });

  it('does not replace a paper when its safety snapshot fails', async () => {
    const doc = paper();
    const { documents } = useIdb([doc]);
    vi.mocked(idbStore.putSnapshot).mockRejectedValueOnce(new Error('disk full'));
    await expect(storageManager.importFullVaultBackup(JSON.stringify({
      documents: [{ ...doc, body: 'Different' }],
    }))).rejects.toThrow('Could not save the snapshot');
    expect(documents.get(doc.id)).toEqual(doc);
  });

  it('seeds snapshot deduplication on boot and notices changes to metadata without body edits', async () => {
    const doc = paper();
    const { snapshots } = useIdb([doc]);
    await storageManager.createSnapshot(doc, 'Manual');
    await storageManager.boot();
    await storageManager.saveDocument(doc, { autoSnapshotMinutes: 0 });
    expect(snapshots.size).toBe(1);

    await storageManager.saveDocument({
      ...doc, updatedAt: 2_000,
      metadata: { ...doc.metadata, date: '2025-01-01', bibliographyStyle: 'numeric', keywords: ['test'] },
    }, { autoSnapshotMinutes: 0 });

    expect(snapshots.size).toBe(2);
  });

  it('imports referenced figures over the Electron bridge, exports local assets on connect and cascade deletes', async () => {
    const doc = { ...paper(), body: '![Figure](figures/from-disk.png)\n' };
    const { documents, snapshots, assets } = useIdb([doc]);
    useOpfs();
    const disk = useDesktop([], [{ relativePath: 'figures/from-disk.png', content: 'AQI=', updatedAt: 2_000 }]);
    await storageManager.saveAsset({
      id: 'local-figure', documentId: doc.id, filename: 'figures/local.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AwQ=', sizeBytes: 2, createdAt: 2_000,
    });
    await storageManager.createSnapshot(doc, 'Before changes');

    await storageManager.connectDiskFolder([doc]);

    expect([...assets.values()]).toEqual(expect.arrayContaining([expect.objectContaining({
      documentId: doc.id, filename: 'figures/from-disk.png', dataUrl: 'data:image/png;base64,AQI=',
    })]));
    expect(disk.binaries.get('figures/local.png')?.content).toBe('AwQ=');

    await storageManager.deleteDocument(doc);

    expect(documents.size + snapshots.size + assets.size + disk.files.size + disk.binaries.size).toBe(0);
    expect(recoveryMirror.readDocument(doc.id)).toBeUndefined();
  });

  it('imports and writes binary figures through the web directory handle', async () => {
    const doc = { ...paper(), body: '![Figure](figures/from-disk.png)\n' };
    const { assets } = useIdb([doc]);
    const folder = directory('papers');
    await folder.handle.getDirectoryHandle('figures', { create: true });
    folder.dirs.get('figures')!.contents.set('from-disk.png', { text: '', bytes: new Uint8Array([1, 2]) });
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () => folder.handle, configurable: true,
    });

    await storageManager.connectDiskFolder([doc]);
    await storageManager.saveAsset({
      id: 'new-figure', documentId: doc.id, filename: 'figures/new.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AwQ=', sizeBytes: 2, createdAt: 9_000,
    });

    expect([...assets.values()].some((asset) => asset.filename === 'figures/from-disk.png')).toBe(true);
    expect(folder.dirs.get('figures')?.contents.get('new.png')?.bytes).toEqual(new Uint8Array([3, 4]));
  });

  it('aborts failed file streams and reports unavailable snapshot and asset persistence', async () => {
    const root = useOpfs();
    const doc = paper('fail');
    await expect(opfsStore.writeDocument(doc)).rejects.toThrow('Write failed');
    expect(root.dirs.get('revise-vault')?.dirs.get('paper.revise.json.files')?.aborted).toHaveBeenCalledOnce();

    await expect(storageManager.createSnapshot(doc, 'Snapshot')).rejects.toThrow('Could not save the snapshot');
    await expect(storageManager.saveAsset({
      id: 'figure', documentId: doc.id, filename: 'figures/one.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AQ==', sizeBytes: 1, createdAt: 0,
    })).rejects.toThrow('Could not save the figure');
  });
});
