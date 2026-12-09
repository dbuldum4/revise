import JSZip from 'jszip';
import type { DocumentSnapshot, LocalAsset, PaperDocument } from '../../types/document';
import { serializeFrontmatterDocument } from '../parser';
import { sanitizeFilename } from './opfs';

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
    for (const doc of vault.documents) {
      const slug = sanitizeFilename(doc.slug || doc.id);
      docsFolder.file(`${slug}.md`, serializeFrontmatterDocument(doc.metadata, doc.body));
      if (doc.bibtex.trim()) {
        docsFolder.file(`${slug}.bib`, doc.bibtex.trim() + '\n');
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
  if (typeof fileBytes === 'string') {
    const parsed = JSON.parse(fileBytes) as ReviseVaultArchive;
    return validateVault(parsed);
  }

  try {
    const zip = await JSZip.loadAsync(fileBytes);
    const jsonEntry = zip.file('revise-vault.json');
    if (jsonEntry) {
      const parsed = JSON.parse(await jsonEntry.async('string')) as ReviseVaultArchive;
      return validateVault(parsed);
    }
  } catch {
    // Fallback to UTF-8 JSON
  }

  const text = new TextDecoder().decode(fileBytes);
  const parsed = JSON.parse(text) as ReviseVaultArchive;
  return validateVault(parsed);
}

function validateVault(raw: Partial<ReviseVaultArchive>): ReviseVaultArchive {
  if (!raw || !Array.isArray(raw.documents)) {
    throw new Error('Invalid Revise vault backup archive.');
  }
  return {
    schemaVersion: 1,
    exportedAt: raw.exportedAt || new Date().toISOString(),
    documents: raw.documents,
    snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
    assets: Array.isArray(raw.assets) ? raw.assets : [],
  };
}
