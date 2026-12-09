import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { App } from '../src/App';
import { PreviewRenderer } from '../src/preview/PreviewRenderer';
import { parseAcademicMarkdown } from '../src/core/parser';
import { exportToLatex } from '../src/core/latex';
import {
  resolveFigureWidthCss,
  resolveFigureWidthLatex,
} from '../src/core/utils/figureWidth';
import { createLivePreviewExtension } from '../src/editor/livePreviewPlugin';
import { createBlankDocument, DEFAULT_PREFERENCES, recoveryMirror, storageManager } from '../src/core/storage';
import { idbStore } from '../src/core/storage/indexedDb';
import type { LocalAsset } from '../src/types/document';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGINAL_INNER_WIDTH = window.innerWidth;
const ORIGINAL_INNER_HEIGHT = window.innerHeight;

afterEach(() => {
  Object.defineProperty(window, 'innerWidth', {
    value: ORIGINAL_INNER_WIDTH,
    configurable: true,
  });
  Object.defineProperty(window, 'innerHeight', {
    value: ORIGINAL_INNER_HEIGHT,
    configurable: true,
  });
  vi.restoreAllMocks();
});

describe('Figure width parsing, clamping, and export parity', () => {
  it('resolves valid widths, rejects malformed inputs, and normalizes \\textwidth in 2-col export', () => {
    expect(resolveFigureWidthCss('80%')).toBe('80%');
    expect(resolveFigureWidthCss('160%')).toBe('100%');
    expect(resolveFigureWidthCss('2%')).toBe('10%');
    expect(resolveFigureWidthCss('0%')).toBe('10%');
    expect(resolveFigureWidthCss('0.75\\linewidth')).toBe('75%');
    expect(resolveFigureWidthCss('.5\\linewidth')).toBe('50%');
    expect(resolveFigureWidthCss('0.6\\textwidth')).toBe('60%');
    expect(resolveFigureWidthCss('0.8linewidth')).toBe('80%');
    expect(resolveFigureWidthCss('1.5\\linewidth')).toBe('100%');

    // Malformed values return undefined in CSS and fallback in LaTeX
    for (const bad of ['invalid', '.\\linewidth', '1.2.3%', '-20%', '80', '5cm']) {
      expect(resolveFigureWidthCss(bad)).toBeUndefined();
      expect(resolveFigureWidthLatex(bad)).toBe('0.85\\linewidth');
    }

    expect(resolveFigureWidthLatex(undefined)).toBe('0.85\\linewidth');
    expect(resolveFigureWidthLatex('150%')).toBe('1.00\\linewidth');
    expect(resolveFigureWidthLatex('0.8linewidth')).toBe('0.80\\linewidth');
    expect(resolveFigureWidthLatex('0.9\\textwidth', 1)).toBe('0.90\\textwidth');
    expect(resolveFigureWidthLatex('0.9\\textwidth', 2)).toBe('0.90\\linewidth');
  });

  it('normalizes \\textwidth figures to \\linewidth in two-column LaTeX export', () => {
    const doc = {
      ...createBlankDocument(),
      body: '# Paper\n\n![Caption](figures/plot.png){#fig:p width=0.9\\textwidth}\n',
    };
    const oneCol = exportToLatex(doc, { columns: 1, fontSizePt: 11, bibliographyStyle: 'authoryear' });
    const twoCol = exportToLatex(doc, { columns: 2, fontSizePt: 11, bibliographyStyle: 'authoryear' });
    expect(oneCol.tex).toContain('\\includegraphics[width=0.90\\textwidth]{figures/plot.png}');
    expect(twoCol.tex).toContain('\\includegraphics[width=0.90\\linewidth]{figures/plot.png}');
  });
});

