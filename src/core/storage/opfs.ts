import type { PaperDocument, PaperMetadata } from '../../types/document';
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
  async readDocument(id: string): Promise<PaperDocument | undefined> {
    if (!isOpfsAvailable()) return;
    const dir = await getVaultDir();
    try {
      const doc = await readRecord(await dir.getFileHandle(recordName(id)));
      if (doc.id !== id) throw new Error('OPFS record has the wrong filename');
      return doc;
    } catch (error) {
      if (!isMissingEntry(error)) throw error;
    }
  },

  async hasPortableCopy(doc: PaperDocument): Promise<boolean> {
    const dir = await getVaultDir();
    const slug = sanitizeFilename(doc.slug || doc.id);
    try {
      const portable = await dir.getDirectoryHandle(portableDirectory(doc.id));
      await portable.getFileHandle(`${slug}.md`);
      if (doc.bibtex.trim()) await portable.getFileHandle(`${slug}.bib`);
      return true;
    } catch (error) {
      if (!isMissingEntry(error)) throw error;
      return false;
    }
  },

  async writeDocument(doc: PaperDocument, previous?: PaperDocument): Promise<void> {
    if (!isOpfsAvailable()) return;
    const dir = await getVaultDir();
    const portable = await dir.getDirectoryHandle(portableDirectory(doc.id), { create: true });
    const slug = sanitizeFilename(doc.slug || doc.id);
    const md = serializeFrontmatterDocument(doc.metadata, doc.body);
    await writeFile(portable, `${slug}.md`, md);
    if (doc.bibtex.trim()) {
      await writeFile(portable, `${slug}.bib`, doc.bibtex.trim() + '\n');
    } else {
      await removeEntryIfPresent(portable, `${slug}.bib`);
    }
    // This directory is private to the document. Clean up any unfinished previous rename too.
    for await (const [name] of directoryEntries(portable)) {
      if (name !== `${slug}.md` && name !== `${slug}.bib`) {
        await removeEntryIfPresent(portable, name);
      }
    }
    if (previous) await removeLegacyPortableFiles(dir, previous);
    await writeFile(dir, recordName(doc.id), JSON.stringify(doc, null, 2));
  },

  async deleteDocument(doc: PaperDocument): Promise<void> {
    if (!isOpfsAvailable()) return;
    const dir = await getVaultDir();
    await removeLegacyPortableFiles(dir, doc);
    await removeEntryIfPresent(dir, portableDirectory(doc.id), { recursive: true });
    await removeEntryIfPresent(dir, recordName(doc.id));
  },

  async recoverAllDocuments(onCorrupt?: (name: string) => void): Promise<PaperDocument[]> {
    if (!isOpfsAvailable()) return [];
    const dir = await getVaultDir();
    const docs: PaperDocument[] = [];
    for await (const [name, handle] of directoryEntries(dir)) {
      if (handle.kind !== 'file' || !name.endsWith('.revise.json')) continue;
      try {
        const doc = await readRecord(handle as FileSystemFileHandle);
        if (name !== recordName(doc.id)) throw new Error('OPFS record has the wrong filename');
        docs.push(doc);
      } catch {
        onCorrupt?.(name);
      }
    }
    return docs.sort((a, b) => b.updatedAt - a.updatedAt);
  },
};

function recordName(id: string): string {
  if (!isDocumentId(id)) throw new Error('Invalid Revise document ID');
  return `${id}.revise.json`;
}

function portableDirectory(id: string): string {
  return `${recordName(id)}.files`;
}

async function readRecord(handle: FileSystemFileHandle): Promise<PaperDocument> {
  const file = await handle.getFile();
  const raw: unknown = JSON.parse(await file.text());
  if (!isPaperDocument(raw)) throw new Error('Invalid OPFS document record');
  return raw;
}

