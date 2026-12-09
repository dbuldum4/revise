import type { LocalAsset, PaperDocument } from '../../types/document';
import { parseFrontmatterDocument, serializeFrontmatterDocument } from '../parser';
import { idbStore } from './indexedDb';
import { sanitizeFilename } from './opfs';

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
      }
      return { connected: false, mode: 'electron-fs' };
    }

    if (this.isWebFsaSupported()) {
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

  async connectFolder(): Promise<ConnectedFolderState> {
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

    const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
    if (picker) {
      const handle = await picker({ id: 'revise-papers', mode: 'readwrite' });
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
    return this.getState();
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

  async writeDocumentToDisk(doc: PaperDocument, assets: LocalAsset[] = []): Promise<boolean> {
    const slug = sanitizeFilename(doc.slug || doc.id);
    const mdContent = serializeFrontmatterDocument(doc.metadata, doc.body);

    if (this.isElectron() && window.reviseDesktop && this.electronFolder) {
      await window.reviseDesktop.writeFolderFile(`${slug}.md`, mdContent);
      if (doc.bibtex.trim()) {
        await window.reviseDesktop.writeFolderFile(`${slug}.bib`, doc.bibtex.trim() + '\n');
      }
      for (const asset of assets) {
        if (asset.documentId === doc.id) {
          await window.reviseDesktop.writeFolderFile(
            asset.filename,
            dataUrlToBytes(asset.dataUrl),
          );
        }
      }
      return true;
    }

    if (this.webHandle) {
      await writeWebFsaText(this.webHandle, `${slug}.md`, mdContent);
      if (doc.bibtex.trim()) {
        await writeWebFsaText(this.webHandle, `${slug}.bib`, doc.bibtex.trim() + '\n');
      }
      return true;
    }

    return false;
  }

  async importDocumentsFromDisk(): Promise<PaperDocument[]> {
    const files: Array<{ relativePath: string; content: string; updatedAt: number }> = [];

    if (this.isElectron() && window.reviseDesktop && this.electronFolder) {
      const diskFiles = await window.reviseDesktop.readFolderFiles();
      files.push(...diskFiles);
    } else if (this.webHandle) {
      const entries = (
        this.webHandle as unknown as {
          entries: () => AsyncIterable<[string, FileSystemHandle]>;
        }
      ).entries;
      if (typeof entries === 'function') {
        for await (const [name, handle] of entries.call(this.webHandle)) {
          if (handle.kind === 'file' && (name.endsWith('.md') || name.endsWith('.bib'))) {
            const file = await (handle as FileSystemFileHandle).getFile();
            files.push({
              relativePath: name,
              content: await file.text(),
              updatedAt: file.lastModified,
            });
          }
        }
      }
    }

    const bibBySlug = new Map<string, string>();
    for (const f of files) {
      if (f.relativePath.endsWith('.bib')) {
        const slug = f.relativePath.replace(/\.bib$/i, '');
        bibBySlug.set(slug, f.content);
      }
    }

    const imported: PaperDocument[] = [];
    for (const f of files) {
      if (!f.relativePath.endsWith('.md')) continue;
      const slug = f.relativePath.replace(/\.md$/i, '');
      const { metadata, body } = parseFrontmatterDocument(f.content);
      imported.push({
        id: `disk-${sanitizeFilename(slug)}`,
        slug: sanitizeFilename(slug),
        metadata,
        body,
        bibtex: bibBySlug.get(slug) || '',
        createdAt: f.updatedAt || Date.now(),
        updatedAt: f.updatedAt || Date.now(),
      });
    }

    return imported;
  }
}

async function writeWebFsaText(
  dir: FileSystemDirectoryHandle,
  filename: string,
  text: string,
): Promise<void> {
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

async function queryPermission(
  handle: FileSystemDirectoryHandle,
): Promise<'granted' | 'denied' | 'prompt'> {
  const fn = (
    handle as unknown as {
      queryPermission?: (opts: { mode: string }) => Promise<'granted' | 'denied' | 'prompt'>;
    }
  ).queryPermission;
  return fn ? fn.call(handle, { mode: 'readwrite' }) : 'prompt';
}

async function requestPermission(
  handle: FileSystemDirectoryHandle,
): Promise<'granted' | 'denied' | 'prompt'> {
  const fn = (
    handle as unknown as {
      requestPermission?: (opts: { mode: string }) => Promise<'granted' | 'denied' | 'prompt'>;
    }
  ).requestPermission;
  return fn ? fn.call(handle, { mode: 'readwrite' }) : 'denied';
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export const diskFolderSync = new DiskFolderSync();
