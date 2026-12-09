import { describe, expect, it, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { App } from '../src/App';
import { PreviewRenderer } from '../src/preview/PreviewRenderer';
import { parseAcademicMarkdown } from '../src/core/parser';
import {
  resolveFigureWidthCss,
  resolveFigureWidthLatex,
} from '../src/core/utils/figureWidth';
import type { LocalAsset } from '../src/types/document';

describe('Figure width parsing and clamping', () => {
  it('resolves percentage and LaTeX fractional widths and clamps overflow values', () => {
    expect(resolveFigureWidthCss('80%')).toBe('80%');
    expect(resolveFigureWidthCss('160%')).toBe('100%');
    expect(resolveFigureWidthCss('2%')).toBe('10%');
    expect(resolveFigureWidthCss('0.75\\linewidth')).toBe('75%');
    expect(resolveFigureWidthCss('0.6\\textwidth')).toBe('60%');
    expect(resolveFigureWidthCss('0.8linewidth')).toBe('80%');
    expect(resolveFigureWidthCss('1.5\\linewidth')).toBe('100%');
    expect(resolveFigureWidthCss('invalid')).toBeUndefined();

    expect(resolveFigureWidthLatex(undefined)).toBe('0.85\\linewidth');
    expect(resolveFigureWidthLatex('150%')).toBe('1.00\\linewidth');
    expect(resolveFigureWidthLatex('0.8linewidth')).toBe('0.80\\linewidth');
    expect(resolveFigureWidthLatex('0.5\\textwidth')).toBe('0.50\\textwidth');
  });
});

describe('Preview column, table, math, figure, and footnote viewport behavior', () => {
  it('renders equations, wide/narrow tables, and clamped figure widths cleanly', () => {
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
      <PreviewRenderer
        parsed={parsed}
        bibMap={new Map()}
        bibliographyStyle="authoryear"
        assets={assets}
      />,
    );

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
    // Caption stays outside horizontal scroll wrapper
    expect(tableWraps[0].querySelector('.pv-table-scroll > .pv-booktabs')).not.toBeNull();
    expect(tableWraps[0].querySelector('.pv-table-scroll .pv-table-caption')).toBeNull();

    const imgs = container.querySelectorAll<HTMLImageElement>('.pv-figure img');
    expect(imgs).toHaveLength(2);
    expect(imgs[0].style.width).toBe('100%');
    expect(imgs[1].style.width).toBe('60%');
  });

  it('portals footnote popover to body with viewport-clamped fixed positioning and closes on Escape', () => {
    const parsed = parseAcademicMarkdown('Some claim.[^note]\n\n[^note]: Clamped footnote text.');
    Object.defineProperty(window, 'innerWidth', { value: 400, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true });

    const { container } = render(
      <PreviewRenderer
        parsed={parsed}
        bibMap={new Map()}
        bibliographyStyle="authoryear"
        assets={new Map()}
      />,
    );

    const btn = screen.getByRole('button', { name: 'Footnote 1' });
    vi.spyOn(btn, 'getBoundingClientRect').mockReturnValue({
      x: 5,
      y: 40,
      left: 5,
      right: 20,
      top: 40,
      bottom: 56,
      width: 15,
      height: 16,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.click(btn);

    // Popover should be portaled to document.body (outside .pv-footnote-anchor)
    expect(container.querySelector('.pv-footnote-popover')).toBeNull();
    const popover = document.body.querySelector<HTMLElement>('.pv-footnote-popover');
    expect(popover).not.toBeNull();
    expect(popover?.style.position).toBe('fixed');
    expect(parseFloat(popover?.style.left || '0')).toBeGreaterThanOrEqual(12);
    // Near top edge (top=40 < 140) flips below the anchor
    expect(popover?.style.top).toBe('64px');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.body.querySelector('.pv-footnote-popover')).toBeNull();
  });
});

describe('Two-column state persistence and stylesheet constraints', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('preserves 2-Col selection across Write/Preview switches and syncs default Export layout', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview/i })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    const twoColTab = await screen.findByRole('tab', { name: '2-Col' });
    fireEvent.click(twoColTab);
    expect(twoColTab.getAttribute('aria-selected')).toBe('true');

    // Return to Write, then back to Preview — 2-Col should persist
    fireEvent.click(screen.getByRole('button', { name: /Write/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview/i })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));
    const twoColTabAgain = await screen.findByRole('tab', { name: '2-Col' });
    expect(twoColTabAgain.getAttribute('aria-selected')).toBe('true');

    // Open Export modal — should default to two-column LaTeX output
    fireEvent.click(screen.getByRole('button', { name: /Export/i }));
    await waitFor(() => {
      expect(screen.getByText(/\\documentclass\[11pt,twocolumn\]\{article\}/)).toBeTruthy();
    });
  });

  it('enforces viewport, column, and flex-shrink CSS constraints against overflow', () => {
    const appCss = fs.readFileSync(path.resolve('src/styles/app.css'), 'utf8');
    const previewCss = fs.readFileSync(path.resolve('src/styles/preview.css'), 'utf8');
    const editorTheme = fs.readFileSync(path.resolve('src/editor/editorTheme.ts'), 'utf8');

    // Avoid 100vh/100vw overflow on .app-shell
    expect(appCss).not.toMatch(/\.app-shell\s*\{[^}]*100v[hw]/);
    expect(appCss).toMatch(/\.revise-zen-canvas\s*\{[^}]*overflow-x:\s*hidden/);
    expect(appCss).toMatch(/@media\s*\(max-width:\s*720px\)\s*\{\s*\.export-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);

    // CodeMirror content flex-shrink / width clamp
    expect(editorTheme).toMatch(/\.cm-content[\s\S]*minWidth:\s*'0'/);
    expect(editorTheme).toMatch(/\.cm-content[\s\S]*maxWidth:\s*'100%'/);

    // Responsive 2-column layout and wide table span
    expect(previewCss).toMatch(/\.sheet-two-columns\s*\{[^}]*column-width:\s*240px/);
    expect(previewCss).toMatch(/\.sheet-two-columns\s+\.pv-table-wrap\.is-wide-table\s*\{[^}]*column-span:\s*all/);
  });
});
