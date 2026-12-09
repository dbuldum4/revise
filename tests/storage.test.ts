import { beforeEach, describe, expect, it } from 'vitest';
import {
  exportVaultZip,
  parseVaultBackup,
  recoveryMirror,
  storageManager,
} from '../src/core/storage';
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
