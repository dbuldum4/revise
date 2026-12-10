export type ColorScheme = 'system' | 'light' | 'dark';

export type ViewMode = 'write' | 'preview';

export interface Author {
  name: string;
  affiliation: string;
  email?: string;
  equalContribution?: boolean;
  corresponding?: boolean;
}

export interface PaperMetadata {
  title: string;
  shortTitle?: string;
  authors: Author[];
  date: string;
  abstract: string;
  keywords: string[];
  bibliographyStyle?: 'authoryear' | 'numeric';
}

export interface PaperDocument {
  id: string;
  slug: string;
  metadata: PaperMetadata;
  body: string;
  bibtex: string;
  createdAt: number;
  updatedAt: number;
}

export interface DocumentSnapshot {
  id: string;
  documentId: string;
  label: string;
  reason: 'auto' | 'manual' | 'pre-restore' | 'pre-import';
  timestamp: number;
  metadata: PaperMetadata;
  body: string;
  bibtex: string;
  wordCount: number;
}

export interface LocalAsset {
  id: string;
  documentId: string;
  filename: string;
  mimeType: string;
  dataUrl: string;
  sizeBytes: number;
  createdAt: number;
}

export interface BibEntry {
  key: string;
  type: string;
  fields: Record<string, string>;
  raw: string;
  authors: string[];
  year: string;
  title: string;
  venue: string;
}

export type LayerStatus = 'ok' | 'saving' | 'degraded' | 'unavailable';

export interface StorageLayerInfo {
  available: boolean;
  status: LayerStatus;
  lastSavedAt?: number;
  detail: string;
}

export interface DiskFolderInfo extends StorageLayerInfo {
  connected: boolean;
  folderName?: string;
  mode: 'electron-fs' | 'web-fsa' | 'none';
}

export interface StorageHealth {
  indexedDb: StorageLayerInfo;
  opfs: StorageLayerInfo;
  recoveryMirror: StorageLayerInfo;
  diskFolder: DiskFolderInfo;
  totalDocuments: number;
  totalSnapshots: number;
  estimatedQuotaBytes?: number;
  estimatedUsageBytes?: number;
}

export interface AppPreferences {
  colorScheme: ColorScheme;
  previewAlwaysLightPaper: boolean;
  previewColumns: 1 | 2;
  fontSizePx: number;
  autoSnapshotMinutes: number;
  lastOpenDocumentId?: string;
  updatedAt?: number;
}

export interface ReviseDesktopAPI {
  platform: string;
  isElectron: true;
  selectFolder: () => Promise<{ path: string; name: string } | null>;
  getConnectedFolder: () => Promise<{ path: string; name: string } | null>;
  disconnectFolder: () => Promise<void>;
  writeFolderFile: (relativePath: string, content: string | Uint8Array) => Promise<void>;
  deleteFolderFile?: (relativePath: string) => Promise<void>;
  readFolderFiles: () => Promise<Array<{
    relativePath: string; content: string; updatedAt: number; unreadable?: boolean;
  }>>;
  readFolderAssets?: ReviseDesktopAPI['readFolderFiles'];
  saveFileDialog: (options: {
    defaultName: string;
    filters?: Array<{ name: string; extensions: string[] }>;
    content: string | Uint8Array;
  }) => Promise<{ saved: boolean; filePath?: string }>;
  openFileDialog: (options?: {
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<{ name: string; content: string; filePath: string } | null>;
  printToPdf: (defaultName: string) => Promise<{ saved: boolean; filePath?: string }>;
  nativeEdit?: (command: 'undo' | 'redo' | 'selectAll') => Promise<void>;
  onMenuAction: (callback: (action: string) => void) => () => void;
}

declare global {
  interface Window {
    reviseDesktop?: ReviseDesktopAPI;
  }
}
