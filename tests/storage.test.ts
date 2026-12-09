import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { DocumentSnapshot, LocalAsset, PaperDocument, ReviseDesktopAPI } from '../src/types/document';
import {
  createBlankDocument,
  exportVaultZip,
  idbStore,
  opfsStore,
  parseVaultBackup,
  recoveryMirror,
  storageManager,
} from '../src/core/storage';
import { serializeFrontmatterDocument } from '../src/core/parser';

describe('Multi-layer local storage engine', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists and recovers documents through the synchronous WAL crash mirror', () => {
    const doc = createBlankDocument({ id: 'doc-wal', slug: 'wal-doc' });
    const ok = recoveryMirror.writeDocumentSync(doc);
    expect(ok).toBe(true);

    const recovered = recoveryMirror.readAllDocuments();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].id).toBe(doc.id);
    expect(recovered[0].metadata.title).toBe(doc.metadata.title);

    recoveryMirror.deleteDocumentSync(doc.id);
    expect(recoveryMirror.readAllDocuments()).toHaveLength(0);
  });

  it('exports and restores a portable ZIP vault with human-readable .md + .bib files', async () => {
    const docs = [createBlankDocument({ id: 'doc-zip', slug: 'zip-doc' })];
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

  it('boots cleanly with a blank document and no pre-filled authors or body when local vault is empty', async () => {
    const boot = await storageManager.boot();
    expect(boot.documents).toHaveLength(1);
    expect(boot.documents[0].body).toBe('');
    expect(boot.documents[0].bibtex).toBe('');
    expect(boot.documents[0].metadata.authors).toEqual([]);
    expect(boot.documents[0].metadata.abstract).toBe('');
    expect(boot.health.recoveryMirror.available).toBe(true);
    expect(boot.health.recoveryMirror.status).toBe('ok');
  });
});

const time = 1_000;
function paper(slug = 'paper', id = 'paper', updatedAt = time): PaperDocument {
  const blank = createBlankDocument({ id, slug });
  return {
    ...blank,
    metadata: { ...blank.metadata, title: 'Test Paper' },
    body: 'Local body\n',
    bibtex: '',
    createdAt: time,
    updatedAt,
  };
}

function useIdb(initial: PaperDocument[] = []) {
  vi.stubGlobal('indexedDB', {});
  const documents = new Map(initial.map((doc) => [doc.id, doc]));
  const snapshots = new Map<string, DocumentSnapshot>();
  const assets = new Map<string, LocalAsset>();
  const meta = new Map<string, unknown>();
  const deleted = new Set<string>();
  const replaceAsset = async (asset: LocalAsset) => {
    for (const current of assets.values()) {
      if (current.documentId === asset.documentId && current.filename === asset.filename) assets.delete(current.id);
    }
    assets.set(asset.id, asset);
  };
  vi.spyOn(idbStore, 'listDocuments').mockImplementation(async () => [...documents.values()]);
  vi.spyOn(idbStore, 'getDocument').mockImplementation(async (id) => documents.get(id));
  const write = async (doc: PaperDocument) => { documents.set(doc.id, doc); };
  const putDocument = vi.spyOn(idbStore, 'putDocument').mockImplementation(write);
  vi.spyOn(idbStore, 'deleteDocument').mockImplementation(async (id) => {
    deleted.add(id);
    documents.delete(id);
    for (const snap of snapshots.values()) if (snap.documentId === id) snapshots.delete(snap.id);
    for (const asset of assets.values()) if (asset.documentId === id) assets.delete(asset.id);
  });
  vi.spyOn(idbStore, 'listDeletedDocumentIds').mockImplementation(async () => [...deleted]);
  const restoreVault = vi.spyOn(idbStore, 'restoreVault').mockImplementation(async (docs, history, figures) => {
    for (const doc of docs) {
      documents.set(doc.id, doc);
      deleted.delete(doc.id);
    }
    for (const snap of history) snapshots.set(snap.id, snap);
    for (const asset of figures) await replaceAsset(asset);
  });
  vi.spyOn(idbStore, 'listSnapshots').mockImplementation(async (id) => [...snapshots.values()]
    .filter((snap) => !id || snap.documentId === id).sort((a, b) => b.timestamp - a.timestamp));
  vi.spyOn(idbStore, 'putSnapshot').mockImplementation(async (snap) => { snapshots.set(snap.id, snap); });
  vi.spyOn(idbStore, 'deleteSnapshot').mockImplementation(async (id) => { snapshots.delete(id); });
  vi.spyOn(idbStore, 'listAssets').mockImplementation(async (id) => [...assets.values()]
    .filter((asset) => !id || asset.documentId === id));
  vi.spyOn(idbStore, 'putAsset').mockImplementation(async (asset) => { assets.set(asset.id, asset); });
  vi.spyOn(idbStore, 'replaceAsset').mockImplementation(replaceAsset);
  vi.spyOn(idbStore, 'deleteAsset').mockImplementation(async (id) => { assets.delete(id); });
  vi.spyOn(idbStore, 'getPreferences').mockResolvedValue(undefined);
  vi.spyOn(idbStore, 'getMeta').mockImplementation(async <T>(key: string) => meta.get(key) as T | undefined);
  vi.spyOn(idbStore, 'setMeta').mockImplementation(async (key, value) => { meta.set(key, value); });
  vi.spyOn(idbStore, 'deleteMeta').mockImplementation(async (key) => { meta.delete(key); });
  return { documents, snapshots, assets, putDocument, write, restoreVault };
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
  failedCloses: Set<string>;
}

