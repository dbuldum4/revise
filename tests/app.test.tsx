import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { App } from '../src/App';
import { CommandPalette } from '../src/components/CommandPalette';
import { ExportModal } from '../src/components/ExportModal';
import { parseAcademicMarkdown, parseBibtex, type InlineNode } from '../src/core/parser';
import { createBlankDocument, DEFAULT_PREFERENCES, idbStore, storageManager } from '../src/core/storage';
import * as download from '../src/core/utils/download';
import * as previewModule from '../src/preview/PaperPreview';
import { PaperPreview } from '../src/preview/PaperPreview';
import { PreviewRenderer } from '../src/preview/PreviewRenderer';
import type { DocumentSnapshot, LocalAsset, PaperDocument } from '../src/types/document';

function paper(id: string, title: string, text = 'Draft text.'): PaperDocument {
  const blank = createBlankDocument({ id, slug: id });
  return {
    ...blank,
    body: `# ${title}\n\n${text}\n`,
    bibtex: '@article{body, title={Body Study}, author={Doe, Jane}, year={2024}}',
    metadata: { ...blank.metadata, title, abstract: '', bibliographyStyle: 'numeric' },
  };
}

function snapshot(doc: PaperDocument, label: string): DocumentSnapshot {
  return {
    ...doc,
    id: `snapshot-${doc.id}`,
    documentId: doc.id,
    label,
    reason: 'manual',
    timestamp: doc.updatedAt,
    wordCount: 4,
  };
}

function mockBoot(documents: PaperDocument[], assets: LocalAsset[] = []) {
  return vi.spyOn(storageManager, 'boot').mockResolvedValue({
    documents,
    assets,
    health: storageManager.getHealth(),
    preferences: { ...DEFAULT_PREFERENCES, lastOpenDocumentId: documents[0].id },
    recoveredFromWal: false,
  });
}

function editor() {
  return EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!;
}

function openPalette(query = '') {
  fireEvent.keyDown(document.activeElement ?? window, { key: 'k', metaKey: true });
  const input = screen.getByRole('textbox', { name: 'Search commands' });
  fireEvent.change(input, { target: { value: query } });
  return input;
}

function runCommand(query: string) {
  fireEvent.keyDown(openPalette(query), { key: 'Enter' });
}

function openMore() {
  fireEvent.click(screen.getByRole('button', { name: 'More Options' }));
  return within(screen.getByRole('menu'));
}

function openStorage() {
  fireEvent.click(openMore().getByRole('button', { name: /Local Storage/ }));
  return within(screen.getByRole('dialog', { name: 'Local Storage & Privacy' }));
}

