import JSZip from 'jszip';
import type { DocumentSnapshot, LocalAsset, PaperDocument } from '../../types/document';
import { serializeFrontmatterDocument } from '../parser';
import { availableStem, isDocumentId, isPaperDocument, isPaperMetadata, isRecord, sanitizeFilename } from './opfs';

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
  zip.file('revise-vault.json', JSON.stringify(archive, null, 2));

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
      const zip = await JSZip.loadAsync(fileBytes);
      const entry = zip.file('revise-vault.json');
      if (!entry) throw new Error('Missing revise-vault.json');
      json = await entry.async('string');
    } catch (error) {
      throw new Error('Invalid Revise vault backup ZIP', { cause: error });
    }
  } else {
    json = new TextDecoder().decode(fileBytes);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('Invalid JSON in Revise vault backup');
  }
  return validateVault(raw);
}

function validateVault(raw: unknown): ReviseVaultArchive {
  if (!isRecord(raw) || (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) ||
    (raw.exportedAt !== undefined && (typeof raw.exportedAt !== 'string' || !Number.isFinite(Date.parse(raw.exportedAt))))) {
    throw new Error('Invalid Revise vault backup header');
  }
  return {
    schemaVersion: 1,
    exportedAt: raw.exportedAt ?? new Date().toISOString(),
    documents: validateEntries(raw.documents, 'documents', isPaperDocument),
    snapshots: validateEntries(raw.snapshots === undefined ? [] : raw.snapshots, 'snapshots', isSnapshot),
    assets: validateEntries(raw.assets === undefined ? [] : raw.assets, 'assets', isAsset),
  };
}

function validateEntries<T extends { id: string }>(
  entries: unknown,
  name: string,
  isValid: (entry: unknown) => entry is T,
): T[] {
  if (!Array.isArray(entries)) throw new Error(`Invalid Revise vault backup: ${name} must be an array`);
  const ids = new Set<string>();
  return entries.map((entry: unknown, index) => {
    if (!isValid(entry)) throw new Error(`Invalid Revise vault backup: malformed ${name}[${index}]`);
    if (ids.has(entry.id)) throw new Error(`Invalid Revise vault backup: duplicate ID in ${name}`);
    ids.add(entry.id);
    return entry;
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
    typeof value.filename === 'string' && value.filename.split('/').every((segment) =>
      segment.trim() && segment !== '.' && segment !== '..' && !/[\\:\u0000-\u001f]/.test(segment)) &&
    typeof value.mimeType === 'string' && value.mimeType.length > 0 &&
    typeof value.dataUrl === 'string' && /^data:[^,]*;base64,[A-Za-z0-9+/]*={0,2}$/i.test(value.dataUrl) &&
    typeof value.sizeBytes === 'number' && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes >= 0 &&
    Number.isFinite(value.createdAt);
}
