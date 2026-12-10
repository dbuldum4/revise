// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAppMenuTemplate, isAllowedRequest, resolveSafeInsideFolder } from '../electron/main';

const desktop = vi.hoisted(() => ({
  configDirectory: '',
  frame: { url: '' },
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  navigation: new Map<string, (event: unknown) => void>(),
}));

const webContents = vi.hoisted(() => ({
  mainFrame: desktop.frame,
  setWindowOpenHandler: vi.fn(),
  send: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  selectAll: vi.fn(),
  on: (name: string, callback: (event: unknown) => void) => desktop.navigation.set(name, callback),
}));

vi.mock('electron', () => ({
  app: {
    isPackaged: true, requestSingleInstanceLock: () => true, quit: vi.fn(),
    whenReady: async () => {}, on: vi.fn(), getPath: () => desktop.configDirectory,
  },
  BrowserWindow: function () {
    return {
      webContents, on: vi.fn(),
      loadFile: async (index: string) => { desktop.frame.url = pathToFileURL(index).href; },
    };
  },
  dialog: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => desktop.handlers.set(name, handler) },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
  nativeTheme: {},
  session: { defaultSession: { webRequest: { onBeforeRequest: vi.fn() } } },
  shell: {},
}));

describe('Electron connected-folder confinement', () => {
  let temp: string;
  let base: string;

  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'revise-confinement-'));
    base = fs.mkdirSync(path.join(temp, 'base'), { recursive: true })!;
  });

  afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

  it('resolves files through real in-folder ancestors and accepts a new nested file', () => {
    const figures = path.join(base, 'figures');
    fs.mkdirSync(figures);
    fs.symlinkSync(figures, path.join(base, 'linked-figures'), 'junction');
    const alias = path.join(temp, 'alias');
    fs.symlinkSync(base, alias, 'junction');
    expect(resolveSafeInsideFolder(alias, 'linked-figures/nested/new.png'))
      .toBe(path.join(fs.realpathSync(figures), 'nested', 'new.png'));
  });

  it('blocks external directory symlinks, terminal symlinks and invalid paths', () => {
    const sibling = path.join(temp, 'base-sibling');
    fs.mkdirSync(sibling);
    fs.symlinkSync(sibling, path.join(base, 'outside'), 'junction');
    fs.symlinkSync(path.join(base, 'target.md'), path.join(base, 'document.md'), 'file');
    for (const entry of ['outside/new.md', 'document.md', '../escaped.md', '/absolute.md', '']) {
      expect(() => resolveSafeInsideFolder(base, entry)).toThrow('Blocked unsafe path');
    }
  });
});

describe('Electron network policy', () => {
  it('allows local app data and the exact development endpoints', () => {
    const distribution = path.resolve('test-dist');
    const asset = pathToFileURL(path.join(distribution, 'assets', 'app.js')).href;
    expect(isAllowedRequest(asset, false, distribution)).toBe(true);
    expect(isAllowedRequest(pathToFileURL(path.join(distribution, '..', 'other.html')).href, false, distribution)).toBe(false);
    expect(isAllowedRequest('data:image/png;base64,AQ==', false)).toBe(true);
    expect(isAllowedRequest('http://localhost:5173/src/index.ts', true)).toBe(true);
    expect(isAllowedRequest('ws://127.0.0.1:5173/', true)).toBe(true);
  });

  it('rejects remote traffic and invalid development origins', () => {
    for (const url of ['http://sub.localhost:5173', 'http://localhost:51730/',
      'http://example.invalid:5173/', 'https://localhost:5173/', 'http://localhost:5173@invalid.example/',
      'file://remote-host/app/index.html', 'not-a-url']) {
      expect(isAllowedRequest(url, true), url).toBe(false);
    }
    expect(isAllowedRequest('http://localhost:5173/', false)).toBe(false);
  });
});

