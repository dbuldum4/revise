import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('reviseDesktop', {
  platform: process.platform,
  isElectron: true as const,
  selectFolder: () => ipcRenderer.invoke('revise:select-folder'),
  getConnectedFolder: () => ipcRenderer.invoke('revise:get-connected-folder'),
  disconnectFolder: () => ipcRenderer.invoke('revise:disconnect-folder'),
  writeFolderFile: (relativePath: string, content: string | Uint8Array) =>
    ipcRenderer.invoke('revise:write-folder-file', relativePath, content),
  deleteFolderFile: (relativePath: string) => ipcRenderer.invoke('revise:delete-folder-file', relativePath),
  readFolderFiles: () => ipcRenderer.invoke('revise:read-folder-files'),
  readFolderAssets: () => ipcRenderer.invoke('revise:read-folder-assets'),
  saveFileDialog: (options: {
    defaultName: string;
    filters?: Array<{ name: string; extensions: string[] }>;
    content: string | Uint8Array;
  }) => ipcRenderer.invoke('revise:save-file-dialog', options),
  openFileDialog: (options?: {
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => ipcRenderer.invoke('revise:open-file-dialog', options),
  printToPdf: (defaultName: string) => ipcRenderer.invoke('revise:print-to-pdf', defaultName),
  nativeEdit: (command: 'undo' | 'redo' | 'selectAll') =>
    ipcRenderer.invoke('revise:native-edit', command),
  onMenuAction: (callback: (action: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: string) => callback(action);
    ipcRenderer.on('revise:menu-action', listener);
    return () => {
      ipcRenderer.removeListener('revise:menu-action', listener);
    };
  },
});
