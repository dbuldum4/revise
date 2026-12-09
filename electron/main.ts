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
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

interface DesktopConfig {
  connectedFolderPath?: string;
}

const isDev = process.env.VITE_ELECTRON === 'true' && !app.isPackaged;
const devUrl = 'http://localhost:5173/';
const indexFile = path.join(__dirname, '..', 'dist', 'index.html');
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
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileAtomically(getConfigPath(), JSON.stringify(cfg, null, 2));
}

function writeFileAtomically(target: string, content: string | Uint8Array): void {
  const temp = path.join(path.dirname(target), `.revise-${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function resolveSafeInsideFolder(baseFolder: string, relativePath: string): string {
  const blocked = new Error('Blocked unsafe path in connected Revise folder');
  const segments = relativePath.split(/[\\/]/);
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' ||
    /[:\0]/.test(segment) || (process.platform === 'win32' && /[. ]$/.test(segment)))) {
    throw blocked;
  }
  const base = fs.realpathSync(baseFolder);
  let current = base;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) continue;
    if (index === segments.length - 1 && stat.isSymbolicLink()) throw blocked;
    current = fs.realpathSync(current);
    const relative = path.relative(base, current);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw blocked;
    }
  }
  return current;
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

export function isAllowedRequest(rawUrl: string, dev: boolean): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === 'file:') return url.hostname === '';
    if (['data:', 'blob:', 'devtools:'].includes(url.protocol)) return true;
    return dev && ['http:', 'ws:'].includes(url.protocol) &&
      ['localhost', '127.0.0.1'].includes(url.hostname) && url.port === '5173' &&
      !url.username && !url.password;
  } catch {
    return false;
  }
}

function enforceZeroCloudNetworkPolicy(): void {
  session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !isAllowedRequest(url, isDev) });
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

  const appUrl = isDev ? devUrl : pathToFileURL(indexFile).href;
  const guardNavigation = (event: { preventDefault(): void }, url: string) => {
    if (url.split('#', 1)[0] !== appUrl) event.preventDefault();
  };
  mainWindow.webContents.on('will-navigate', guardNavigation);
  mainWindow.webContents.on('will-redirect', guardNavigation);

  if (isDev) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(indexFile);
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
      writeFileAtomically(resolveSafeInsideFolder(cfg.connectedFolderPath, relativePath), content);
    },
  );

  ipcMain.handle('revise:delete-folder-file', async (_event, relativePath: string) => {
    const cfg = readConfig();
    if (!cfg.connectedFolderPath) throw new Error('No folder connected');
    const target = resolveSafeInsideFolder(cfg.connectedFolderPath, relativePath);
    try {
      fs.unlinkSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  });

  ipcMain.handle('revise:read-folder-files', () => readFolderFiles(false));
  ipcMain.handle('revise:read-folder-assets', () => readFolderFiles(true));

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

function readFolderFiles(figures: boolean) {
  const base = readConfig().connectedFolderPath;
  if (!base) return [];
  let names: string[];
  try {
    names = fs.readdirSync(figures ? resolveSafeInsideFolder(base, 'figures') : fs.realpathSync(base));
  } catch (error) {
    if (figures && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (figures && (error as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
    throw error;
  }

  return names.filter((name) => figures || /\.(md|bib)$/i.test(name)).map((name) => {
    const relativePath = figures ? `figures/${name}` : name;
    try {
      const target = resolveSafeInsideFolder(base, relativePath);
      const stat = fs.statSync(target);
      if (!stat.isFile()) return { relativePath, content: '', updatedAt: 0, unreadable: true };
      return {
        relativePath,
        content: fs.readFileSync(target, figures ? 'base64' : 'utf8'),
        updatedAt: stat.mtimeMs,
      };
    } catch {
      return { relativePath, content: '', updatedAt: 0, unreadable: true };
    }
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow && app.isReady()) createWindow();
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });

  void app.whenReady().then(() => {
    enforceZeroCloudNetworkPolicy();
    registerIpcHandlers();
    buildAppMenu();
    if (!mainWindow) createWindow();
    app.on('activate', () => {
      if (!mainWindow) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
