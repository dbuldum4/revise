import type { PaperDocument } from '../../types/document';
import { serializeFrontmatterDocument } from '../parser';

const OPFS_DIR_NAME = 'revise-vault';

export function isOpfsAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

async function getVaultDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
}

export const opfsStore = {
  async writeDocument(doc: PaperDocument): Promise<void> {
    if (!isOpfsAvailable()) return;
    const dir = await getVaultDir();
    const safeSlug = sanitizeFilename(doc.slug || doc.id);

    // Write structured JSON record (canonical OPFS recovery copy)
    await writeFileText(dir, `${doc.id}.revise.json`, JSON.stringify(doc, null, 2));

    // Also mirror human-readable portable Markdown + BibTeX
    const md = serializeFrontmatterDocument(doc.metadata, doc.body);
    await writeFileText(dir, `${safeSlug}.md`, md);
    if (doc.bibtex.trim()) {
      await writeFileText(dir, `${safeSlug}.bib`, doc.bibtex.trim() + '\n');
    }
  },

  async deleteDocument(doc: PaperDocument): Promise<void> {
    if (!isOpfsAvailable()) return;
    const dir = await getVaultDir();
    const safeSlug = sanitizeFilename(doc.slug || doc.id);
    for (const name of [`${doc.id}.revise.json`, `${safeSlug}.md`, `${safeSlug}.bib`]) {
      try {
        await dir.removeEntry(name);
      } catch {
        // Ignore missing entries
      }
    }
  },

  async recoverAllDocuments(): Promise<PaperDocument[]> {
    if (!isOpfsAvailable()) return [];
    const dir = await getVaultDir();
    const docs: PaperDocument[] = [];
    const entries = (dir as unknown as { entries: () => AsyncIterable<[string, FileSystemHandle]> })
      .entries;
    if (typeof entries !== 'function') return [];

    for await (const [name, handle] of entries.call(dir)) {
      if (handle.kind === 'file' && name.endsWith('.revise.json')) {
        try {
          const file = await (handle as FileSystemFileHandle).getFile();
          const parsed = JSON.parse(await file.text()) as PaperDocument;
          if (parsed && parsed.id && parsed.metadata) {
            docs.push(parsed);
          }
        } catch {
          // Ignore malformed files
        }
      }
    }
    return docs.sort((a, b) => b.updatedAt - a.updatedAt);
  },
};

async function writeFileText(
  dir: FileSystemDirectoryHandle,
  filename: string,
  content: string,
): Promise<void> {
  const fileHandle = await dir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

export function sanitizeFilename(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64) || 'manuscript'
  );
}
