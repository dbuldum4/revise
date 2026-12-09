import JSZip from 'jszip';
import type { DocumentSnapshot, LocalAsset, PaperDocument } from '../../types/document';
import { serializeFrontmatterDocument } from '../parser';
import {
  availableStem, isDocumentId, isPaperDocument, isPaperMetadata, isRecord,
  normalizeDocumentTimes, revisionTime, sanitizeFilename,
} from './opfs';

const MAX_VAULT_JSON_BYTES = 96 * 1024 * 1024;
const MAX_VAULT_ZIP_BYTES = 192 * 1024 * 1024;
const MAX_ENTRIES = { documents: 5_000, snapshots: 50_000, assets: 10_000 };
const MAX_ZIP_ENTRIES = MAX_ENTRIES.documents * 2 + 2;

export interface ReviseVaultArchive {
  schemaVersion: 1;
  exportedAt: string;
  documents: PaperDocument[];
  snapshots: DocumentSnapshot[];
  assets: LocalAsset[];
}

export async function exportVaultZip(
  vault: Omit<ReviseVaultArchive, 'schemaVersion' | 'exportedAt'>,
): Promise<{
  bytes: Uint8Array;
  filename: string;
}> {
  const archive: ReviseVaultArchive = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    ...vault,
  };

  const zip = new JSZip();
  for (const section of ['documents', 'snapshots', 'assets'] as const) {
    if (archive[section].length > MAX_ENTRIES[section]) throw new Error(`Revise vault ${section} exceeds the item limit`);
  }
  const json = JSON.stringify(archive, null, 2);
  checkJsonSize(json);
  zip.file('revise-vault.json', json);

  const docsFolder = zip.folder('documents');
  if (docsFolder) {
    const usedStems = new Set<string>();
    for (const doc of vault.documents) {
      const stem = availableStem(sanitizeFilename(doc.slug || doc.id), doc.id, (s) => usedStems.has(s));
      usedStems.add(stem);
      docsFolder.file(`${stem}.md`, serializeFrontmatterDocument(doc.metadata, doc.body));
      if (doc.bibtex.trim()) {
        docsFolder.file(`${stem}.bib`, doc.bibtex.trim() + '\n');
      }
    }
  }

  const bytes = await zip.generateAsync({ type: 'uint8array' });
  if (bytes.byteLength > MAX_VAULT_ZIP_BYTES) throw new Error('Revise vault ZIP exceeds the size limit');
  const dateStamp = new Date().toISOString().slice(0, 10);
  return {
    bytes,
    filename: `revise-vault-${dateStamp}.zip`,
  };
}

export async function parseVaultBackup(fileBytes: Uint8Array | string): Promise<ReviseVaultArchive> {
  let json: string;
  if (typeof fileBytes === 'string') {
    json = fileBytes;
  } else if (fileBytes[0] === 0x50 && fileBytes[1] === 0x4b) {
    try {
      checkZipDirectory(fileBytes);
      const zip = await JSZip.loadAsync(fileBytes);
      const entry = zip.file('revise-vault.json');
      if (!entry) throw new Error('Missing revise-vault.json');
      json = await readVaultJson(entry);
    } catch (error) {
      throw new Error(`Invalid Revise vault backup ZIP: ${error instanceof Error ? error.message : 'read failed'}`, { cause: error });
    }
  } else {
    if (fileBytes.byteLength > MAX_VAULT_JSON_BYTES) throw new Error('Revise vault JSON exceeds the size limit');
    json = new TextDecoder().decode(fileBytes);
  }
  checkJsonSize(json);

  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('Invalid JSON in Revise vault backup');
  }
  return validateVault(raw);
}

function checkJsonSize(json: string): void {
  // A UTF-16 code unit contributes at most three bytes to the UTF-8 JSON payload.
  if (json.length > MAX_VAULT_JSON_BYTES ||
    (json.length > MAX_VAULT_JSON_BYTES / 3 && new Blob([json]).size > MAX_VAULT_JSON_BYTES)) {
    throw new Error('Revise vault JSON exceeds the size limit');
  }
}

