import type { AppPreferences, PaperDocument } from '../../types/document';
import { isPaperDocument, normalizeDocumentTimes, revisionTime } from './opfs';

const WAL_PREFIX = 'revise:wal:doc:';
const DELETED_PREFIX = 'revise:wal:deleted:';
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
      if (this.isDeleted(doc.id)) return false;
      const normalized = normalizeDocumentTimes(doc);
      if ((this.readDocument(doc.id)?.updatedAt ?? -Infinity) > normalized.updatedAt) return false;
      localStorage.setItem(key, JSON.stringify(normalized));
      return true;
    } catch {
      return false;
    }
  },

  deleteDocumentSync(docId: string): boolean {
    try {
      localStorage.setItem(`${DELETED_PREFIX}${docId}`, '1');
      localStorage.removeItem(`${WAL_PREFIX}${docId}`);
      return true;
    } catch {
      return false;
    }
  },

  isDeleted(id: string): boolean {
    try {
      return localStorage.getItem(`${DELETED_PREFIX}${id}`) !== null;
    } catch {
      return false;
    }
  },

  clearDeletion(id: string): void {
    try {
      if (!this.isDeleted(id)) return;
      localStorage.removeItem(`${WAL_PREFIX}${id}`);
      localStorage.removeItem(`${DELETED_PREFIX}${id}`);
    } catch {
      // IndexedDB is authoritative for restores.
    }
  },

  listIds(onError?: () => void): string[] {
    try {
      const ids: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(WAL_PREFIX)) {
          const id = key.slice(WAL_PREFIX.length);
          if (!this.isDeleted(id)) ids.push(id);
        }
      }
      return ids;
    } catch {
      onError?.();
      return [];
    }
  },

  readDocument(id: string, onError?: () => void): PaperDocument | undefined {
    try {
      if (this.isDeleted(id)) return;
      const raw = localStorage.getItem(`${WAL_PREFIX}${id}`);
      const parsed: unknown = raw ? JSON.parse(raw) : undefined;
      if (isPaperDocument(parsed) && parsed.id === id) return normalizeDocumentTimes(parsed);
      if (raw !== null) onError?.();
    } catch {
      onError?.();
    }
  },

  readAllDocuments(onError?: () => void): PaperDocument[] {
    return this.listIds(onError).map((id) => this.readDocument(id, onError))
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
      if (revisionTime(this.readPreferences()?.updatedAt ?? 0) > revisionTime(prefs.updatedAt ?? 0)) return;
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore quota issues
    }
  },
};
