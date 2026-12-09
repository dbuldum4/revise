import type { AppPreferences, PaperDocument } from '../../types/document';
import { isPaperDocument } from './opfs';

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
    const key = `${WAL_PREFIX}${doc.id}`;
    try {
      const previous = localStorage.getItem(key);
      if ((this.readDocument(doc.id)?.updatedAt ?? -Infinity) > doc.updatedAt) return true;
      const ids = readIndex();
      const serialized = JSON.stringify(doc);
      localStorage.setItem(key, serialized);
      try {
        if (!ids.includes(doc.id)) {
          localStorage.setItem(DOC_INDEX_KEY, JSON.stringify([...ids, doc.id]));
        }
      } catch {
        // Avoid consuming quota on an incomplete entry. Keep a concurrent tab's replacement.
        if (localStorage.getItem(key) === serialized) {
          if (previous === null) localStorage.removeItem(key);
          else localStorage.setItem(key, previous);
        }
        return false;
      }
      return true;
    } catch {
      return false;
    }
  },

  deleteDocumentSync(docId: string): void {
    try {
      localStorage.removeItem(`${WAL_PREFIX}${docId}`);
      const ids = readIndex().filter((id) => id !== docId);
      localStorage.setItem(DOC_INDEX_KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage errors
    }
  },

  listIds(): string[] {
    try {
      const ids = new Set(readIndex());
      // Two tabs can update the index concurrently. The individual entries remain recoverable.
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(WAL_PREFIX)) ids.add(key.slice(WAL_PREFIX.length));
      }
      return [...ids].filter((id) => localStorage.getItem(`${WAL_PREFIX}${id}`) !== null);
    } catch {
      return [];
    }
  },

  readDocument(id: string): PaperDocument | undefined {
    try {
      const raw = localStorage.getItem(`${WAL_PREFIX}${id}`);
      const parsed: unknown = raw ? JSON.parse(raw) : undefined;
      if (isPaperDocument(parsed) && parsed.id === id) return parsed;
    } catch {
      // A corrupt entry does not affect other papers.
    }
  },

  readAllDocuments(): PaperDocument[] {
    return this.listIds().map((id) => this.readDocument(id))
      .filter((doc): doc is PaperDocument => doc !== undefined)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },

  readPreferences(): AppPreferences | undefined {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? (JSON.parse(raw) as AppPreferences) : undefined;
    } catch {
      return undefined;
    }
  },

  writePreferences(prefs: AppPreferences): void {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore quota issues
    }
  },
};

function readIndex(): string[] {
  const raw = localStorage.getItem(DOC_INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
