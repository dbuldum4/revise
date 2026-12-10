import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface DesktopConfig {
  connectedFolderPath?: string;
}

const isDev = process.env.VITE_ELECTRON === 'true' && !app.isPackaged;
const devUrl = 'http://localhost:5173/';
const indexFile = path.join(__dirname, '..', 'dist', 'index.html');
const distDirectory = path.dirname(indexFile);
const appUrl = isDev ? devUrl : pathToFileURL(indexFile).href;
const MAX_FOLDER_ENTRIES = 10_000;
const MAX_FOLDER_BYTES = 128 * 1024 * 1024;
const MAX_PAPER_BYTES = 8 * 1024 * 1024;
const MAX_FIGURE_BYTES = 32 * 1024 * 1024;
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
  if (typeof relativePath !== 'string') throw blocked;
  const segments = relativePath.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' ||
    /[\\:\0]/.test(segment) || (process.platform === 'win32' && /[. ]$/.test(segment)))) {
    throw blocked;
  }
  const base = fs.realpathSync(baseFolder);
  let current = base;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) continue;
    const isTarget = index === segments.length - 1;
    if (isTarget && (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1))) throw blocked;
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

export function buildAppMenuTemplate(isMac = process.platform === 'darwin'): MenuItemConstructorOptions[] {
  return [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              {
                label: 'Local Storage & Privacy…',
                accelerator: 'CmdOrCtrl+,',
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
        {
          label: 'Save Locally',
          accelerator: 'CmdOrCtrl+S',
          click: () => sendMenuAction('save-document'),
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
          ...(isMac ? {} : { accelerator: 'CmdOrCtrl+,' }),
          click: () => sendMenuAction('open-storage'),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        // Route undo, redo, and selectAll through the renderer so CodeMirror 6 handles its own state
        // while native inputs/textareas still fall back to Chromium's webContents commands.
        {
          label: 'Undo',
          accelerator: 'CmdOrCtrl+Z',
          click: () => sendMenuAction('edit-undo'),
        },
        {
          label: 'Redo',
          accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y',
          click: () => sendMenuAction('edit-redo'),
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [{ role: 'pasteAndMatchStyle' as const }] : []),
        { role: 'delete' },
        {
          label: 'Select All',
          accelerator: 'CmdOrCtrl+A',
          click: () => sendMenuAction('edit-select-all'),
        },
        { type: 'separator' },
        {
          label: 'Find…',
          accelerator: 'CmdOrCtrl+F',
          click: () => sendMenuAction('edit-find'),
        },
      ],
    },
    {
      label: 'Format',
      submenu: [
        {
          label: 'Bold',
          accelerator: 'CmdOrCtrl+B',
          click: () => sendMenuAction('format-bold'),
        },
        {
          label: 'Italic',
          accelerator: 'CmdOrCtrl+I',
          click: () => sendMenuAction('format-italic'),
        },
        {
          label: 'Strikethrough',
          accelerator: 'CmdOrCtrl+Shift+X',
          click: () => sendMenuAction('format-strikethrough'),
        },
        {
          label: 'Inline Code',
          accelerator: 'CmdOrCtrl+Shift+E',
          click: () => sendMenuAction('format-code'),
        },
        { type: 'separator' },
        {
          label: 'Inline Math ($…$)',
          accelerator: 'CmdOrCtrl+M',
          click: () => sendMenuAction('format-inline-math'),
        },
        {
          label: 'Display Equation ($$…$$)',
          accelerator: 'CmdOrCtrl+Shift+M',
          click: () => sendMenuAction('format-display-math'),
        },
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
        {
          label: 'Toggle Typeset Preview',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => sendMenuAction('toggle-preview'),
        },
        {
          label: 'Toggle Raw Markdown',
          accelerator: 'CmdOrCtrl+\\',
          click: () => sendMenuAction('toggle-raw'),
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
        // Omit the native Cmd+M minimize accelerator so Cmd+M stays bound to inline math.
        {
          label: 'Minimize',
          click: () => mainWindow?.minimize(),
        },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
  ];
}

function buildAppMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildAppMenuTemplate()));
}

export function isAllowedRequest(rawUrl: string, dev: boolean, directory = distDirectory): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === 'file:') {
      if (dev || url.hostname) return false;
      const relative = path.relative(directory, fileURLToPath(url));
      return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    }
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

  const guardNavigation = (event: { preventDefault(): void; isMainFrame: boolean; url: string }) => {
    if (!event.isMainFrame || !isSameAppPage(event.url)) event.preventDefault();
  };
  mainWindow.webContents.on('will-frame-navigate', guardNavigation);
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