beforeEach(() => {
  localStorage.clear();
  // jsdom omits range geometry used by CodeMirror when it focuses an insertion.
  const originalRange = document.createRange();
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = originalRange.cloneRange();
    range.getClientRects = () => [] as unknown as DOMRectList;
    range.getBoundingClientRect = () => new DOMRect();
    return range;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Revise App end-to-end UI integration', () => {
  it('boots into minimal one-pane blank editor with no pre-filled authors, toggles Preview, opens Export and Storage modals', async () => {
    render(<App />);

    // Wait for boot into minimal blank editor with floating Preview & Export buttons
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview/i })).toBeTruthy();
    });
    expect(editor().state.doc.toString()).toBe('');

    // Switch to typeset Preview mode and verify no pre-filled authors, abstract, or references
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Untitled' })).toBeTruthy();
    });
    expect(document.querySelector('.sheet-authors')).toBeNull();
    expect(screen.queryByText('Abstract')).toBeNull();
    expect(screen.queryByText('References')).toBeNull();

    // Return to Write mode
    fireEvent.click(screen.getByRole('button', { name: /Write/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /More Options/i })).toBeTruthy();
    });

    // Open Document Details and verify Authors starts empty and supports adding/removing down to zero
    fireEvent.click(screen.getByRole('button', { name: /More Options/i }));
    fireEvent.click(screen.getByText(/Document Details & BibTeX/i));
    const detailsDialog = within(await screen.findByRole('dialog', { name: 'Document Details' }));
    expect(detailsDialog.getByText('Authors (0)')).toBeTruthy();
    fireEvent.click(detailsDialog.getByRole('button', { name: /Add/i }));
    expect(detailsDialog.getByText('Authors (1)')).toBeTruthy();
    expect((detailsDialog.getByPlaceholderText('Full name') as HTMLInputElement).value).toBe('');
    fireEvent.click(detailsDialog.getByRole('button', { name: 'Remove author' }));
    expect(detailsDialog.getByText('Authors (0)')).toBeTruthy();
    fireEvent.click(detailsDialog.getByRole('button', { name: 'Close' }));

    // Open Export modal and verify self-contained LaTeX preview with empty \author{}
    fireEvent.click(screen.getByRole('button', { name: /Export/i }));
    await waitFor(() => {
      expect(screen.getByText(/Export LaTeX/i)).toBeTruthy();
      expect(screen.getByText(/\\usepackage\{lmodern\}/)).toBeTruthy();
      expect(screen.getByText(/\\author\{\}/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Open More Options -> Local Storage & Backups
    fireEvent.click(screen.getByRole('button', { name: /More Options/i }));
    fireEvent.click(screen.getByText(/Local Storage & Backups/i));

    await waitFor(() => {
      expect(screen.getByText(/Local Storage & Zero-Cloud Privacy/i)).toBeTruthy();
    });
  });

  it('shows a retryable error when local storage boot fails', async () => {
    const boot = mockBoot([paper('one', 'First Paper')]);
    boot.mockRejectedValueOnce(new Error('Cannot load vault'));
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not open your local documents');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('button', { name: 'Preview' });
    expect(boot).toHaveBeenCalledTimes(2);
    expect(editor().state.doc.toString()).toContain('First Paper');
  });

  it('normalizes malformed author and keyword metadata for Preview, details and export', async () => {
    const doc = paper('one', 'First Paper');
    mockBoot([{ ...doc, metadata: { ...doc.metadata, authors: null as never, keywords: {} as never } }]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    expect(screen.getByRole('heading', { name: 'First Paper' })).toBeTruthy();
    runCommand('Document Details');
    expect(screen.getByRole('dialog', { name: 'Document Details' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.getByRole('dialog', { name: 'Export Document' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lets the user retry a broken preview once and return to Write', async () => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc]);
    const fail = vi.spyOn(previewModule, 'PaperPreview').mockImplementation(() => {
      throw new Error('Broken preview');
    });
    render(<App />, { onCaughtError: () => {} });
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    expect(screen.getByRole('alert').textContent).toContain('Could not render the preview');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    fail.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Write' }));
    expect(editor().state.doc.toString()).toBe(doc.body);
  });

  it('offers Preview when the editor throws and preserves the document', async () => {
    mockBoot([paper('broken-editor', 'First Paper')]);
    const fail = vi.spyOn(EditorState, 'create').mockImplementation(() => {
      throw new Error('Broken editor');
    });
    render(<App />, { onCaughtError: () => {} });
    const fallback = within(await screen.findByRole('alert'));
    expect(fallback.getByText('Could not render the editor.')).toBeTruthy();
    fireEvent.click(fallback.getByRole('button', { name: 'Open Preview' }));
    expect(screen.getByRole('heading', { name: 'First Paper' })).toBeTruthy();
    fail.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Write' }));
    expect(editor().state.doc.toString()).toContain('Draft text.');
  });

  it('keeps the workspace open when a modal fails to render', async () => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc]);
    vi.spyOn(storageManager, 'listSnapshots')
      .mockResolvedValue([{ ...snapshot(doc, 'Bad checkpoint'), label: {} as never }]);
    render(<App />, { onCaughtError: () => {} });
    const more = await screen.findByRole('button', { name: 'More Options' });
    fireEvent.click(openMore().getByRole('button', { name: /Document Details/ }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Snapshots (1)' }));
    const recovery = within(screen.getByRole('dialog', { name: 'Document Details' }));
    expect(recovery.getByRole('alert').textContent).toContain('Could not open document details');
    fireEvent.keyDown(recovery.getByRole('button', { name: 'Close' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(editor().state.doc.toString()).toBe(doc.body);
  });

  it('can restart the app shell after an unexpected root render failure', async () => {
    mockBoot([paper('one', 'First Paper')]);
    const getHealth = vi.spyOn(storageManager, 'getHealth').mockImplementation(() => {
      throw new Error('Broken shell');
    });
    render(<App />, { onCaughtError: () => {} });
    expect(screen.getByRole('alert').textContent).toContain('Could not render the app');
    getHealth.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'More Options' });
    expect(editor().state.doc.toString()).toContain('First Paper');
  });

  it('bounds retries for failed saves and automatically saves after a transient error', async () => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc]);
    const save = vi.spyOn(storageManager, 'saveDocument').mockResolvedValue();
    save.mockRejectedValueOnce(new Error('Temporary failure'));
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    vi.useFakeTimers();
    try {
      act(() => editor().dispatch({ changes: { from: doc.body.length, insert: 'Retry this edit' } }));
      await act(() => vi.advanceTimersByTimeAsync(420));
      expect(save).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.lastCall?.[0].body).toContain('Retry this edit');

      save.mockRejectedValue(new Error('Persistent failure'));
      act(() => editor().dispatch({ changes: { from: doc.body.length, insert: 'Another edit' } }));
      await act(() => vi.advanceTimersByTimeAsync(3420));
      expect(save).toHaveBeenCalledTimes(5);
      expect(screen.getByRole('status').textContent).toContain('Could not save');
      await act(() => vi.advanceTimersByTimeAsync(10000));
      expect(save).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('switches from both document lists, flushes edits, and persists the active document', async () => {
    const first = paper('one', 'First Paper');
    const second = paper('two', 'Second Paper');
    mockBoot([first, second]);
    const save = vi.spyOn(storageManager, 'saveDocument').mockResolvedValue();
    const prefs = vi.spyOn(storageManager, 'savePreferences');
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });

    act(() => editor().dispatch({ changes: { from: first.body.length, insert: 'Unsaved first edit' } }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(openMore().getByRole('button', { name: 'Second Paper' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      id: first.id, body: expect.stringContaining('Unsaved first edit'),
    }), expect.anything());
    expect(editor().state.doc.toString()).toBe(second.body);
    expect(prefs).toHaveBeenLastCalledWith(expect.objectContaining({ lastOpenDocumentId: second.id }));

    act(() => editor().dispatch({ changes: { from: second.body.length, insert: 'Second edit' } }));
    runCommand('Switch to: First Paper');
    expect(editor().state.doc.toString()).toContain('Unsaved first edit');
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
      id: second.id, body: expect.stringContaining('Second edit'),
    }), expect.anything());
    expect(prefs).toHaveBeenLastCalledWith(expect.objectContaining({ lastOpenDocumentId: first.id }));
  });

  it('flushes pending saves before exporting a vault, on visibility loss, and before unload', async () => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc]);
    let finishSave!: () => void;
    const save = vi.spyOn(storageManager, 'saveDocument').mockResolvedValue();
    save.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    const archive = vi.spyOn(storageManager, 'exportFullVaultBackup')
      .mockResolvedValue({ bytes: new Uint8Array(), filename: 'vault.zip' });
    vi.spyOn(download, 'saveBytesLocally').mockResolvedValue(true);
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    const append = (insert: string) => act(() => {
      const view = editor();
      view.dispatch({ changes: { from: view.state.doc.length, insert } });
    });
    append(' before vault export');
    fireEvent.click(openStorage().getByRole('button', { name: /Export Vault/ }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(archive).not.toHaveBeenCalled();
    await act(async () => finishSave());
    expect(archive).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    append(' before hiding');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => fireEvent(document, new Event('visibilitychange')));
    visibility.mockRestore();
    expect(save.mock.lastCall?.[0].body).toContain('before hiding');

    append(' before unload');
    await act(async () => fireEvent(window, new Event('beforeunload')));
    expect(save.mock.lastCall?.[0].body).toContain('before unload');
  });

  it('focuses each modal, traps Tab, restores focus, and gates shortcuts in Preview', async () => {
    mockBoot([paper('one', 'First Paper')]);
    const save = vi.spyOn(storageManager, 'saveDocument').mockResolvedValue();
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    const exportButton = screen.getByRole('button', { name: 'Export' });
    exportButton.focus();
    fireEvent.click(exportButton);
    const dialog = screen.getByRole('dialog', { name: 'Export Document' });
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Format'));
    const first = within(dialog).getByRole('button', { name: 'Close' });
    const last = within(dialog).getByRole('button', { name: 'Export .zip Bundle' });
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    for (const key of ['k', 'e', 'p', 's']) {
      fireEvent.keyDown(first, { key, shiftKey: key === 'p', metaKey: true });
    }
    expect(save).not.toHaveBeenCalled();
    expect(screen.getAllByRole('dialog')).toEqual([dialog]);
    expect(screen.getByRole('button', { name: 'Write' })).toBeTruthy();
    fireEvent.keyDown(first, { key: 'Escape' });
    expect(document.activeElement).toBe(exportButton);
    expect(screen.queryByRole('dialog')).toBeNull();

    openPalette();
    const command = screen.getByRole('button', { name: /Return to Editor/ });
    command.focus();
    fireEvent.keyDown(command, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(exportButton);

    runCommand('Document Details');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    const date = screen.getByLabelText('Date');
    expect(document.activeElement).toBe(date);
    fireEvent.keyDown(date, { key: 'Escape' });
    expect(document.activeElement).toBe(exportButton);

    runCommand('Local Storage Layers');
    const closeStorage = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(closeStorage);
    fireEvent.keyDown(closeStorage, { key: 'Escape' });
    expect(document.activeElement).toBe(exportButton);
  });

  it('gates native palette and export shortcuts and closes dialogs for New and Open', async () => {
    mockBoot([paper('one', 'First Paper')]);
    const openFileDialog = vi.fn().mockResolvedValue(null);
    let menuAction!: (action: string) => void;
    vi.stubGlobal('reviseDesktop', {
      isElectron: true,
      platform: 'darwin',
      onMenuAction: (handler: typeof menuAction) => {
        menuAction = handler;
        return () => {};
      },
      openFileDialog,
    });
    render(<App />);
    const exportButton = await screen.findByRole('button', { name: 'Export' });
    fireEvent.click(exportButton);
    act(() => {
      for (const action of ['open-palette', 'open-details', 'open-storage', 'mode-preview']) {
        menuAction(action);
      }
    });
    expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: 'Export Document' })]);
    act(() => menuAction('new-document'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(editor().state.doc.toString()).toBe('');
    openPalette();
    act(() => menuAction('open-export'));
    expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: 'Command Palette' })]);
    await act(async () => menuAction('import-markdown'));
    expect(openFileDialog).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaves Escape to a native select and restores a mouse opener and More menu focus', async () => {
    mockBoot([paper('one', 'First Paper')]);
    render(<App />);
    const exportButton = await screen.findByRole('button', { name: 'Export' });
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(exportButton);
    const format = screen.getByLabelText('Format');
    expect(fireEvent.keyDown(format, { key: 'Escape' })).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Export Document' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(exportButton);

    const item = openMore().getByRole('button', { name: /Document Details/ });
    item.focus();
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More Options' }));
  });

  it('prints after frames and fonts, falls back when frames stall, and reports print failures', async () => {
    mockBoot([paper('one', 'Math Paper', '$$\nx = y + z\n$$')]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('tab', { name: '2-Col' }));
    const formula = document.querySelector<HTMLElement>('.pv-math-formula')!;
    const math = formula.querySelector<HTMLElement>('.katex')!;
    math.style.fontSize = '20px';
    for (const base of formula.querySelectorAll('.katex-html > .base')) {
      vi.spyOn(base, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 480, 20));
    }
    let finishFonts!: () => void;
    const fonts = Object.getOwnPropertyDescriptor(document, 'fonts');
    Object.defineProperty(document, 'fonts', {
      configurable: true, value: { ready: new Promise<void>((resolve) => { finishFonts = resolve; }) },
    });
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(123);
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    const print = vi.spyOn(window, 'print').mockImplementation(() => { throw new Error('Print failed'); });
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
      expect(frame).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(cancel).toHaveBeenCalledWith(123);
      expect(print).not.toHaveBeenCalled();
      await act(async () => finishFonts());
      expect(print).toHaveBeenCalledOnce();
      expect(formula.style.getPropertyValue('--math-print-width')).toBe('24.1');
      expect(screen.getByRole('status').textContent).toContain('Could not print');

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'PDF' })));
      expect(frame).toHaveBeenCalledTimes(1);
      expect(print).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      if (fonts) Object.defineProperty(document, 'fonts', fonts);
      else Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('inserts a theorem with the cursor on its blank body line at offset 33', async () => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc]);
    render(<App />);
    await screen.findByRole('button', { name: 'Preview' });
    act(() => editor().dispatch({ selection: { anchor: doc.body.length } }));
    runCommand('Insert Theorem Block');
    const { doc: source, selection } = editor().state;
    expect(source.toString()).toContain('::: theorem {#thm:main "Title"}');
    expect(selection.main.head).toBe(doc.body.length + 33);
    expect(source.lineAt(selection.main.head).text).toBe('');
  });

  it.each([
    ['Insert Numbered Display Equation', '\\label{eq:new}'],
    ['Insert Theorem Block', '::: theorem'],
    ['Insert Proof Block', '::: proof'],
    ['Insert Booktabs Table', '| Method | Score |'],
  ])('inserts %s from Preview and returns to Write', async (command, text) => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    runCommand(command);
    expect(editor().state.doc.toString().slice((doc.body + '\n').length)).toContain(text);
    if (command === 'Insert Theorem Block') {
      const { doc: source, selection } = editor().state;
      expect(selection.main.head).toBe(doc.body.length + 33);
      expect(source.lineAt(selection.main.head).text).toBe('');
    }
  });

  it.each([
    ['BibTeX', 'Insert Cite', '[@body]'],
    ['Figures', 'Insert', '![Figure caption](figures/result.png)'],
  ])('inserts from the %s dialog tab while in Preview', async (tab, button, text) => {
    const doc = paper('one', 'First Paper');
    mockBoot([doc], [{
      id: 'result',
      documentId: doc.id,
      filename: 'figures/result.png',
      dataUrl: 'data:image/png;base64,AA==',
      mimeType: 'image/png',
      sizeBytes: 1,
      createdAt: 0,
    }]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    runCommand('Document Details');
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(tab) }));
    fireEvent.click(screen.getByRole('button', { name: button }));
    expect(editor().state.doc.toString()).toContain(text);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('confirms vault restore before writing and rehydrates figures and active snapshots', async () => {
    const doc = paper('one', 'First Paper');
    const restored = paper('one', 'Restored Paper', 'Backup contents');
    const restoredSnapshot = snapshot(restored, 'From the backup');
    mockBoot([doc]);
    let completeRestore!: (documents: PaperDocument[]) => void;
    const restore = vi.spyOn(storageManager, 'importFullVaultBackup').mockImplementation(() =>
      new Promise((resolve) => { completeRestore = resolve; }),
    );
    const listSnapshots = vi.spyOn(storageManager, 'listSnapshots').mockResolvedValueOnce([])
      .mockResolvedValue([restoredSnapshot]);
    const listAssets = vi.spyOn(idbStore, 'listAssets').mockResolvedValue([{
      id: 'from-backup',
      documentId: doc.id,
      filename: 'figures/restored.png',
      dataUrl: 'data:image/png;base64,AA==',
      mimeType: 'image/png',
      sizeBytes: 1,
      createdAt: 0,
    }]);
    vi.stubGlobal('indexedDB', {});
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    const storage = openStorage();
    const input = screen.getByRole('dialog').querySelector('input[type="file"]')!;
    const file = new File(['backup'], 'backup.zip');
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([1, 2]).buffer });

    fireEvent.change(input, { target: { files: [file] } });
    expect(restore).not.toHaveBeenCalled();
    expect(storage.getByText(/replaces local documents/)).toBeTruthy();
    expect(document.activeElement).toBe(storage.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(storage.getByRole('button', { name: 'Cancel' }));
    expect(restore).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(storage.getByRole('button', { name: 'Confirm Restore' }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith(new Uint8Array([1, 2])));
    expect((storage.getByRole('button', { name: /Export Vault/ }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => completeRestore([restored]));
    await screen.findByText('Restored 1 document(s)');
    expect(listAssets).toHaveBeenCalledOnce();
    expect(listSnapshots.mock.calls).toEqual([[doc.id], [doc.id]]);
    expect(editor().state.doc.toString()).toBe(restored.body);

    fireEvent.click(storage.getByRole('button', { name: 'Done' }));
    runCommand('Document Details');
    fireEvent.click(screen.getByRole('tab', { name: 'Figures (1)' }));
    expect(screen.getByText('figures/restored.png')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Snapshots (1)' }));
    expect(screen.getByText(restoredSnapshot.label)).toBeTruthy();
  });

  it('drops stale assets for restored documents when IndexedDB is absent', async () => {
    const first = paper('one', 'First Paper');
    const second = paper('two', 'Second Paper');
    const assets = [first, second].map((doc): LocalAsset => ({
      id: `asset-${doc.id}`, documentId: doc.id, filename: `figures/${doc.id}.png`,
      dataUrl: 'data:image/png;base64,AA==', mimeType: 'image/png', sizeBytes: 1, createdAt: 0,
    }));
    vi.stubGlobal('indexedDB', undefined);
    mockBoot([first, second], assets);
    vi.spyOn(storageManager, 'importFullVaultBackup').mockResolvedValue([first]);
    const listAssets = vi.spyOn(idbStore, 'listAssets');
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    const storage = openStorage();
    const input = screen.getByRole('dialog').querySelector('input[type="file"]')!;
    const file = new File(['backup'], 'backup.zip');
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(0) });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(storage.getByRole('button', { name: 'Confirm Restore' }));
    await screen.findByText(/Figures require IndexedDB/);
    expect(listAssets).not.toHaveBeenCalled();
    fireEvent.click(storage.getByRole('button', { name: 'Done' }));
    runCommand('Document Details');
    expect(screen.getByRole('tab', { name: 'Figures (0)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    runCommand('Switch to: Second Paper');
    runCommand('Document Details');
    expect(screen.getByRole('tab', { name: 'Figures (1)' })).toBeTruthy();
  });

  it('ignores a snapshot list that resolves after switching documents', async () => {
    const first = paper('one', 'First Paper');
    const second = paper('two', 'Second Paper');
    mockBoot([first, second]);
    const firstSnapshot = snapshot(first, 'First checkpoint');
    const secondSnapshot = snapshot(second, 'Second checkpoint');
    let resolveFirst!: (snapshots: DocumentSnapshot[]) => void;
    vi.spyOn(storageManager, 'listSnapshots').mockImplementation((id) =>
      id === first.id ? new Promise((resolve) => { resolveFirst = resolve; }) :
        Promise.resolve([secondSnapshot]),
    );
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    fireEvent.click(openMore().getByRole('button', { name: 'Second Paper' }));
    runCommand('Document Details');
    fireEvent.click(await screen.findByRole('tab', { name: 'Snapshots (1)' }));
    await act(async () => resolveFirst([firstSnapshot]));
    expect(screen.getByText(secondSnapshot.label)).toBeTruthy();
    expect(screen.queryByText(firstSnapshot.label)).toBeNull();
  });

  it('abandons an in-progress checkpoint restore after a document switch', async () => {
    const first = paper('one', 'First Paper');
    const second = paper('two', 'Second Paper');
    mockBoot([first, second]);
    const earlier = snapshot({ ...first, body: '# First Paper\n\nOld checkpoint body' }, 'Old draft');
    vi.spyOn(storageManager, 'listSnapshots').mockImplementation(async (id) =>
      id === first.id ? [earlier] : [],
    );
    const save = vi.spyOn(storageManager, 'saveDocument').mockResolvedValue();
    let finishBackup!: (snapshot: DocumentSnapshot) => void;
    vi.spyOn(storageManager, 'createSnapshot').mockImplementation(() =>
      new Promise((resolve) => { finishBackup = resolve; }),
    );
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    runCommand('Document Details');
    fireEvent.click(await screen.findByRole('tab', { name: 'Snapshots (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    fireEvent.click(openMore().getByRole('button', { name: 'Second Paper' }));
    await act(async () => finishBackup(snapshot(first, 'Pre-restore')));
    expect(save).not.toHaveBeenCalled();
    expect(editor().state.doc.toString()).toBe(second.body);
    runCommand('Switch to: First Paper');
    expect(editor().state.doc.toString()).toBe(first.body);
  });

  it('keeps an edit made while a checkpoint restore waits for its backup', async () => {
    const doc = paper('one', 'First Paper');
    const earlier = snapshot({ ...doc, body: '# Old draft' }, 'Old draft');
    mockBoot([doc]);
    vi.spyOn(storageManager, 'listSnapshots').mockResolvedValue([earlier]);
    let finishBackup!: (snapshot: DocumentSnapshot) => void;
    vi.spyOn(storageManager, 'createSnapshot').mockImplementation(() =>
      new Promise((resolve) => { finishBackup = resolve; }),
    );
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    runCommand('Document Details');
    fireEvent.click(await screen.findByRole('tab', { name: 'Snapshots (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    await act(async () => {
      editor().dispatch({ changes: { from: doc.body.length, insert: 'Concurrent editor change' } });
      finishBackup(snapshot(doc, 'Pre-restore'));
    });
    expect(editor().state.doc.toString()).toContain('Concurrent editor change');
    expect(screen.getByRole('status').textContent).toContain('Checkpoint restore canceled');
  });

  it('replaces a figure under its existing storage ID and removes older duplicates', async () => {
    const doc = paper('one', 'First Paper');
    const original: LocalAsset = {
      id: 'old-figure',
      documentId: doc.id,
      filename: 'figures/result.png',
      dataUrl: 'data:image/png;base64,AA==',
      mimeType: 'image/png',
      sizeBytes: 1,
      createdAt: 0,
    };
    const duplicate = { ...original, id: 'legacy-duplicate' };
    mockBoot([doc], [original, duplicate]);
    const remove = vi.spyOn(storageManager, 'deleteAsset').mockResolvedValue();
    const save = vi.spyOn(storageManager, 'saveAsset').mockResolvedValue();
    render(<App />);
    await screen.findByRole('button', { name: 'More Options' });
    runCommand('Document Details');
    fireEvent.click(screen.getByRole('tab', { name: 'Figures (2)' }));
    const input = screen.getByRole('dialog').querySelector('input[type="file"]')!;
    const file = new File(['replacement'], 'result.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    await screen.findByText('Saved figure figures/result.png');
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      id: original.id, documentId: original.documentId, filename: original.filename, sizeBytes: file.size,
    }));
    expect(remove).toHaveBeenCalledExactlyOnceWith(duplicate.id);
    expect(screen.getByRole('tab', { name: 'Figures (1)' })).toBeTruthy();
  });
});

describe('Preview rendering and export controls', () => {
  it('renders nested lists, parser extensions, and a labeled unnumbered equation reference', () => {
    const parsed = parseAcademicMarkdown('');
    const citation = { type: 'citation' as const, keys: ['study'], command: 'citep' as const, prenote: 'see' };
    const image = (alt: string, src: string) => ({ type: 'image', alt, src }) as unknown as InlineNode;
    const nested = {
      type: 'list' as const, ordered: false, line: 2,
      items: [{ children: [
        image('Local result', 'figures/result.png'),
        image('Remote result', 'https://example.com/result.png'),
        citation,
        { type: 'ref' as const, label: 'eq:unnumbered', isEqRef: true },
      ] }],
    };
    const list = {
      type: 'list' as const, ordered: true, start: 5, line: 1,
      items: [{ children: [{ type: 'text' as const, value: 'Parent' }], subBlocks: [nested] }],
    };
    parsed.blocks = [list];
    parsed.citationOrder.set('study', 1);
    parsed.labels.set('eq:unnumbered', {
      label: 'eq:unnumbered', kind: 'equation', prefix: 'Equation', number: '', line: 3,
    });
    const dataUrl = 'data:image/png;base64,AA==';
    const asset: LocalAsset = {
      id: 'figure', documentId: 'one', filename: 'figures/result.png',
      dataUrl, mimeType: 'image/png', sizeBytes: 1, createdAt: 0,
    };
    const { container } = render(<PreviewRenderer
      parsed={parsed} bibMap={new Map()} bibliographyStyle="numeric"
      assets={new Map([[asset.filename, asset]])}
    />);
    const child = within(container.querySelector('ol[start="5"] > li > ul > li')!);
    expect(child.getByRole('img', { name: 'Local result' }).getAttribute('src')).toBe(dataUrl);
    expect(child.getByText('Remote result', { exact: false })).toBeTruthy();
    expect(child.queryByRole('img', { name: 'Remote result' })).toBeNull();
    expect(child.getByText('[see 1]')).toBeTruthy();
    expect(child.getByRole('link', { name: 'Equation' }).getAttribute('href')).toBe('#preview-eq:unnumbered');
  });

  it('renders level-four headings and keeps print equations contained without clipping', () => {
    const parsed = parseAcademicMarkdown('#### Fourth-level heading');
    render(<PreviewRenderer parsed={parsed} bibMap={new Map()} bibliographyStyle="numeric" assets={new Map()} />);
    expect(screen.getByRole('heading', { level: 5 }).classList.contains('pv-h4')).toBe(true);
    const css = readFileSync(resolve(fileURLToPath(import.meta.url), '../../src/styles/preview.css'), 'utf8');
    const print = css.slice(css.indexOf('@media print'));
    expect(css).toMatch(/\.pv-h4\s*\{[^}]*font-size:\s*1em/);
    expect(print).toMatch(/\.pv-math-formula\s*\{[^}]*container-type:\s*inline-size[^}]*overflow:\s*visible/);
    expect(print).toMatch(/\.pv-math-formula \.katex\s*\{[^}]*100cqw[^}]*white-space:\s*nowrap/);
  });

  it('renders allowed Markdown links and leaves other schemes inert', () => {
    const links = {
      HTTP: 'http://example.com',
      HTTPS: 'HTTPS://example.com',
      Mail: 'mailto:author@example.com',
      Anchor: '#preview-references',
      Relative: '../paper/notes.md',
      'Root path': '/paper/notes.md',
      'Script scheme': 'javascript:placeholder',
      'Mixed-case scheme': 'JaVaScRiPt:placeholder',
      'Control character': 'java\tscript:placeholder',
      'Data scheme': 'data:text/plain,placeholder',
      'File scheme': 'file:///paper/notes.md',
      'VB scheme': 'vbscript:placeholder',
      'Custom scheme': 'custom:placeholder',
      'Network path': '//example.com',
      'Backslash path': '/\\example.com',
    };
    const parsed = parseAcademicMarkdown(
      Object.entries(links).map(([label, url]) => `[${label}](${url})`).join(' '),
    );
    render(<PreviewRenderer parsed={parsed} bibMap={new Map()} bibliographyStyle="numeric" assets={new Map()} />);
    for (const label of ['HTTP', 'HTTPS', 'Mail', 'Anchor', 'Relative', 'Root path'] as const) {
      expect(screen.getByRole('link', { name: label }).getAttribute('href')).toBe(links[label]);
    }
    expect(screen.getAllByRole('link')).toHaveLength(6);
    expect(screen.getByText('Script scheme').closest('a')).toBeNull();
    expect(screen.getByText('Control character').closest('a')).toBeNull();
  });

  it('uses one numeric citation order across the abstract, body, and references', () => {
    const doc = paper('one', 'Citation Order', 'Body cites [@body] and again [@body].');
    doc.metadata.abstract = 'Abstract cites [@abstract].';
    doc.bibtex += '\n@article{abstract, title={Abstract Study}, author={Roe, Jane}, year={2023}}';
    const { container } = render(
      <PaperPreview
        document={doc}
        bibEntries={parseBibtex(doc.bibtex)}
        assets={[]}
        columns={1}
        onChangeColumns={vi.fn()}
        resolvedDark={false}
        alwaysLightPaper={false}
        onToggleAlwaysLightPaper={vi.fn()}
        onBackToWrite={vi.fn()}
        onOpenExport={vi.fn()}
        onPrintPdf={vi.fn()}
      />,
    );
    expect([...container.querySelectorAll('.pv-citation')].map((element) => element.textContent))
      .toEqual(['[1]', '[2]', '[2]']);
    const refs = within(container.querySelector<HTMLElement>('.pv-references')!).getAllByRole('listitem');
    expect(refs[0].textContent).toMatch(/^\[1\].*Abstract Study/);
    expect(refs[1].textContent).toMatch(/^\[2\].*Body Study/);
  });

  it('clamps and scrolls palette selection and ignores Enter for an empty result', () => {
    const first = vi.fn();
    const last = vi.fn();
    const close = vi.fn();
    render(<CommandPalette commands={[
      { id: 'first', label: 'First action', category: 'File', run: first },
      { id: 'last', label: 'Last action', category: 'File', run: last },
    ]} onClose={close} />);
    const input = screen.getByRole('textbox', { name: 'Search commands' });
    const lastButton = screen.getByRole('button', { name: /Last action/ });
    const scroll = vi.fn();
    lastButton.scrollIntoView = scroll;
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
    expect(lastButton.classList.contains('is-selected')).toBe(true);
    fireEvent.change(input, { target: { value: 'no results' } });
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter']) fireEvent.keyDown(input, { key });
    expect(screen.getByText('No matching commands.')).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(first).toHaveBeenCalledOnce();
    expect(last).not.toHaveBeenCalled();
  });

  it('reports rejected or unavailable clipboard access without showing Copied', async () => {
    const onNotify = vi.fn();
    const writeText = vi.fn().mockRejectedValue(new Error('Clipboard permission denied'));
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      render(<ExportModal
        document={paper('one', 'First Paper')}
        assets={[]}
        onClose={vi.fn()}
        onPrintPdf={vi.fn()}
        onNotify={onNotify}
      />);
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      await waitFor(() => expect(onNotify).toHaveBeenCalledWith('Could not copy the export to the clipboard.'));
      expect(screen.queryByRole('button', { name: 'Copied' })).toBeNull();

      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(onNotify).toHaveBeenLastCalledWith(expect.stringContaining('Clipboard unavailable'));
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('routes Electron edit and format menu actions to CodeMirror and falls back to native inputs in modals', async () => {
    mockBoot([paper('one', 'First Paper', 'hello world')]);
    const nativeEdit = vi.fn().mockResolvedValue(undefined);
    let menuAction!: (action: string) => void;
    vi.stubGlobal('reviseDesktop', {
      isElectron: true,
      platform: 'darwin',
      nativeEdit,
      onMenuAction: (handler: typeof menuAction) => {
        menuAction = handler;
        return () => {};
      },
    });
    render(<App />);
    await screen.findByRole('button', { name: 'Preview' });

    const view = editor();
    act(() => {
      const start = view.state.doc.toString().indexOf('hello');
      view.dispatch({ selection: { anchor: start, head: start + 5 } });
    });

    // Format Bold, then Undo & Redo via menu action (CodeMirror history)
    act(() => menuAction('format-bold'));
    expect(editor().state.doc.toString()).toContain('**hello**');
    act(() => menuAction('edit-undo'));
    expect(editor().state.doc.toString()).not.toContain('**hello**');
    act(() => menuAction('edit-redo'));
    expect(editor().state.doc.toString()).toContain('**hello**');

    // Select All via menu action selects entire CodeMirror document
    act(() => menuAction('edit-select-all'));
    expect(editor().state.selection.main).toMatchObject({
      anchor: 0,
      head: editor().state.doc.length,
    });
    expect(nativeEdit).not.toHaveBeenCalled();

    // Inline math via Cmd+M menu action works (not hijacked by minimize)
    act(() => {
      const start = editor().state.doc.toString().indexOf('world');
      editor().dispatch({ selection: { anchor: start, head: start + 5 } });
    });
    act(() => menuAction('format-inline-math'));
    expect(editor().state.doc.toString()).toContain('$world$');

    // Find menu action opens CodeMirror search panel
    act(() => menuAction('edit-find'));
    expect(document.querySelector('.cm-search')).not.toBeNull();

    // When a modal input is focused, edit-undo/redo delegate to nativeEdit and edit-select-all selects the input
    act(() => menuAction('open-details'));
    const dateInput = screen.getByLabelText('Date') as HTMLInputElement;
    dateInput.focus();
    const selectSpy = vi.spyOn(dateInput, 'select');
    act(() => menuAction('edit-select-all'));
    expect(selectSpy).toHaveBeenCalledOnce();
    act(() => menuAction('edit-undo'));
    act(() => menuAction('edit-redo'));
    expect(nativeEdit).toHaveBeenNthCalledWith(1, 'undo');
    expect(nativeEdit).toHaveBeenNthCalledWith(2, 'redo');
  });

  it('guards modifier combinations so Shift+K, Shift+E, and macOS Ctrl+K/Ctrl+E do not hijack editor shortcuts', async () => {
    mockBoot([paper('one', 'First Paper', 'Draft text.')]);
    vi.stubGlobal('reviseDesktop', {
      isElectron: true,
      platform: 'darwin',
      onMenuAction: () => () => {},
    });
    render(<App />);
    await screen.findByRole('button', { name: 'Preview' });

    // Cmd+Shift+K and Cmd+Shift+E should NOT open Command Palette or Export
    fireEvent.keyDown(window, { key: 'k', metaKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'e', metaKey: true, shiftKey: true });
    // On macOS, Ctrl+K / Ctrl+E are Emacs editing shortcuts and must NOT open Palette or Export
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'e', ctrlKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();

    // Cmd+, opens Local Storage; Cmd+\ toggles raw mode; Cmd+Shift+I opens Document Details on macOS
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(screen.getByRole('dialog', { name: 'Local Storage & Privacy' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.keyDown(window, { key: 'i', metaKey: true, shiftKey: true });
    expect(screen.getByRole('dialog', { name: 'Document Details' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.keyDown(window, { key: '\\', metaKey: true });
    expect(openMore().getByRole('button', { name: 'Live LaTeX Mode' })).toBeTruthy();
  });
});
