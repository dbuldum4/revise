import type { AppPreferences, PaperDocument } from '../../types/document';

const WAL_PREFIX = 'revise:wal:doc:';
const DOC_INDEX_KEY = 'revise:wal:index';
const PREFS_KEY = 'revise:prefs:v1';

export function isLocalStorageAvailable(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const probe = '__revise_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

export const recoveryMirror = {
  writeDocumentSync(doc: PaperDocument): boolean {
    if (!isLocalStorageAvailable()) return false;
    try {
      localStorage.setItem(`${WAL_PREFIX}${doc.id}`, JSON.stringify(doc));
      const ids = this.listIds();
      if (!ids.includes(doc.id)) {
        ids.push(doc.id);
        localStorage.setItem(DOC_INDEX_KEY, JSON.stringify(ids));
      }
      return true;
    } catch {
      return false;
    }
  },

  deleteDocumentSync(docId: string): void {
    if (!isLocalStorageAvailable()) return;
    try {
      localStorage.removeItem(`${WAL_PREFIX}${docId}`);
      const ids = this.listIds().filter((id) => id !== docId);
      localStorage.setItem(DOC_INDEX_KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage errors
    }
  },

  listIds(): string[] {
    if (!isLocalStorageAvailable()) return [];
    try {
      const raw = localStorage.getItem(DOC_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },

  readAllDocuments(): PaperDocument[] {
    if (!isLocalStorageAvailable()) return [];
    const docs: PaperDocument[] = [];
    for (const id of this.listIds()) {
      try {
        const raw = localStorage.getItem(`${WAL_PREFIX}${id}`);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as PaperDocument;
        if (parsed && parsed.id && parsed.metadata) {
          docs.push(parsed);
        }
      } catch {
        // Ignore corrupted entry
      }
    }
    return docs.sort((a, b) => b.updatedAt - a.updatedAt);
  },

  readPreferences(): AppPreferences | undefined {
    if (!isLocalStorageAvailable()) return undefined;
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? (JSON.parse(raw) as AppPreferences) : undefined;
    } catch {
      return undefined;
    }
  },

  writePreferences(prefs: AppPreferences): void {
    if (!isLocalStorageAvailable()) return;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore quota issues
    }
  },
};