function validateVault(raw: unknown): ReviseVaultArchive {
  if (!isRecord(raw) || (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) ||
    (raw.exportedAt !== undefined && (typeof raw.exportedAt !== 'string' || !Number.isFinite(Date.parse(raw.exportedAt))))) {
    throw new Error('Invalid Revise vault backup header');
  }
  return {
    schemaVersion: 1,
    exportedAt: raw.exportedAt ?? new Date().toISOString(),
    documents: validateEntries(raw.documents, 'documents', isPaperDocument).map(normalizeDocumentTimes),
    snapshots: validateEntries(raw.snapshots === undefined ? [] : raw.snapshots, 'snapshots', isSnapshot)
      .map((snapshot) => ({ ...snapshot, timestamp: revisionTime(snapshot.timestamp) })),
    assets: validateEntries(raw.assets === undefined ? [] : raw.assets, 'assets', isAsset)
      .map((asset) => ({ ...asset, createdAt: revisionTime(asset.createdAt) })),
  };
}

function validateEntries<T extends { id: string }>(
  entries: unknown,
  name: keyof typeof MAX_ENTRIES,
  isValid: (entry: unknown) => entry is T,
): T[] {
  if (!Array.isArray(entries)) throw new Error(`Invalid Revise vault backup: ${name} must be an array`);
  if (entries.length > MAX_ENTRIES[name]) throw new Error(`Revise vault ${name} exceeds the item limit`);
  const ids = new Set<string>();
  return entries.map((entry: unknown, index) => {
    if (!isValid(entry)) throw new Error(`Invalid Revise vault backup: malformed ${name}[${index}]`);
    if (ids.has(entry.id)) throw new Error(`Invalid Revise vault backup: duplicate ID in ${name}`);
    ids.add(entry.id);
    return entry;
  });
}

// Revise exports single-volume, standard ZIP files. Verify the central directory
// before JSZip builds an in-memory object for every member.
function checkZipDirectory(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_VAULT_ZIP_BYTES) throw new Error('ZIP exceeds the size limit');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minimum = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let end = view.byteLength - 22; end >= minimum; end--) {
    if (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== view.byteLength) continue;
    const count = view.getUint16(end + 10, true);
    const length = view.getUint32(end + 12, true);
    const start = view.getUint32(end + 16, true);
    if (count > MAX_ZIP_ENTRIES) throw new Error('ZIP exceeds the file count limit');
    if (view.getUint32(end + 4, true) !== 0 || view.getUint16(end + 8, true) !== count ||
      start + length !== end) break;
    let offset = start;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) {
        throw new Error('Invalid ZIP directory');
      }
      offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) +
        view.getUint16(offset + 32, true);
    }
    if (offset === end) return;
    break;
  }
  throw new Error('Invalid ZIP directory');
}

function readVaultJson(entry: JSZip.JSZipObject): Promise<string> {
  // JSZip exposes internalStream on ZIP entries, but its TypeScript declaration omits it.
  const stream = (entry as JSZip.JSZipObject & {
    internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
  }).internalStream('uint8array');
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    const parts: string[] = [];
    let size = 0;
    stream.on('data', (bytes) => {
      size += bytes.byteLength;
      if (size > MAX_VAULT_JSON_BYTES) {
        stream.pause();
        parts.length = 0;
        reject(new Error('Revise vault JSON exceeds the size limit'));
      } else {
        parts.push(decoder.decode(bytes, { stream: true }));
      }
    });
    stream.on('error', reject);
    stream.on('end', () => {
      parts.push(decoder.decode());
      resolve(parts.join(''));
    });
    stream.resume();
  });
}

function isSnapshot(value: unknown): value is DocumentSnapshot {
  return isRecord(value) && isDocumentId(value.id) && isDocumentId(value.documentId) &&
    typeof value.label === 'string' &&
    ['auto', 'manual', 'pre-restore', 'pre-import'].some((reason) => reason === value.reason) &&
    Number.isFinite(value.timestamp) && isPaperMetadata(value.metadata) &&
    typeof value.body === 'string' && typeof value.bibtex === 'string' &&
    typeof value.wordCount === 'number' && Number.isSafeInteger(value.wordCount) && value.wordCount >= 0;
}

function isAsset(value: unknown): value is LocalAsset {
  return isRecord(value) && isDocumentId(value.id) && isDocumentId(value.documentId) &&
    typeof value.filename === 'string' && value.filename.startsWith('figures/') && value.filename.split('/').every((segment) =>
      segment.trim() && segment !== '.' && segment !== '..' && !/[\\:\u0000-\u001f]/.test(segment)) &&
    typeof value.mimeType === 'string' && value.mimeType.length > 0 &&
    typeof value.dataUrl === 'string' && /^data:[^,]*;base64,[A-Za-z0-9+/]*={0,2}$/i.test(value.dataUrl) &&
    typeof value.sizeBytes === 'number' && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes >= 0 &&
    Number.isFinite(value.createdAt);
}
