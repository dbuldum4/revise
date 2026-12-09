// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isAllowedRequest, resolveSafeInsideFolder } from '../electron/main';

vi.mock('electron', () => ({
  app: { isPackaged: false, requestSingleInstanceLock: () => false, quit: vi.fn() },
  BrowserWindow: vi.fn(),
  dialog: {},
  ipcMain: {},
  Menu: {},
  nativeTheme: {},
  session: {},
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
    expect(isAllowedRequest('file:///app/index.html', false)).toBe(true);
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