describe('Electron storage IPC', () => {
  let base: string;
  const invoke = async (channel: string, ...args: unknown[]) => desktop.handlers.get(`revise:${channel}`)!(
    { sender: webContents, senderFrame: desktop.frame }, ...args,
  );

  beforeEach(() => {
    desktop.configDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'revise-test-ipc-'));
    base = fs.mkdirSync(path.join(desktop.configDirectory, 'papers'), { recursive: true })!;
    fs.writeFileSync(path.join(desktop.configDirectory, 'revise-desktop-config.json'), JSON.stringify({ connectedFolderPath: base }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(desktop.configDirectory, { recursive: true, force: true });
  });

  it('replaces files atomically, preserves the original if rename fails, and deletes via IPC', async () => {
    const target = path.join(base, 'example.md');
    await invoke('write-folder-file', 'example.md', 'Before');
    const rename = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Rename failed'); });
    await expect(invoke('write-folder-file', 'example.md', 'After')).rejects.toThrow('Rename failed');
    expect(fs.readFileSync(target, 'utf8')).toBe('Before');
    expect(fs.readdirSync(base)).toEqual(['example.md']);
    rename.mockRestore();
    await invoke('write-folder-file', 'example.md', 'After');
    expect(fs.readFileSync(target, 'utf8')).toBe('After');
    await invoke('delete-folder-file', 'example.md');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('reports oversize and hardlinked files as unreadable while preserving ordinary files', async () => {
    const fixture = path.join(desktop.configDirectory, 'fixture.txt');
    fs.writeFileSync(fixture, 'Fixture');
    fs.linkSync(fixture, path.join(base, 'linked.md'));
    fs.writeFileSync(path.join(base, 'ok.MD'), 'A normal paper');
    const oversize = path.join(base, 'oversize.md');
    fs.closeSync(fs.openSync(oversize, 'w'));
    fs.truncateSync(oversize, 8 * 1024 * 1024 + 1);

    const result = await invoke('read-folder-files');

    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ relativePath: 'ok.MD', content: 'A normal paper' }),
      { relativePath: 'linked.md', content: '', updatedAt: 0, unreadable: true },
      { relativePath: 'oversize.md', content: '', updatedAt: 0, unreadable: true },
    ]));
    await expect(invoke('delete-folder-file', 'linked.md')).rejects.toThrow('Blocked unsafe path');
    expect(fs.readFileSync(fixture, 'utf8')).toBe('Fixture');
  });

  it('rejects subframe IPC and disallows subframe or unexpected top-level navigation', () => {
    const handler = desktop.handlers.get('revise:read-folder-files')!;
    expect(() => handler({ sender: webContents, senderFrame: { url: desktop.frame.url } })).toThrow('outside the Revise application frame');
    const navigation = desktop.navigation.get('will-frame-navigate')!;
    const preventDefault = vi.fn();
    navigation({ preventDefault, isMainFrame: true, url: desktop.frame.url });
    expect(preventDefault).not.toHaveBeenCalled();
    navigation({ preventDefault, isMainFrame: false, url: desktop.frame.url });
    navigation({ preventDefault, isMainFrame: true, url: 'about:blank' });
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });

  it('routes menu undo/redo/selectAll/find/format through IPC and avoids stealing Cmd+M', async () => {
    const macMenu = buildAppMenuTemplate(true);
    const editSubmenu = macMenu.find((item) => item.label === 'Edit')?.submenu as Array<{ label?: string; role?: string; accelerator?: string; click?: () => void }>;
    const formatSubmenu = macMenu.find((item) => item.label === 'Format')?.submenu as Array<{ label?: string; accelerator?: string; click?: () => void }>;
    const windowSubmenu = macMenu.find((item) => item.label === 'Window')?.submenu as Array<{ label?: string; role?: string; accelerator?: string }>;
    const viewSubmenu = macMenu.find((item) => item.label === 'View')?.submenu as Array<{ label?: string; accelerator?: string }>;
    const fileSubmenu = macMenu.find((item) => item.label === 'File')?.submenu as Array<{ label?: string; accelerator?: string }>;

    // Must not use native undo/redo/selectAll roles that bypass CodeMirror 6
    expect(editSubmenu.some((item) => item.role === 'undo' || item.role === 'redo' || item.role === 'selectAll')).toBe(false);
    expect(editSubmenu.find((item) => item.label === 'Undo')?.accelerator).toBe('CmdOrCtrl+Z');
    expect(editSubmenu.find((item) => item.label === 'Redo')?.accelerator).toBe('Cmd+Shift+Z');
    expect(editSubmenu.find((item) => item.label === 'Select All')?.accelerator).toBe('CmdOrCtrl+A');
    expect(editSubmenu.find((item) => item.label === 'Find…')?.accelerator).toBe('CmdOrCtrl+F');

    // Window menu must not claim Cmd+M via role: 'minimize' so inline math works
    expect(windowSubmenu.some((item) => item.role === 'minimize')).toBe(false);
    expect(formatSubmenu.find((item) => item.accelerator === 'CmdOrCtrl+M')?.label).toContain('Inline Math');
    expect(formatSubmenu.find((item) => item.accelerator === 'CmdOrCtrl+Shift+M')?.label).toContain('Display Equation');
    expect(fileSubmenu.find((item) => item.accelerator === 'CmdOrCtrl+S')?.label).toBe('Save Locally');
    expect(viewSubmenu.find((item) => item.accelerator === 'CmdOrCtrl+Shift+P')?.label).toBe('Toggle Typeset Preview');
    expect(viewSubmenu.find((item) => item.accelerator === 'CmdOrCtrl+\\')?.label).toBe('Toggle Raw Markdown');

    // Clicking Edit -> Undo sends IPC menu action and native-edit IPC forwards allowed commands only
    webContents.send.mockClear();
    editSubmenu.find((item) => item.label === 'Undo')?.click?.();
    expect(webContents.send).toHaveBeenCalledWith('revise:menu-action', 'edit-undo');

    await invoke('native-edit', 'undo');
    await invoke('native-edit', 'redo');
    await invoke('native-edit', 'selectAll');
    await invoke('native-edit', 'unknown');
    expect(webContents.undo).toHaveBeenCalledOnce();
    expect(webContents.redo).toHaveBeenCalledOnce();
    expect(webContents.selectAll).toHaveBeenCalledOnce();
  });
});