function directory(name: string): TestDirectory {
  const contents: TestDirectory['contents'] = new Map();
  const dirs: TestDirectory['dirs'] = new Map();
  const aborted = vi.fn();
  const failedCloses = new Set<string>();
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
            size: data.bytes?.byteLength ?? data.text.length,
          };
        },
        async createWritable() {
          let data: { text: string; bytes?: Uint8Array } | undefined;
          return {
            async write(content: string | Uint8Array) {
              if (filename === 'fail.md') throw new Error('Write failed');
              data = typeof content === 'string' ? { text: content } : { text: '', bytes: content };
            },
            async close() {
              if (failedCloses.has(filename)) throw new Error('Close failed');
              if (data) contents.set(filename, data);
            },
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
  return { handle: handle as unknown as FileSystemDirectoryHandle, contents, dirs, aborted, failedCloses };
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

  it('recovers a WAL payload without a separate index and reports an actual quota failure', () => {
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'revise:wal:index' || key === 'revise:wal:doc:too-large') {
        throw new DOMException('Full', 'QuotaExceededError');
      }
      original.call(this, key, value);
    });

    storageManager.mirrorSync(paper());

    expect(recoveryMirror.readAllDocuments()).toEqual([paper()]);
    storageManager.mirrorSync(paper('large', 'too-large'));
    expect(localStorage.getItem('revise:wal:doc:too-large')).toBeNull();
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
    const { documents, restoreVault } = useIdb([doc]);
    restoreVault.mockRejectedValueOnce(new Error('disk full'));
    await expect(storageManager.importFullVaultBackup(JSON.stringify({
      documents: [{ ...doc, body: 'Different' }],
    }))).rejects.toThrow('Could not restore the vault and its safety snapshots');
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

  it('neutralizes future clock values in the archive, on disk, and in already-stored revisions', async () => {
    const original = paper();
    const future = Number.MAX_VALUE;
    const archive = JSON.stringify({ documents: [{ ...original, updatedAt: future }] });
    expect((await parseVaultBackup(archive)).documents[0].updatedAt).toBe(0);
    const { documents } = useIdb([{ ...original, updatedAt: future }]);
    const disk = useDesktop();
    await storageManager.connectDiskFolder([original]);
    const prior = disk.files.get('paper.md')!;
    disk.files.set(prior.relativePath, {
      ...prior,
      content: prior.content.replace(/"updatedAt":\d+/, `"updatedAt":${future}`),
      updatedAt: future,
    });

    const edit = { ...original, updatedAt: 9_000, body: 'New local text\n' };
    await storageManager.saveDocument(edit, { createAutoSnapshot: false });

    expect(documents.get(edit.id)).toEqual(edit);
    expect((await storageManager.boot()).documents).toEqual([edit]);
    expect(disk.files.get('paper.md')?.content).toContain(edit.body);
  });

  it('keeps the last committed Markdown when a web stream fails to close and rejects damaged sync headers', async () => {
    const doc = paper();
    useIdb([doc]);
    const folder = directory('papers');
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => folder.handle, configurable: true });
    await storageManager.connectDiskFolder([doc]);
    const before = folder.contents.get('paper.md')!;
    folder.failedCloses.add('paper.md');
    const local = { ...doc, updatedAt: 2_000, body: 'Edit awaiting disk sync\n' };

    await storageManager.saveDocument(local, { createAutoSnapshot: false });
    expect(folder.aborted).toHaveBeenCalledOnce();
    expect(folder.contents.get('paper.md')).toBe(before);

    folder.contents.set('paper.md', { text: before.text.split('\n').slice(0, 2).join('\n') + '\n' });
    expect((await storageManager.boot()).documents).toEqual([local]);
    expect(storageManager.getHealth().diskFolder.status).toBe('degraded');
  });

  it('leaves a colliding legacy file intact and gives an edited paper its own filename', async () => {
    const first = { ...paper('manuscript', 'first'), body: 'First draft\n' };
    const second = { ...paper('manuscript', 'second'), body: 'Second draft\n' };
    useIdb([first, second]);
    const disk = useDesktop();
    await window.reviseDesktop!.selectFolder();
    await storageManager.connectDiskFolder([first, second]);
    disk.files.clear();
    const legacy = diskPaper(second);
    disk.files.set(legacy.relativePath, legacy);

    await storageManager.saveDocument({ ...first, body: 'New first draft\n', updatedAt: 2_000 });

    expect(disk.files.get('manuscript.md')).toEqual(legacy);
    expect([...disk.files.values()].some((file) => file.content.includes('New first draft'))).toBe(true);
  });

  it('reports a disk conflict and preserves both edits in the document history on boot', async () => {
    const doc = paper();
    const { snapshots } = useIdb([doc]);
    const disk = useDesktop();
    await storageManager.connectDiskFolder([doc]);
    const file = disk.files.get('paper.md')!;
    disk.files.set('paper.md', { ...file, content: file.content.replace(doc.body, 'Disk edit\n'), updatedAt: 3_000 });
    const edit = { ...doc, body: 'Local edit\n', updatedAt: 2_000 };

    await storageManager.saveDocument(edit, { createAutoSnapshot: false });

    expect(storageManager.getHealth().diskFolder).toMatchObject({ status: 'degraded', detail: expect.stringContaining('newer disk revision') });
    expect(disk.files.get('paper.md')?.content).toContain('Disk edit');
    expect((await storageManager.boot()).documents[0].body).toBe('Disk edit\n');
    expect([...snapshots.values()]).toEqual([expect.objectContaining({ reason: 'pre-import', body: edit.body })]);
  });

  it('matches reformatted legacy YAML and retains the other paper’s case-sensitive bibliography', async () => {
    const upper = { ...paper('paper', 'upper'), body: 'Upper\n', bibtex: '@book{upper}' };
    const lower = { ...paper('paper', 'lower'), body: 'Lower\n' };
    useIdb([upper, lower]);
    const reformatted = diskPaper(upper, 'Paper.md');
    reformatted.content = reformatted.content.replace(/^title: (.*)$/m, (_, title: string) => `title: ${JSON.stringify(title)}`);
    const disk = useDesktop([
      reformatted, diskPaper(lower, 'paper.md'),
      { relativePath: 'Paper.BIB', updatedAt: 1_000, content: upper.bibtex },
    ]);

    expect((await storageManager.connectDiskFolder([upper, lower])).importedDocs).toEqual([]);
    const edit = { ...lower, body: 'Edited lower\n', updatedAt: 2_000 };
    await storageManager.saveDocument(edit, { createAutoSnapshot: false });

    expect(disk.files.get('Paper.BIB')?.content).toBe(upper.bibtex);
    expect(disk.files.get('paper.md')?.content).toContain(edit.body);
    expect([...disk.files.keys()].sort()).toEqual(['Paper.BIB', 'Paper.md', 'paper.md']);
  });

  it('recognizes a synced revision after a UTF-8 BOM is added', async () => {
    const original = paper();
    useIdb([original]);
    const disk = useDesktop();
    await storageManager.connectDiskFolder([original]);
    const file = disk.files.get('paper.md')!;
    disk.files.set('paper.md', { ...file, content: '\uFEFF' + file.content, updatedAt: 5_000 });
    const edit = { ...original, body: 'Newer by revision clock\n', updatedAt: 2_000 };

    await storageManager.saveDocument(edit, { createAutoSnapshot: false });

    expect(disk.files.get('paper.md')?.content).toContain(edit.body);
  });

  it('stamps new vault documents at restore time and leaves all data unchanged on transaction failure', async () => {
    const old = paper('old', 'old');
    const fresh = paper('fresh', 'fresh');
    const { documents, assets, restoreVault, snapshots } = useIdb([old]);
    const existingFigure: LocalAsset = {
      id: 'existing', documentId: old.id, filename: 'figures/a.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AQ==', sizeBytes: 1, createdAt: time,
    };
    await idbStore.putAsset(existingFigure);
    const replacement = { ...existingFigure, id: 'replacement', dataUrl: 'data:image/png;base64,Ag==' };
    const archive = JSON.stringify({ documents: [{ ...old, body: 'Restored old\n' }, fresh], assets: [replacement] });
    restoreVault.mockRejectedValueOnce(new Error('transaction aborted'));

    await expect(storageManager.importFullVaultBackup(archive)).rejects.toThrow('Could not restore the vault');
    expect([...documents.values()]).toEqual([old]);
    expect([...assets.values()]).toEqual([existingFigure]);
    expect(snapshots.size).toBe(0);

    const restored = await storageManager.importFullVaultBackup(archive);
    expect(restored.every((doc) => doc.updatedAt > time)).toBe(true);
    expect(restored.find((doc) => doc.id === fresh.id)?.createdAt).toBe(time);
    expect([...assets.values()]).toEqual([replacement]);
  });

  it('rejects a full export when a supported layer is unreadable and bounds archive item counts', async () => {
    useIdb([paper()]);
    vi.mocked(idbStore.listSnapshots).mockRejectedValueOnce(new Error('read failed'));
    await expect(storageManager.exportFullVaultBackup()).rejects.toThrow('history or figures');
    await expect(parseVaultBackup(JSON.stringify({ documents: Array(5_001).fill(null) })))
      .rejects.toThrow('item limit');
  });

  it('pauses extraction when the JSON stream exceeds the vault byte budget', async () => {
    const archive = await exportVaultZip({ documents: [], snapshots: [], assets: [] });
    const oversized = Object.defineProperty(new Uint8Array(), 'byteLength', { value: 100 * 1024 * 1024 });
    let onData: (chunk: Uint8Array) => void = () => {};
    const stream = {
      on(name: string, callback: (chunk: Uint8Array) => void) {
        if (name === 'data') onData = callback;
        return this;
      },
      pause: vi.fn(),
      resume: () => onData(oversized),
    };
    const file = { internalStream: () => stream };
    vi.spyOn(JSZip, 'loadAsync').mockResolvedValue({ file: () => file } as unknown as JSZip);

    await expect(parseVaultBackup(archive.bytes)).rejects.toThrow('JSON exceeds the size limit');
    expect(stream.pause).toHaveBeenCalledOnce();
  });

  it('keeps a layer degraded when one paper fails to heal and a later paper succeeds', async () => {
    const first = paper('first', 'first', 2000);
    const second = paper('second', 'second', 1000);
    const { documents, putDocument } = useIdb();
    storageManager.mirrorSync(first);
    storageManager.mirrorSync(second);
    putDocument.mockRejectedValueOnce(new Error('disk full'));

    const boot = await storageManager.boot();

    expect(boot.documents).toEqual([first, second]);
    expect([...documents.values()]).toEqual([second]);
    expect(boot.health.indexedDb.status).toBe('degraded');
  });

  it('imports a shared disk figure for a document that has no copy even if another paper has a newer copy', async () => {
    const docA = { ...paper('a', 'a'), body: '![Figure](figures/shared.png)\n' };
    const docB = { ...paper('b', 'b'), body: docA.body };
    const { assets } = useIdb([docA, docB]);
    useDesktop([], [{ relativePath: 'figures/shared.png', content: 'AQ==', updatedAt: 3_000 }]);
    await storageManager.saveAsset({
      id: 'figure-a', documentId: docA.id, filename: 'figures/shared.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,Ag==', sizeBytes: 1, createdAt: 4_000,
    });

    await storageManager.connectDiskFolder([docA, docB]);

    expect([...assets.values()]).toEqual(expect.arrayContaining([
      expect.objectContaining({ documentId: docA.id, dataUrl: 'data:image/png;base64,Ag==' }),
      expect.objectContaining({ documentId: docB.id, dataUrl: 'data:image/png;base64,AQ==' }),
    ]));
  });

  it('prevents a stale tab, a late WAL write, and residual disk copies from reviving a deleted document', async () => {
    const doc = paper();
    const { documents } = useIdb([doc]);
    const disk = useDesktop();
    await storageManager.connectDiskFolder([doc]);
    const oldFile = disk.files.get('paper.md')!;
    await storageManager.deleteDocument(doc);
    disk.files.set(oldFile.relativePath, oldFile);
    const stale = { ...doc, body: 'Edit in another tab\n', updatedAt: 2_000 };
    storageManager.mirrorSync(stale);
    // Simulate a write which had already passed its precheck before deletion.
    localStorage.setItem(`revise:wal:doc:${doc.id}`, JSON.stringify(stale));
    await storageManager.saveDocument(stale);
    await storageManager.connectDiskFolder([stale]);

    expect(documents.has(doc.id)).toBe(false);
    expect((await storageManager.boot()).documents.some((entry) => entry.id === doc.id)).toBe(false);
    await storageManager.importFullVaultBackup(JSON.stringify({ documents: [doc] }));
    expect(recoveryMirror.isDeleted(doc.id)).toBe(false);
    expect(documents.get(doc.id)?.body).toBe(doc.body);
  });
});