async function removeLegacyPortableFiles(dir: FileSystemDirectoryHandle, doc: PaperDocument) {
  const slug = sanitizeFilename(doc.slug || doc.id);
  const exists = async (name: string) => {
    try {
      await dir.getFileHandle(name);
      return true;
    } catch (error) {
      if (!isMissingEntry(error)) throw error;
      return false;
    }
  };
  if (!await exists(`${slug}.md`) && !await exists(`${slug}.bib`)) return;

  // Older versions keyed portable files by slug alone. Preserve an ambiguous legacy pair.
  for await (const [name, handle] of directoryEntries(dir)) {
    if (name === recordName(doc.id) || handle.kind !== 'file' || !name.endsWith('.revise.json')) {
      continue;
    }
    try {
      const other = await readRecord(handle as FileSystemFileHandle);
      if (sanitizeFilename(other.slug || other.id) === slug) return;
    } catch {
      return;
    }
  }
  await removeEntryIfPresent(dir, `${slug}.md`);
  await removeEntryIfPresent(dir, `${slug}.bib`);
}

export function directoryEntries(dir: FileSystemDirectoryHandle): AsyncIterable<[string, FileSystemHandle]> {
  return (dir as FileSystemDirectoryHandle & {
    entries(): AsyncIterable<[string, FileSystemHandle]>;
  }).entries();
}

export function isMissingEntry(error: unknown): boolean {
  return isRecord(error) && error.name === 'NotFoundError';
}

export async function removeEntryIfPresent(
  dir: FileSystemDirectoryHandle,
  name: string,
  options?: FileSystemRemoveOptions,
): Promise<void> {
  try {
    await dir.removeEntry(name, options);
  } catch (error) {
    if (!isMissingEntry(error)) throw error;
  }
}

export async function writeFile(
  dir: FileSystemDirectoryHandle,
  filename: string,
  content: FileSystemWriteChunkType,
): Promise<void> {
  const file = await dir.getFileHandle(filename, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(content);
    await writable.close();
  } catch (error) {
    // A failed close can already have shut the stream down.
    await writable.abort().catch(() => {});
    throw error;
  }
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

export function availableStem(slug: string, id: string, taken: (stem: string) => boolean): string {
  if (!taken(slug)) return slug;
  const suffix = quickHash(id);
  let stem = `${slug}--${suffix}`;
  for (let serial = 2; taken(stem); serial++) stem = `${slug}--${suffix}-${serial}`;
  return stem;
}

export function quickHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isDocumentId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value !== '.' &&
    !value.includes('..') && !/[\\/:\u0000-\u001f]/.test(value);
}

export function isPaperMetadata(value: unknown): value is PaperMetadata {
  return isRecord(value) && typeof value.title === 'string' && typeof value.date === 'string' &&
    typeof value.abstract === 'string' &&
    (value.shortTitle === undefined || typeof value.shortTitle === 'string') &&
    (value.bibliographyStyle === undefined || value.bibliographyStyle === 'authoryear' ||
      value.bibliographyStyle === 'numeric') &&
    Array.isArray(value.keywords) && value.keywords.every((keyword) => typeof keyword === 'string') &&
    Array.isArray(value.authors) && value.authors.every((author: unknown) =>
      isRecord(author) && typeof author.name === 'string' && typeof author.affiliation === 'string' &&
      (author.email === undefined || typeof author.email === 'string') &&
      (author.equalContribution === undefined || typeof author.equalContribution === 'boolean') &&
      (author.corresponding === undefined || typeof author.corresponding === 'boolean'));
}

export function isPaperDocument(value: unknown): value is PaperDocument {
  return isRecord(value) && isDocumentId(value.id) && typeof value.slug === 'string' &&
    isPaperMetadata(value.metadata) && typeof value.body === 'string' && typeof value.bibtex === 'string' &&
    Number.isFinite(value.createdAt) && Number.isFinite(value.updatedAt);
}

// Future dates cannot be used as revision clocks. Treat them as unknown so a
// subsequent local edit always sorts ahead of a record from a skewed clock.
export function revisionTime(value: number, now = Date.now()): number {
  return Number.isFinite(value) && value >= 0 && value <= now ? value : 0;
}

export function normalizeDocumentTimes(doc: PaperDocument): PaperDocument {
  const updatedAt = revisionTime(doc.updatedAt);
  const createdAt = revisionTime(doc.createdAt);
  return updatedAt === doc.updatedAt && createdAt === doc.createdAt ? doc : { ...doc, updatedAt, createdAt };
}
