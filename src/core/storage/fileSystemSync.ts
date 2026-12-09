import type { LocalAsset, PaperDocument } from '../../types/document';
import { parseFrontmatterDocument, serializeFrontmatterDocument } from '../parser';
import { idbStore } from './indexedDb';
import {
  availableStem,
  directoryEntries,
  isDocumentId,
  isMissingEntry,
  isRecord,
  quickHash,
  removeEntryIfPresent,
  sanitizeFilename,
  writeFile,
} from './opfs';

interface DirectoryPickerWindow extends Window {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<FileSystemDirectoryHandle>;
}

const FSA_HANDLE_META_KEY = 'web-fsa-directory-handle';

export interface ConnectedFolderState {
  connected: boolean;
  folderName?: string;
  mode: 'electron-fs' | 'web-fsa' | 'none';
  needsPermissionReconnect?: boolean;
}

class DiskFolderSync {
  private webHandle: FileSystemDirectoryHandle | null = null;
  private electronFolder: { path: string; name: string } | null = null;

  isElectron(): boolean {
    return typeof window !== 'undefined' && Boolean(window.reviseDesktop?.isElectron);
  }

  isWebFsaSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
    );
  }

  isSupported(): boolean {
    return this.isElectron() || this.isWebFsaSupported();
  }

  async init(): Promise<ConnectedFolderState> {
    if (this.isElectron() && window.reviseDesktop) {
      try {
        this.electronFolder = await window.reviseDesktop.getConnectedFolder();
        if (this.electronFolder) {
          return {
            connected: true,
            folderName: this.electronFolder.name,
            mode: 'electron-fs',
          };
        }
      } catch {
        // Ignore IPC errors
        this.electronFolder = null;
      }
      return { connected: false, mode: 'electron-fs' };
    }

    if (this.isWebFsaSupported()) {
      this.webHandle = null;
      try {
        const stored = await idbStore.getMeta<FileSystemDirectoryHandle>(FSA_HANDLE_META_KEY);
        if (stored) {
          const perm = await queryPermission(stored);
          if (perm === 'granted') {
            this.webHandle = stored;
            return {
              connected: true,
              folderName: stored.name,
              mode: 'web-fsa',
            };
          }
          // Saved handle exists but browser requires a user gesture to re-grant write access
          return {
            connected: false,
            folderName: stored.name,
            mode: 'web-fsa',
            needsPermissionReconnect: true,
          };
        }
      } catch {
        // Ignore
      }
      return { connected: false, mode: 'web-fsa' };
    }

    return { connected: false, mode: 'none' };
  }

  pickWebFolder(): Promise<FileSystemDirectoryHandle> | undefined {
    if (this.isWebFsaSupported()) {
      const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
      return picker?.call(window, { id: 'revise-papers', mode: 'readwrite' });
    }
  }

  async connectFolder(handlePromise?: Promise<FileSystemDirectoryHandle>): Promise<ConnectedFolderState> {
    if (this.isElectron() && window.reviseDesktop) {
      const selected = await window.reviseDesktop.selectFolder();
      if (!selected) return this.getState();
      this.electronFolder = selected;
      return {
        connected: true,
        folderName: selected.name,
        mode: 'electron-fs',
      };
    }

    const handle = await (handlePromise ?? this.pickWebFolder());
    if (handle) {
      this.webHandle = handle;
      try {
        await idbStore.setMeta(FSA_HANDLE_META_KEY, handle);
      } catch {
        // Handle persistence optional
      }
      return {
        connected: true,
        folderName: handle.name,
        mode: 'web-fsa',
      };
    }

    return { connected: false, mode: 'none' };
  }

  async reconnectSavedWebFolder(): Promise<ConnectedFolderState> {
    if (this.isElectron()) return this.init();
    const stored = await idbStore.getMeta<FileSystemDirectoryHandle>(FSA_HANDLE_META_KEY);
    if (!stored) return this.connectFolder();
    const granted = await requestPermission(stored);
    if (granted === 'granted') {
      this.webHandle = stored;
      return {
        connected: true,
        folderName: stored.name,
        mode: 'web-fsa',
      };
    }
    this.webHandle = null;
    return { connected: false, mode: 'web-fsa', folderName: stored.name, needsPermissionReconnect: true };
  }

  async disconnectFolder(): Promise<void> {
    if (this.isElectron() && window.reviseDesktop) {
      await window.reviseDesktop.disconnectFolder();
      this.electronFolder = null;
      return;
    }
    this.webHandle = null;
    try {
      await idbStore.deleteMeta(FSA_HANDLE_META_KEY);
    } catch {
      // Ignore
    }
  }

  getState(): ConnectedFolderState {
    if (this.isElectron()) {
      return {
        connected: Boolean(this.electronFolder),
        folderName: this.electronFolder?.name,
        mode: 'electron-fs',
      };
    }
    if (this.isWebFsaSupported()) {
      return {
        connected: Boolean(this.webHandle),
        folderName: this.webHandle?.name,
        mode: 'web-fsa',
      };
    }
    return { connected: false, mode: 'none' };
  }

  async readFolder(localDocs: PaperDocument[], includeFigures = false): Promise<FolderContents> {
    const files = await this.readFiles(false);
    const markdown = files.filter(({ relativePath }) => /\.md$/i.test(relativePath))
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    const bibtex = files.filter(({ relativePath }) => /\.bib$/i.test(relativePath));
    const bibByStem = groupBy(bibtex, (file) => sanitizeFilename(fileStem(file.relativePath)));
    const legacyBySlug = groupBy(localDocs, (doc) => sanitizeFilename(doc.slug || doc.id));
    const records: DiskDocument[] = [];
    const taken = new Set(files.map((file) => fileStem(file.relativePath).toLowerCase()));
    const unreadable = new Set(files.filter((file) => file.unreadable)
      .map((file) => sanitizeFilename(fileStem(file.relativePath))));
    const parsed = markdown.filter((file) => !file.unreadable).map((file) => ({
      file,
      ...readRevision(file.content),
    }));
    // Marked files have stable identity. A legacy file may only claim an unused local ID.
    const usedIds = new Set(parsed.flatMap(({ revision }) => revision ? [revision.id] : []));
    const localById = new Map(localDocs.map((doc) => [doc.id, doc]));
    const legacyByStem = groupBy(parsed.filter(({ revision }) => !revision),
      ({ file }) => sanitizeFilename(fileStem(file.relativePath)));
    const markdownByStem = groupBy(markdown, (file) => sanitizeFilename(fileStem(file.relativePath)));

    for (const { file, revision, markdown: content } of parsed) {
      const stem = fileStem(file.relativePath);
      const slug = sanitizeFilename(stem);
      const bibCandidates = bibByStem.get(slug) ?? [];
      const paired = bibCandidates.find(({ relativePath }) => fileStem(relativePath) === stem) ??
        bibCandidates.find(({ relativePath }) => fileStem(relativePath).toLowerCase() === stem.toLowerCase()) ??
        (bibCandidates.length === 1 && markdownByStem.get(slug)?.length === 1 ? bibCandidates[0] : undefined);
      if (paired?.unreadable) {
        unreadable.add(slug);
        continue;
      }
      const bibliography = paired?.content ?? '';
      const { metadata, body } = parseFrontmatterDocument(content);
      const legacyId = `disk-${slug}`;
      const suffixedId = `${legacyId}-${quickHash(file.relativePath)}`;
      const legacyDocs = [...new Map((legacyBySlug.get(slug) ?? []).map((doc) => [doc.id, doc])).values()];
      const identical = legacyDocs.find((doc) => !usedIds.has(doc.id) &&
        portableContentMatches(doc, content, bibliography));
      const uniqueSlug = legacyByStem.get(slug)?.length === 1 && legacyDocs.length === 1
        ? legacyDocs[0] : undefined;
      const matched = revision ? localById.get(revision.id) :
        identical ?? localById.get(suffixedId) ?? uniqueSlug;
      const legacyMatch = matched && !usedIds.has(matched.id) ? matched : undefined;
      const diskId = legacyByStem.get(slug)?.length === 1 && !usedIds.has(legacyId) &&
        !localById.has(legacyId) ? legacyId : availableStem(suffixedId, file.relativePath,
          (id) => usedIds.has(id) || localById.has(id));
      const id = revision?.id ?? legacyMatch?.id ?? diskId;
      usedIds.add(id);
      const sameMarkdown = revision?.markdownHash === quickHash(content);
      const sameBib = revision?.bibtexHash === quickHash(bibliography.trim());
      // Revise writes the bibliography first. If a save stopped before committing Markdown,
      // its bibliography may already match the locally saved revision.
      const localBib = matched?.bibtex.trim() === bibliography.trim();
      const mdTime = revision && sameMarkdown ? revision.updatedAt : file.updatedAt;
      const updatedAt = sameBib || localBib ? mdTime : Math.max(mdTime, paired?.updatedAt ?? file.updatedAt);
      records.push({
        doc: {
          id,
          slug: revision?.slug ?? matched?.slug ?? slug,
          metadata,
          body,
          bibtex: bibliography,
          createdAt: matched?.createdAt ?? revision?.createdAt ?? updatedAt,
          updatedAt,
        },
        markdownPath: file.relativePath,
        bibtexPath: paired?.relativePath,
        matches: (doc) => portableContentMatches(doc, content, bibliography),
      });
    }

    let figures: DiskFile[] = [];
    if (includeFigures) {
      try {
        figures = await this.readFiles(true);
      } catch {
        unreadable.add('figures/');
      }
    }
    return { records, taken, unreadable, figures };
  }

  async importDocumentsFromDisk(): Promise<PaperDocument[]> {
    return (await this.readFolder([])).records.map(({ doc }) => doc);
  }

  async writeDocumentToDisk(
    doc: PaperDocument,
    assets: LocalAsset[] = [],
    folder?: FolderContents,
    previous?: PaperDocument,
  ): Promise<boolean> {
    if (!this.getState().connected) return false;
    const contents = folder ?? await this.readFolder(previous ? [previous] : [doc]);
    const records = contents.records.filter((record) => record.doc.id === doc.id);
    const existing = records.reduce<DiskDocument | undefined>((latest, record) =>
      !latest || record.doc.updatedAt > latest.doc.updatedAt ? record : latest, undefined);
    const slug = sanitizeFilename(doc.slug || doc.id);
    if (existing && existing.doc.updatedAt > doc.updatedAt && !existing.matches(doc)) return false;
    if (!existing && contents.unreadable.has(slug)) throw new Error('Could not read existing paper on disk');

    const renamed = existing && sanitizeFilename((previous ?? existing.doc).slug || doc.id) !== slug;
    const stem = existing && !renamed ? fileStem(existing.markdownPath) :
      availableStem(slug, doc.id, (candidate) => contents.taken.has(candidate.toLowerCase()));
    const mdPath = existing && !renamed ? existing.markdownPath : `${stem}.md`;
    const bibPath = existing && !renamed && existing.bibtexPath ? existing.bibtexPath : `${stem}.bib`;
    const bib = doc.bibtex.trim();
    const md = serializeFrontmatterDocument(doc.metadata, doc.body).replace(/\r\n/g, '\n');
    const revision: DiskRevision = {
      id: doc.id,
      slug: doc.slug,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      markdownHash: quickHash(md),
      bibtexHash: quickHash(bib),
    };

    contents.taken.add(stem.toLowerCase());
    if (bib) {
      await this.writePath(bibPath, bib + '\n');
    } else if (existing?.bibtexPath && !renamed) {
      await this.deletePath(existing.bibtexPath);
    }
    for (const asset of assets) {
      if (asset.documentId === doc.id) await this.writeAsset(asset);
    }
    await this.writePath(mdPath, md.replace('---\n', `---\nreviseSync: ${JSON.stringify(revision)}\n`));
    await this.removeDocumentFiles(contents, records.filter((record) => record.markdownPath !== mdPath));
    return true;
  }

  async deleteDocumentFromDisk(doc: PaperDocument): Promise<void> {
    if (!this.getState().connected) return;
    const contents = await this.readFolder([doc]);
    if (contents.unreadable.has(sanitizeFilename(doc.slug || doc.id))) {
      throw new Error('Could not read files for the paper being deleted');
    }
    await this.removeDocumentFiles(contents, contents.records.filter((record) => record.doc.id === doc.id));
  }

  private async removeDocumentFiles(contents: FolderContents, records: DiskDocument[]) {
    const removals = new Set(records);
    for (const record of removals) {
      await this.deletePath(record.markdownPath);
      if (record.bibtexPath && !contents.records.some((other) =>
        !removals.has(other) && other.bibtexPath === record.bibtexPath)) {
        await this.deletePath(record.bibtexPath);
      }
    }
  }

  async writeAsset(asset: LocalAsset): Promise<void> {
    await this.writePath(asset.filename, decodeAsset(asset.dataUrl));
  }

  async deleteAssetFromDisk(filename: string): Promise<void> {
    await this.deletePath(filename);
  }

  private async writePath(relativePath: string, content: string | Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.electronFolder && window.reviseDesktop) {
      await window.reviseDesktop.writeFolderFile(relativePath, content);
    } else if (this.webHandle) {
      const segments = splitPath(relativePath);
      const filename = segments.pop()!;
      let dir = this.webHandle;
      for (const segment of segments) dir = await dir.getDirectoryHandle(segment, { create: true });
      await writeFile(dir, filename, content);
    }
  }

  private async deletePath(relativePath: string): Promise<void> {
    if (this.electronFolder && window.reviseDesktop) {
      const remove = window.reviseDesktop.deleteFolderFile;
      if (!remove) throw new Error('Desktop folder deletion is unavailable');
      await remove(relativePath);
    } else if (this.webHandle) {
      const segments = splitPath(relativePath);
      const filename = segments.pop()!;
      let dir = this.webHandle;
      try {
        for (const segment of segments) dir = await dir.getDirectoryHandle(segment);
      } catch (error) {
        if (isMissingEntry(error)) return;
        throw error;
      }
      await removeEntryIfPresent(dir, filename);
    }
  }

  private async readFiles(figures: boolean): Promise<DiskFile[]> {
    if (this.electronFolder && window.reviseDesktop) {
      return figures ? await window.reviseDesktop.readFolderAssets?.() ?? [] : window.reviseDesktop.readFolderFiles();
    }
    if (!this.webHandle) return [];
    let dir = this.webHandle;
    if (figures) {
      try {
        dir = await dir.getDirectoryHandle('figures');
      } catch (error) {
        if (isMissingEntry(error)) return [];
        throw error;
      }
    }

    const files: DiskFile[] = [];
    for await (const [name, handle] of directoryEntries(dir)) {
      if (!figures && !/\.(md|bib)$/i.test(name)) continue;
      const relativePath = figures ? `figures/${name}` : name;
      try {
        if (handle.kind !== 'file') throw new Error('Expected file');
        const file = await (handle as FileSystemFileHandle).getFile();
        files.push({
          relativePath,
          content: figures ? encodeAsset(new Uint8Array(await file.arrayBuffer())) : await file.text(),
          updatedAt: file.lastModified,
        });
      } catch {
        files.push({ relativePath, content: '', updatedAt: 0, unreadable: true });
      }
    }
    return files;
  }
}

