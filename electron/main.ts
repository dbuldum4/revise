import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';

interface DesktopConfig {
  connectedFolderPath?: string;
}

const isDev = process.env.VITE_ELECTRON === 'true' && !app.isPackaged;
let mainWindow: BrowserWindow | null = null;

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'revise-desktop-config.json');
}

function readConfig(): DesktopConfig {
  try {
    const p = getConfigPath();
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, 'utf8')) as DesktopConfig;
  } catch {
    return {};
  }
}

function writeConfig(cfg: DesktopConfig): void {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch {
    // Non-fatal
  }
}

function resolveSafeInsideFolder(baseFolder: string, relativePath: string): string {
  const normalizedBase = path.resolve(baseFolder);
  const target = path.resolve(normalizedBase, relativePath);
  if (target !== normalizedBase && !target.startsWith(normalizedBase + path.sep)) {
    throw new Error('Blocked path outside connected Revise folder');
  }
  return target;
}

function sendMenuAction(action: string): void {
  mainWindow?.webContents.send('revise:menu-action', action);
}

function buildAppMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                label: 'Local Storage & Privacy…',
                click: () => sendMenuAction('open-storage'),
              },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'New Document',
          accelerator: 'CmdOrCtrl+N',
          click: () => sendMenuAction('new-document'),
        },
        {
          label: 'Open Markdown File…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('import-markdown'),
        },
        { type: 'separator' },
        {
          label: 'Document Details & BibTeX…',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => sendMenuAction('open-details'),
        },
        {
          label: 'Export LaTeX / Markdown…',
          accelerator: 'CmdOrCtrl+E',
          click: () => sendMenuAction('open-export'),
        },
        {
          label: 'Print / Save as PDF…',
          accelerator: 'CmdOrCtrl+P',
          click: () => sendMenuAction('print-pdf'),
        },
        { type: 'separator' },
        {
          label: 'Local Storage & Backups…',
          click: () => sendMenuAction('open-storage'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Write',
          accelerator: 'CmdOrCtrl+1',
          click: () => sendMenuAction('mode-write'),
        },
        {
          label: 'Typeset Preview',
          accelerator: 'CmdOrCtrl+2',
          click: () => sendMenuAction('mode-preview'),
        },
        { type: 'separator' },
        {
          label: 'Command Palette…',
          accelerator: 'CmdOrCtrl+K',
          click: () => sendMenuAction('open-palette'),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function enforceZeroCloudNetworkPolicy(): void {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const allowedLocal =
      url.startsWith('file://') ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('devtools://') ||
      (isDev &&
        (url.startsWith('http://localhost:5173') ||
          url.startsWith('ws://localhost:5173') ||
          url.startsWith('http://127.0.0.1:5173')));

    callback({ cancel: !allowedLocal });
  });
}

function createWindow(): void {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 680,
    minHeight: 520,
    title: 'Revise',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff',
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 16 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  if (isDev) {
    void mainWindow.loadURL('http://localhost:5173');
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('revise:select-folder', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Local Revise Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const folderPath = res.filePaths[0];
    writeConfig({ connectedFolderPath: folderPath });
    return { path: folderPath, name: path.basename(folderPath) };
  });

  ipcMain.handle('revise:get-connected-folder', async () => {
    const cfg = readConfig();
    if (cfg.connectedFolderPath && fs.existsSync(cfg.connectedFolderPath)) {
      return {
        path: cfg.connectedFolderPath,
        name: path.basename(cfg.connectedFolderPath),
      };
    }
    return null;
  });

  ipcMain.handle('revise:disconnect-folder', async () => {
    writeConfig({});
  });

  ipcMain.handle(
    'revise:write-folder-file',
    async (_event, relativePath: string, content: string | Uint8Array) => {
      const cfg = readConfig();
      if (!cfg.connectedFolderPath) throw new Error('No folder connected');
      const fullPath = resolveSafeInsideFolder(cfg.connectedFolderPath, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      if (typeof content === 'string') {
        fs.writeFileSync(fullPath, content, 'utf8');
      } else {
        fs.writeFileSync(fullPath, Buffer.from(content));
      }
    },
  );

  ipcMain.handle('revise:read-folder-files', async () => {
    const cfg = readConfig();
    if (!cfg.connectedFolderPath || !fs.existsSync(cfg.connectedFolderPath)) return [];
    const entries = fs.readdirSync(cfg.connectedFolderPath, { withFileTypes: true });
    const results: Array<{ relativePath: string; content: string; updatedAt: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith('.md') && !entry.name.endsWith('.bib')) continue;
      const fullPath = path.join(cfg.connectedFolderPath, entry.name);
      const stat = fs.statSync(fullPath);
      results.push({
        relativePath: entry.name,
        content: fs.readFileSync(fullPath, 'utf8'),
        updatedAt: stat.mtimeMs,
      });
    }
    return results;
  });

  ipcMain.handle(
    'revise:save-file-dialog',
    async (
      _event,
      options: {
        defaultName: string;
        filters?: Array<{ name: string; extensions: string[] }>;
        content: string | Uint8Array;
      },
    ) => {
      if (!mainWindow) return { saved: false };
      const res = await dialog.showSaveDialog(mainWindow, {
        defaultPath: options.defaultName,
        filters: options.filters,
      });
      if (res.canceled || !res.filePath) return { saved: false };
      if (typeof options.content === 'string') {
        fs.writeFileSync(res.filePath, options.content, 'utf8');
      } else {
        fs.writeFileSync(res.filePath, Buffer.from(options.content));
      }
      return { saved: true, filePath: res.filePath };
    },
  );

  ipcMain.handle(
    'revise:open-file-dialog',
    async (
      _event,
      options?: { filters?: Array<{ name: string; extensions: string[] }> },
    ) => {
      if (!mainWindow) return null;
      const res = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile'],
        filters: options?.filters,
      });
      if (res.canceled || res.filePaths.length === 0) return null;
      const filePath = res.filePaths[0];
      return {
        name: path.basename(filePath),
        content: fs.readFileSync(filePath, 'utf8'),
        filePath,
      };
    },
  );

  ipcMain.handle('revise:print-to-pdf', async (_event, defaultName: string) => {
    if (!mainWindow) return { saved: false };
    const saveRes = await dialog.showSaveDialog(mainWindow, {
      defaultPath: defaultName,
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) return { saved: false };
    const pdfBytes = await mainWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { top: 0.55, bottom: 0.55, left: 0.55, right: 0.55 },
    });
    fs.writeFileSync(saveRes.filePath, pdfBytes);
    return { saved: true, filePath: saveRes.filePath };
  });
}

app.whenReady().then(() => {
  enforceZeroCloudNetworkPolicy();
  registerIpcHandlers();
  buildAppMenu();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