function isSameAppPage(url: string): boolean {
  return url.split('#', 1)[0] === appUrl;
}

function handleFromApp<Args extends unknown[]>(
  channel: string,
  handler: (...args: Args) => unknown,
) {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: Args) => {
    if (event.sender !== mainWindow?.webContents || !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame || !isSameAppPage(event.senderFrame.url)) {
      throw new Error('Blocked IPC request from outside the Revise application frame');
    }
    return handler(...args);
  });
}

function registerIpcHandlers(): void {
  handleFromApp('revise:select-folder', async () => {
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

  handleFromApp('revise:get-connected-folder', async () => {
    const cfg = readConfig();
    if (cfg.connectedFolderPath && fs.existsSync(cfg.connectedFolderPath)) {
      return {
        path: cfg.connectedFolderPath,
        name: path.basename(cfg.connectedFolderPath),
      };
    }
    return null;
  });

  handleFromApp('revise:disconnect-folder', async () => {
    writeConfig({});
  });

  handleFromApp(
    'revise:write-folder-file',
    async (relativePath: string, content: string | Uint8Array) => {
      const cfg = readConfig();
      if (!cfg.connectedFolderPath) throw new Error('No folder connected');
      const text = typeof content === 'string';
      if (!text && !(content instanceof Uint8Array)) throw new Error('Invalid folder file contents');
      if ((text ? Buffer.byteLength(content) : content.byteLength) > (text ? MAX_PAPER_BYTES : MAX_FIGURE_BYTES)) {
        throw new Error('Folder file exceeds the size limit');
      }
      const fullPath = resolveSafeInsideFolder(cfg.connectedFolderPath, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileAtomically(resolveSafeInsideFolder(cfg.connectedFolderPath, relativePath), content);
    },
  );

  handleFromApp('revise:delete-folder-file', async (relativePath: string) => {
    const cfg = readConfig();
    if (!cfg.connectedFolderPath) throw new Error('No folder connected');
    const target = resolveSafeInsideFolder(cfg.connectedFolderPath, relativePath);
    try {
      fs.unlinkSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  });

  handleFromApp('revise:read-folder-files', () => readFolderFiles(false));
  handleFromApp('revise:read-folder-assets', () => readFolderFiles(true));

  handleFromApp(
    'revise:save-file-dialog',
    async (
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

  handleFromApp(
    'revise:open-file-dialog',
    async (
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

  handleFromApp('revise:native-edit', (command: 'undo' | 'redo' | 'selectAll') => {
    if (!mainWindow) return;
    if (command === 'undo') mainWindow.webContents.undo();
    else if (command === 'redo') mainWindow.webContents.redo();
    else if (command === 'selectAll') mainWindow.webContents.selectAll();
  });

  handleFromApp('revise:print-to-pdf', async (defaultName: string) => {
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
  let directory: fs.Dir;
  try {
    directory = fs.opendirSync(figures ? resolveSafeInsideFolder(base, 'figures') : fs.realpathSync(base));
  } catch (error) {
    if (figures && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (figures && (error as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
    throw error;
  }

  const files: Array<{ relativePath: string; content: string; updatedAt: number; unreadable?: boolean }> = [];
  let scanned = 0;
  let remaining = MAX_FOLDER_BYTES;
  try {
    for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      if (++scanned > MAX_FOLDER_ENTRIES) throw new Error('Connected folder exceeds the file count limit');
      if (!figures && !/\.(md|bib)$/i.test(entry.name)) continue;
      const relativePath = figures ? `figures/${entry.name}` : entry.name;
      try {
        const target = resolveSafeInsideFolder(base, relativePath);
        const limit = Math.min(remaining, figures ? MAX_FIGURE_BYTES : MAX_PAPER_BYTES);
        const { bytes, updatedAt } = readBoundedFolderFile(target, limit);
        remaining -= bytes.length;
        files.push({ relativePath, content: bytes.toString(figures ? 'base64' : 'utf8'), updatedAt });
      } catch {
        files.push({ relativePath, content: '', updatedAt: 0, unreadable: true });
      }
    }
    return files;
  } finally {
    directory.closeSync();
  }
}

function readBoundedFolderFile(target: string, limit: number): { bytes: Buffer; updatedAt: number } {
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw new Error('Unsafe or oversized folder file');
    const buffer = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!read) throw new Error('Folder file changed while it was being read');
      offset += read;
    }
    const after = fs.fstatSync(fd);
    if (after.nlink !== 1 || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error('Folder file changed while it was being read');
    }
    return { bytes: buffer, updatedAt: stat.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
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