describe('Preview column, table, math, figure, and footnote viewport behavior', () => {
  it('renders direct-child wide tables, equation wrappers, and clamped figure widths', () => {
    const body = `# Test Paper

$$
E = mc^2 \\label{eq:e}
$$

$$*
a + b = c
$$

| A | B | C | D | E |
| :--- | :--- | :--- | :--- | ---: |
| 1 | 2 | 3 | 4 | 5 |
Table: Wide benchmark. {#tab:wide}

| X | Y |
| :--- | ---: |
| 1 | 2 |
Table: Narrow table. {#tab:narrow}

![Wide fig](figures/demo.png){#fig:demo width=140%}

![Frac fig](figures/demo2.png){#fig:demo2 width=0.6\\linewidth}
`;

    const parsed = parseAcademicMarkdown(body);
    const assets = new Map<string, LocalAsset>([
      [
        'figures/demo.png',
        {
          id: 'a1',
          documentId: 'doc-1',
          filename: 'figures/demo.png',
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,AA==',
          sizeBytes: 2,
          createdAt: 0,
        },
      ],
      [
        'figures/demo2.png',
        {
          id: 'a2',
          documentId: 'doc-1',
          filename: 'figures/demo2.png',
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,AA==',
          sizeBytes: 2,
          createdAt: 0,
        },
      ],
    ]);

    const { container } = render(
      <div className="sheet-body sheet-two-columns">
        <PreviewRenderer
          parsed={parsed}
          bibMap={new Map()}
          bibliographyStyle="authoryear"
          assets={assets}
        />
      </div>,
    );

    // Wide table must be a direct child of .sheet-two-columns so column-span: all applies
    const wideTableDirect = container.querySelector('.sheet-two-columns > .pv-table-wrap.is-wide-table');
    expect(wideTableDirect).not.toBeNull();

    const mathBlocks = container.querySelectorAll('.pv-math-block');
    expect(mathBlocks).toHaveLength(2);
    expect(mathBlocks[0].classList.contains('has-eq-number')).toBe(true);
    expect(mathBlocks[0].querySelector('.pv-math-formula')).not.toBeNull();
    expect(mathBlocks[0].querySelector('.pv-math-number')?.textContent).toBe('(1)');
    expect(mathBlocks[1].classList.contains('has-eq-number')).toBe(false);

    const tableWraps = container.querySelectorAll('.pv-table-wrap');
    expect(tableWraps).toHaveLength(2);
    expect(tableWraps[0].classList.contains('is-wide-table')).toBe(true);
    expect(tableWraps[1].classList.contains('is-wide-table')).toBe(false);
    expect(tableWraps[0].querySelector('.pv-table-scroll > .pv-booktabs')).not.toBeNull();
    expect(tableWraps[0].querySelector('.pv-table-scroll .pv-table-caption')).toBeNull();

    const imgs = container.querySelectorAll<HTMLImageElement>('.pv-figure img');
    expect(imgs).toHaveLength(2);
    expect(imgs[0].style.width).toBe('100%');
    expect(imgs[1].style.width).toBe('60%');
  });

  it('clamps tall footnote popovers inside viewport, allows internal scroll, and restores focus on Escape', () => {
    const parsed = parseAcademicMarkdown('Some claim.[^note]\n\n[^note]: Clamped footnote text.');
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 520, configurable: true });

    const { container } = render(
      <PreviewRenderer
        parsed={parsed}
        bibMap={new Map()}
        bibliographyStyle="authoryear"
        assets={new Map()}
      />,
    );

    const btn = screen.getByRole('button', { name: 'Footnote 1' });
    // Anchor at top=180 on 520px viewport: 160px above vs 304px below -> must place below so tall popover never clips top
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      x: 380,
      y: 180,
      left: 380,
      right: 395,
      top: 180,
      bottom: 196,
      width: 15,
      height: 16,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.click(btn);

    expect(container.querySelector('.pv-footnote-popover')).toBeNull();
    const popover = document.body.querySelector<HTMLElement>('.pv-footnote-popover');
    expect(popover).not.toBeNull();
    expect(popover?.classList.contains('no-print')).toBe(true);
    expect(popover?.getAttribute('role')).toBe('dialog');
    expect(btn.getAttribute('aria-controls')).toBe(popover?.id);
    expect(popover?.style.position).toBe('fixed');
    // Right edge clamped: width=280, innerWidth=400, margin=12 -> left <= 108
    expect(parseFloat(popover?.style.left || '0')).toBeLessThanOrEqual(108);
    expect(popover?.style.top).toBe('204px');
    expect(parseFloat(popover?.style.maxHeight || '0')).toBeLessThanOrEqual(280);

    // Scrolling inside the popover must NOT dismiss it
    fireEvent.scroll(popover!);
    expect(document.body.querySelector('.pv-footnote-popover')).not.toBeNull();

    // Scrolling the window outside the popover dismisses it
    fireEvent.scroll(window);
    expect(document.body.querySelector('.pv-footnote-popover')).toBeNull();

    // Reopen and verify Escape closes and returns focus to the trigger button
    fireEvent.click(btn);
    btn.focus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.body.querySelector('.pv-footnote-popover')).toBeNull();
    expect(document.activeElement).toBe(btn);
  });
});