interface DiskFile {
  relativePath: string;
  content: string;
  updatedAt: number;
  unreadable?: boolean;
}

interface DiskRevision {
  id: string;
  slug: string;
  createdAt: number;
  updatedAt: number;
  markdownHash: string;
  bibtexHash: string;
}

interface DiskDocument {
  doc: PaperDocument;
  markdownPath: string;
  bibtexPath?: string;
  matches(doc: PaperDocument): boolean;
}

export interface FolderContents {
  records: DiskDocument[];
  taken: Set<string>;
  unreadable: Set<string>;
  figures: DiskFile[];
}

function fileStem(filename: string): string {
  return filename.replace(/\.(md|bib)$/i, '');
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

function readRevision(raw: string): { markdown: string; revision?: DiskRevision } {
  const markdown = raw.replace(/\r\n/g, '\n');
  const marker = /^---\nreviseSync: (\{[^\n]*\})\n/.exec(markdown);
  if (marker) {
    try {
      const revision: unknown = JSON.parse(marker[1]);
      if (isRecord(revision) && isDocumentId(revision.id) && typeof revision.slug === 'string' &&
        typeof revision.markdownHash === 'string' && typeof revision.bibtexHash === 'string' &&
        typeof revision.createdAt === 'number' &&
        Number.isFinite(revision.createdAt) && typeof revision.updatedAt === 'number' &&
        Number.isFinite(revision.updatedAt)) {
        const { id, slug, markdownHash, bibtexHash, createdAt, updatedAt } = revision;
        return { markdown: '---\n' + markdown.slice(marker[0].length), revision: {
          id, slug, markdownHash, bibtexHash, createdAt, updatedAt,
        } };
      }
    } catch {
      // Treat damaged revision metadata as a regular Markdown file.
    }
  }
  return { markdown };
}

function portableContentMatches(doc: PaperDocument, markdown: string, bibtex: string): boolean {
  return bibtex.trim() === doc.bibtex.trim() &&
    markdown === serializeFrontmatterDocument(doc.metadata, doc.body).replace(/\r\n/g, '\n');
}

function splitPath(path: string): string[] {
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || /[\\:\u0000-\u001f]/.test(segment))) {
    throw new Error('Invalid path inside connected folder');
  }
  return segments;
}

async function queryPermission(
  handle: FileSystemDirectoryHandle,
): Promise<'granted' | 'denied' | 'prompt'> {
  const fn = (handle as FileSystemDirectoryHandle & {
    queryPermission?: (opts: { mode: string }) => Promise<PermissionState>;
  }).queryPermission;
  return fn ? fn.call(handle, { mode: 'readwrite' }) : 'prompt';
}

async function requestPermission(
  handle: FileSystemDirectoryHandle,
): Promise<'granted' | 'denied' | 'prompt'> {
  const fn = (handle as FileSystemDirectoryHandle & {
    requestPermission?: (opts: { mode: string }) => Promise<PermissionState>;
  }).requestPermission;
  return fn ? fn.call(handle, { mode: 'readwrite' }) : 'denied';
}

function decodeAsset(dataUrl: string): Uint8Array<ArrayBuffer> {
  const raw = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function encodeAsset(bytes: Uint8Array): string {
  let raw = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    raw += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(raw);
}

export const diskFolderSync = new DiskFolderSync();