describe('CodeMirror live preview widgets', () => {
  it('wraps tables in scroll container, updates eq() on alignment/width changes, and allows scrollbar drag', () => {
    const parent = document.createElement('div');
    document.body.appendChild(parent);

    const assets = new Map<string, LocalAsset>([
      [
        'figures/a.png',
        {
          id: 'fig1',
          documentId: 'd1',
          filename: 'figures/a.png',
          mimeType: 'image/png',
          dataUrl: 'data:image/png;base64,AA==',
          sizeBytes: 2,
          createdAt: 0,
        },
      ],
    ]);

    const docText = [
      'Intro line',
      '',
      '$$',
      'x = a + b + c + d',
      '$$',
      '',
      '| A | B |',
      '| :--- | :--- |',
      '| 1 | 2 |',
      'Table: Demo',
      '',
      '![Fig](figures/a.png){width=40%}',
    ].join('\n');

    const view = new EditorView({
      state: EditorState.create({
        doc: docText,
        selection: { anchor: 0 },
        extensions: [
          createLivePreviewExtension({
            bibMap: new Map(),
            bibliographyStyle: 'authoryear',
            assets,
            rawMode: false,
          }),
        ],
      }),
      parent,
    });

    const scrollWrap = parent.querySelector<HTMLElement>('.cm-live-table-scroll');
    expect(scrollWrap).not.toBeNull();
    expect(scrollWrap?.querySelector('table.cm-live-booktabs')).not.toBeNull();

    // Simulate clicking on horizontal scrollbar track of scrollWrap -> must NOT preventDefault
    Object.defineProperty(scrollWrap!, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(scrollWrap!, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(scrollWrap!, 'clientHeight', { value: 120, configurable: true });
    vi.spyOn(scrollWrap!, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 400,
      bottom: 136,
      width: 400,
      height: 136,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const barEvent = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      clientX: 100,
      clientY: 128,
    });
    scrollWrap!.dispatchEvent(barEvent);
    expect(barEvent.defaultPrevented).toBe(false);

    // Simulate clicking on horizontal scrollbar track of DisplayMathWidget -> CM must ignoreEvent & not preventDefault
    const mathFormula = parent.querySelector<HTMLElement>('.cm-live-math-block-formula');
    expect(mathFormula).not.toBeNull();
    Object.defineProperty(mathFormula!, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(mathFormula!, 'clientWidth', { value: 400, configurable: true });
    Object.defineProperty(mathFormula!, 'clientHeight', { value: 60, configurable: true });
    vi.spyOn(mathFormula!, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      left: 0,
      right: 400,
      bottom: 76,
      width: 400,
      height: 76,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const mathBarEvent = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      clientX: 100,
      clientY: 68,
    });
    mathFormula!.dispatchEvent(mathBarEvent);
    expect(mathBarEvent.defaultPrevented).toBe(false);
    expect(view.state.selection.main.anchor).toBe(0);

    // Edit alignment from :--- to ---: and verify widget updates
    const sepIdx = view.state.doc.toString().indexOf('| :--- | :--- |');
    view.dispatch({
      changes: { from: sepIdx, to: sepIdx + '| :--- | :--- |'.length, insert: '| :--- | ---: |' },
    });
    const ths = parent.querySelectorAll<HTMLElement>('.cm-live-booktabs thead th');
    expect(ths[1]?.style.textAlign).toBe('right');

    // Edit figure width from 40% to 75% and verify LiveFigureWidget updates
    const imgIdx = view.state.doc.toString().indexOf('width=40%');
    view.dispatch({
      changes: { from: imgIdx, to: imgIdx + 'width=40%'.length, insert: 'width=75%' },
    });
    const figImg = parent.querySelector<HTMLImageElement>('.cm-live-figure img');
    expect(figImg?.style.width).toBe('75%');

    view.destroy();
    parent.remove();
  });
});

describe('Two-column persistence, reload recovery, Export PDF sync, and stylesheet constraints', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists 2-Col across full unmount/remount reload and syncs Export modal print', async () => {
    const doc = {
      ...createBlankDocument({ id: 'doc-layout-test', slug: 'layout-test' }),
      metadata: {
        ...createBlankDocument().metadata,
        title: 'Layout Test',
      },
      body: '# Layout Test\n\nBody with a footnote.[^note]\n\n[^note]: Footnote text.\n',
    };
    recoveryMirror.writeDocumentSync(doc);
    const first = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    const twoColTab = await screen.findByRole('tab', { name: '2-Col' });
    fireEvent.click(twoColTab);
    expect(twoColTab.getAttribute('aria-selected')).toBe('true');

    // Full unmount + remount simulates page reload
    first.unmount();
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    const twoColAfterReload = await screen.findByRole('tab', { name: '2-Col' });
    expect(twoColAfterReload.getAttribute('aria-selected')).toBe('true');

    // Open Export modal — should default to two-column LaTeX output
    fireEvent.click(screen.getByRole('button', { name: /Export/i }));
    await waitFor(() => {
      expect(screen.getByText(/\\documentclass\[11pt,twocolumn\]\{article\}/)).toBeTruthy();
    });

    // Switch layout back to Single Column inside ExportModal and click Print / Save PDF
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    fireEvent.change(screen.getByLabelText(/Layout/i), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: /Print \/ Save PDF/i }));

    await waitFor(() => {
      expect(printSpy).toHaveBeenCalled();
    });
    const oneColTab = await screen.findByRole('tab', { name: '1-Col' });
    expect(oneColTab.getAttribute('aria-selected')).toBe('true');

    // Open a footnote popover in Preview and press Escape: popover closes & stays in Preview (does not exit to Write)
    const fnBtn = screen.getByRole('button', { name: 'Footnote 1' });
    fireEvent.click(fnBtn);
    expect(document.body.querySelector('.pv-footnote-popover')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.body.querySelector('.pv-footnote-popover')).toBeNull();
    // Still in Preview mode (Write button visible)
    expect(screen.getByRole('button', { name: /Write/i })).toBeTruthy();
  });

  it('prefers newer WAL preferences over stale IndexedDB preferences on boot', async () => {
    recoveryMirror.writePreferences({
      ...DEFAULT_PREFERENCES,
      previewColumns: 2,
      updatedAt: 2000,
    });
    vi.spyOn(idbStore, 'getPreferences').mockResolvedValue({
      ...DEFAULT_PREFERENCES,
      previewColumns: 1,
      updatedAt: 1000,
    });

    const boot = await storageManager.boot();
    expect(boot.preferences.previewColumns).toBe(2);
  });

  it('enforces viewport, print, and flex-shrink CSS constraints against overflow', () => {
    const appCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/app.css'), 'utf8');
    const previewCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/preview.css'), 'utf8');
    const editorTheme = fs.readFileSync(path.join(REPO_ROOT, 'src/editor/editorTheme.ts'), 'utf8');

    expect(appCss).not.toMatch(/\.app-shell\s*\{[^}]*100v[hw]/);
    expect(appCss).toMatch(/\.revise-zen-canvas\s*\{[^}]*overflow-x:\s*hidden/);
    expect(appCss).toMatch(
      /@media\s*\(max-width:\s*720px\)\s*\{\s*\.export-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    );

    const cmContentBlock = editorTheme.match(/'\.cm-content':\s*\{[^}]*\}/)?.[0] ?? '';
    expect(cmContentBlock).toContain("minWidth: '0'");
    expect(cmContentBlock).toContain("maxWidth: '100%'");

    expect(previewCss).toMatch(/\.sheet-two-columns\s*\{[^}]*column-width:\s*240px/);
    expect(previewCss).toMatch(
      /\.sheet-two-columns\s+\.pv-table-wrap\.is-wide-table\s*\{[^}]*column-span:\s*all/,
    );
    expect(previewCss).toMatch(/@media print\s*\{[\s\S]*--paper-ink-strong:\s*#000000\s*!important/);
    expect(previewCss).toMatch(/@media print\s*\{[\s\S]*--accent:\s*#0066cc\s*!important/);
  });
});
