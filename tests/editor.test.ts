import { createElement, type ComponentProps } from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import {
  acceptCompletion,
  completionStatus,
  currentCompletions,
  setSelectedCompletion,
  startCompletion,
} from '@codemirror/autocomplete';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseAcademicMarkdown } from '../src/core/parser';
import { ReviseEditor } from '../src/editor/ReviseEditor';
import { parsedDocumentField } from '../src/editor/livePreviewPlugin';
import type { BibEntry } from '../src/types/document';

vi.mock('../src/core/parser', async (importOriginal) => {
  const parser = await importOriginal<typeof import('../src/core/parser')>();
  return { ...parser, parseAcademicMarkdown: vi.fn(parser.parseAcademicMarkdown) };
});

beforeAll(() => {
  // JSDOM does not implement the Range geometry CodeMirror uses for measurement.
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(() => vi.restoreAllMocks());

const bibEntries: BibEntry[] = ['alpha', 'beta.2024/data+test:_-'].map((key) => ({
  key,
  authors: [key === 'alpha' ? 'A. Smith' : 'B. Jones'],
  year: '2024',
  title: 'A paper',
  venue: '',
  fields: {},
  type: 'article',
  raw: '',
}));

type EditorProps = ComponentProps<typeof ReviseEditor>;
let nextDocumentId = 1;

function mountEditor(body: string, overrides: Partial<EditorProps> = {}) {
  let props: EditorProps = {
    documentId: `editor-test-${nextDocumentId++}`,
    body,
    bibliographyStyle: 'authoryear',
    bibEntries,
    assets: [],
    fontSizePx: 16,
    rawMode: false,
    onChangeBody: vi.fn(),
    onDropImageFile: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
  const result = render(createElement(ReviseEditor, props));
  const view = () => EditorView.findFromDOM(result.container.querySelector<HTMLElement>('.cm-editor')!)!;
  return {
    ...result,
    get props() { return props; },
    get view() { return view(); },
    get canvas() { return result.container.querySelector<HTMLElement>('.revise-zen-canvas')!; },
    update(next: Partial<EditorProps>) {
      props = { ...props, ...next };
      result.rerender(createElement(ReviseEditor, props));
    },
  };
}

function select(view: EditorView, anchor: number, head = anchor) {
  view.dispatch({ selection: { anchor, head } });
}

function startAt(view: EditorView, position = view.state.doc.length) {
  select(view, position);
  expect(startCompletion(view)).toBe(true);
}

async function complete(view: EditorView, label: string) {
  await waitFor(() => {
    expect(completionStatus(view.state)).toBe('active');
    expect(currentCompletions(view.state).map((option) => option.label)).toContain(label);
  });
  const index = currentCompletions(view.state).findIndex((option) => option.label === label);
  view.dispatch({ effects: setSelectedCompletion(index) });
  await waitFor(() => expect(acceptCompletion(view)).toBe(true));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const image = new File(['png'], 'example.png', { type: 'image/png' });

function pasteImage(view: EditorView, files = [image]) {
  expect(fireEvent.paste(view.contentDOM, {
    clipboardData: { items: files.map((file) => ({ type: file.type, getAsFile: () => file })) },
  })).toBe(false);
}

describe('live preview decorations', () => {
  it('handles typing empty code spans and links while selection moves in and out', () => {
    const { view } = mountEditor('Text\n');
    for (const character of '`` []() `ok` [ok](url)') {
      view.dispatch({
        changes: { from: view.state.doc.length, insert: character },
        selection: { anchor: view.state.doc.length + 1 },
        userEvent: 'input.type',
      });
    }
    select(view, 0);
    expect(view.contentDOM.textContent).toContain('`` []()');
    expect(view.contentDOM.querySelector('.cm-live-inline-code')?.textContent).toBe('ok');
    expect(view.contentDOM.querySelector('.cm-live-link')?.textContent).toBe('ok');
  });

  it('shares a single parse with autocomplete across selection and context changes', async () => {
    const parser = vi.mocked(parseAcademicMarkdown);
    parser.mockClear();
    const editor = mountEditor('## A heading {#sec:heading}\n\nSee [@sec:hea');
    const parsed = editor.view.state.field(parsedDocumentField);
    expect(parser).toHaveBeenCalledTimes(1);
    select(editor.view, 4);
    editor.update({ rawMode: true, bibliographyStyle: 'numeric' });
    startAt(editor.view);
    await waitFor(() => expect(currentCompletions(editor.view.state)[0]?.label).toBe('sec:heading'));
    expect(editor.view.state.field(parsedDocumentField)).toBe(parsed);
    expect(parser).toHaveBeenCalledTimes(1);
    editor.view.dispatch({ changes: { from: 0, insert: '\n' } });
    expect(parser).toHaveBeenCalledTimes(2);
    expect(editor.view.state.field(parsedDocumentField)).not.toBe(parsed);
  });

  it('keeps the source editable after a parser exception and recovers on the next edit', () => {
    vi.mocked(parseAcademicMarkdown).mockImplementationOnce(() => { throw new Error('Parser failed'); });
    const editor = mountEditor('Opening\n\n$$x$$');
    expect(editor.view.state.field(parsedDocumentField)).toBeNull();
    expect(editor.view.contentDOM.querySelector('.cm-live-math-block')).toBeNull();
    editor.view.dispatch({ changes: { from: 0, insert: 'a' } });
    expect(editor.view.state.field(parsedDocumentField)).not.toBeNull();
    expect(editor.view.contentDOM.querySelector('.cm-live-math-block .katex')).not.toBeNull();
  });

  it('renders display math without brace labels in editing and reading modes', () => {
    const doc = 'Start\n\n$$\nx^2 {#eq:power}\n$$\n\n$$ y $$ {#eq:single}\n\nAfter';
    const { view } = mountEditor(doc);
    expect(view.contentDOM.querySelectorAll('.cm-live-math-block')).toHaveLength(2);
    expect(view.contentDOM.querySelectorAll('.katex-error, .cm-live-math-error')).toHaveLength(0);
    expect(view.contentDOM.querySelector<HTMLElement>('.cm-live-math-number')?.title).toBe('\\label{eq:power}');
    expect(view.contentDOM.textContent).toContain('After');
    select(view, doc.indexOf('x^2'));
    const preview = view.contentDOM.querySelector('.cm-live-math-block-editing-preview');
    expect(preview?.querySelector('annotation')?.textContent).toBe('x^2');
  });

  it.each(['$$x$$', '$$\nx\n$$'])('keeps text after the closing display math fence in %s', (math) => {
    const doc = `Start\n\n${math} {#eq:x} See **notes** [@alpha].\n\nEnd`;
    const { view } = mountEditor(doc);
    function expectTail() {
      expect(view.contentDOM.querySelector('.cm-live-math-block annotation')?.textContent).toBe('x');
      expect(view.contentDOM.querySelector('.cm-live-strong')?.textContent).toBe('notes');
      expect(view.contentDOM.querySelector('.cm-live-chip-citation')?.textContent).toBe('(Smith, 2024)');
      expect(view.contentDOM.textContent).toContain('See');
    }
    expectTail();
    select(view, doc.indexOf('See') + 1);
    expectTail();
    expect(view.contentDOM.querySelector('.cm-live-math-block-editing-preview')).toBeNull();
    select(view, doc.indexOf('x'));
    expectTail();
    expect(view.contentDOM.querySelector('.cm-live-math-block-editing-preview')).not.toBeNull();
  });

  it('keeps inline markup literal within tilde fences', () => {
    const { view } = mountEditor('Start\n\n~~~~text\n~~~\n**literal** $x$ [@alpha]\n~~~~\n\n**bold**');
    expect(view.contentDOM.querySelectorAll('.cm-live-code-fence')).toHaveLength(2);
    const code = Array.from(view.contentDOM.querySelectorAll('.cm-live-code-line'));
    expect(code.map((line) => line.textContent)).toEqual(['~~~', '**literal** $x$ [@alpha]']);
    expect(view.contentDOM.querySelector('.cm-live-math-inline')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-live-strong')?.textContent).toBe('bold');
  });

  it('keeps quoted directives from styling the following unquoted lines', () => {
    const { view } = mountEditor('Start\n\n> ::: theorem\n> A theorem.\n> :::\n\nOutside\n\n::: proof\nProof body\n:::');
    const lines = Array.from(view.contentDOM.querySelectorAll('.cm-line'));
    expect(lines.find((line) => line.textContent === '::: theorem')?.classList.contains('cm-live-blockquote')).toBe(true);
    expect(lines.find((line) => line.textContent === 'Outside')?.classList.contains('cm-live-dir-line')).toBe(false);
    expect(lines.find((line) => line.textContent === 'Proof body')?.classList.contains('cm-live-dir-proof')).toBe(true);
  });

  it('keeps escaped, math, and code pipes within cells in tables with optional outer pipes', () => {
    const doc = 'Start\n\nLeft\\|right | Center | Right\n- | :-: | -:\n`a|b` | $x|y$ | End\\|\n\nAfter';
    const { view } = mountEditor(doc);
    const cells = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('thead th'));
    expect(cells.map((cell) => [cell.textContent, cell.style.textAlign])).toEqual([
      ['Left|right', 'left'], ['Center', 'center'], ['Right', 'right'],
    ]);
    const row = view.contentDOM.querySelector<HTMLTableRowElement>('tbody tr')!;
    expect(row.cells[0].querySelector('code')?.textContent).toBe('a|b');
    expect(row.cells[1].querySelector('annotation')?.textContent).toBe('x|y');
    expect(row.cells[2].textContent).toBe('End|');
    expect(view.contentDOM.textContent).toContain('After');
  });

  it('uses the shared parser numbering for table captions without inventing a duplicate number', () => {
    const doc = [
      'Start',
      'First | Header\n- | -\na | b\nTable: First',
      '| Second | Header |\n| --- | --- |\n| a | b |\nTable: Second',
      'Third | Header\n- | -\na | b\nTable: Third',
    ].join('\n\n');
    const { view } = mountEditor(doc);
    const tables = view.state.field(parsedDocumentField)!.blocks.filter((block) => block.type === 'table');
    const captions = Array.from(view.contentDOM.querySelectorAll('.cm-live-table-caption strong'));
    expect(captions.map((caption) => caption.textContent)).toEqual(
      ['First', 'Second', 'Third'].map((name) => {
        const table = tables.find((block) => block.rawCaption === name);
        return table ? `Table ${table.number}:` : 'Table:';
      }),
    );
  });

  it('renders raw HTML in table cells and captions as literal text', () => {
    const html = '<img src="example.png">';
    const { view } = mountEditor(`Start\n\n| Header |\n| --- |\n| ${html} |\nTable: ${html}`);
    const table = view.contentDOM.querySelector('.cm-live-table-wrap')!;
    expect(table.querySelector('img')).toBeNull();
    expect(table.querySelector('td')?.textContent).toBe(html);
    expect(table.querySelector('.cm-live-table-caption')?.textContent).toBe(`Table 1: ${html}`);
  });

  it('reuses table and figure DOM across offset changes and refreshes changed references', () => {
    const doc = [
      'Start',
      '![Caption [@alpha]](data:image/png;base64,YQ==)',
      '| Header |\n| --- |\n| [@alpha] |\nTable: Caption',
      'End',
    ].join('\n\n');
    const editor = mountEditor(doc);
    const { view } = editor;
    const figure = view.contentDOM.querySelector('.cm-live-figure')!;
    const img = figure.querySelector('img');
    const table = view.contentDOM.querySelector('.cm-live-booktabs');
    expect(img).not.toBeNull();
    expect(table).not.toBeNull();
    view.dispatch({ changes: { from: 0, insert: 'Earlier\n' } });
    expect(view.contentDOM.querySelector('.cm-live-figure img')).toBe(img);
    expect(view.contentDOM.querySelector('.cm-live-booktabs')).toBe(table);

    fireEvent.mouseDown(figure);
    const body = view.state.doc.toString();
    expect(view.state.selection.main.head).toBe(body.indexOf('!['));
    const tableWrap = view.contentDOM.querySelector('.cm-live-table-wrap')!;
    fireEvent.mouseDown(tableWrap.querySelector('td')!);
    expect(view.state.selection.main.head).toBe(body.indexOf('| Header'));

    select(view, 0);
    const updatedEntries = [{ ...bibEntries[0], year: '2025' }, bibEntries[1]];
    editor.update({ body, bibEntries: updatedEntries });
    expect(view.contentDOM.querySelector('figcaption .cm-live-chip')?.textContent).toBe('(Smith, 2025)');
    expect(view.contentDOM.querySelector('td .cm-live-chip')?.textContent).toBe('(Smith, 2025)');
  });

  it('renders nested citations, code, links, and math without interpreting prices as math', () => {
    const doc = [
      'Start',
      '',
      '## Heading {#sec:heading}',
      '',
      '**Costs $5 and $10, formula $a ** b$, `*literal*`, and [@beta.2024/data+test:_-].**',
      '*See [a link to [@sec:heading] and `code`](https://example.test/path_(x)).*',
      '',
      '![**Rates $5 and $10** [@alpha; @beta.2024/data+test:_-] and [the result [@sec:heading]](url) $3+4$](missing.png)',
    ].join('\n');
    const { view } = mountEditor(doc);
    expect(view.contentDOM.querySelectorAll('.cm-live-math-inline')).toHaveLength(1);
    expect(view.contentDOM.querySelector('.cm-live-math-inline annotation')?.textContent).toBe('a ** b');
    expect(view.contentDOM.querySelector('.cm-live-strong')?.textContent).toContain('Costs $5 and $10');
    expect(view.contentDOM.querySelector('.cm-live-inline-code')?.textContent).toBe('*literal*');
    expect(view.contentDOM.querySelector('.cm-live-chip-citation')?.textContent).toBe('(Jones, 2024)');
    expect(view.contentDOM.querySelector('.cm-live-chip-ref')?.textContent).toBe('Section 1.1');
    expect(view.contentDOM.querySelector('.cm-live-link')?.textContent).toContain('a link to');
    const caption = view.contentDOM.querySelector('figcaption')!;
    expect(caption.querySelector('strong:nth-of-type(2)')?.textContent).toBe('Rates $5 and $10');
    expect(caption.querySelector('.cm-live-chip-citation')?.textContent).toBe('(Smith, 2024; Jones, 2024)');
    expect(caption.querySelector('.cm-live-link .cm-live-chip-ref')?.textContent).toBe('Section 1.1');
    expect(caption.querySelectorAll('.katex')).toHaveLength(1);
    expect(caption.querySelector('annotation')?.textContent).toBe('3+4');
  });

  it('preserves nested emphasis and keeps unmatched bold markers inside emphasis', () => {
    const { view } = mountEditor('Start\n\n**a *b* c**\n\n*a **b c*');
    const [nested, unmatched] = view.contentDOM.querySelectorAll('.cm-live-em');
    expect(nested.textContent).toBe('b');
    expect(nested.closest('.cm-live-strong')).not.toBeNull();
    expect(unmatched.textContent).toBe('a **b c');
  });

  it('styles indented and quoted headings without hiding the editable heading source', () => {
    const doc = 'Start\n\n  ## Indented\n\n> ## Quoted';
    const { view } = mountEditor(doc);
    const indented = Array.from(view.contentDOM.querySelectorAll('.cm-live-h')).find((line) => line.textContent?.includes('Indented'));
    const quoted = view.contentDOM.querySelector('.cm-live-blockquote.cm-live-h');
    expect(indented?.textContent).toContain('Indented');
    expect(quoted?.textContent).toContain('Quoted');
    expect(quoted?.textContent).not.toContain('> ##');
    select(view, doc.indexOf('Quoted'));
    expect(view.contentDOM.querySelector('.cm-live-blockquote.cm-live-h')?.textContent).toBe('> ## Quoted');
  });

  it('renders math followed by digits and LaTeX citations with two notes', () => {
    const { view } = mountEditor('Start\n\n$x$5 and $a+b$2 cost $5 and $10. \\citep[see][p. 5]{alpha}');
    const formulas = Array.from(view.contentDOM.querySelectorAll('.cm-live-math-inline annotation'));
    expect(formulas.map((annotation) => annotation.textContent)).toEqual(['x', 'a+b']);
    expect(view.contentDOM.textContent).toContain('cost $5 and $10');
    expect(view.contentDOM.querySelector('.cm-live-chip-citation')?.textContent).toBe('(see Smith, 2024, p. 5)');
  });

  it('remeasures figure widgets on both image load and error', () => {
    const { view } = mountEditor('Start\n\n![Caption [@alpha]](data:image/png;base64,YQ==)');
    const imageElement = view.contentDOM.querySelector('.cm-live-figure img')!;
    const measure = vi.spyOn(view, 'requestMeasure');
    fireEvent.load(imageElement);
    fireEvent.error(imageElement);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('reuses the rule DOM on selection changes and reveals its source when clicked', () => {
    const doc = 'Start\n\n---\n\nEnd';
    const { view } = mountEditor(doc);
    const hr = view.contentDOM.querySelector('hr.cm-live-hr')!;
    select(view, doc.length);
    expect(view.contentDOM.querySelector('.cm-live-hr')).toBe(hr);
    fireEvent.mouseDown(hr);
    expect(view.state.selection.main.head).toBe(doc.indexOf('---'));
    expect(view.contentDOM.querySelector('hr.cm-live-hr')).toBeNull();
    expect(view.contentDOM.textContent).toContain('---');
  });

  it('renders inline images in paragraphs and tables, rejects remote/non-image URLs, and remeasures on load/error', () => {
    const documentId = `editor-inline-img-${nextDocumentId++}`;
    const dataUrl = 'data:image/png;base64,YQ==';
    const doc = [
      'Start',
      '',
      'See ![Local icon](figures/icon.png) and ![Remote](https://example.com/a.png) here.',
      '',
      '![Blocked](data:text/html,<h1>x</h1>)',
      '',
      '| Icon |',
      '| --- |',
      '| ![Cell icon](figures/icon.png) |',
    ].join('\n');
    const { view } = mountEditor(doc, {
      documentId,
      assets: [{
        id: 'asset-icon',
        documentId,
        filename: 'figures/icon.png',
        mimeType: 'image/png',
        dataUrl,
        sizeBytes: 2,
        createdAt: 0,
      }],
    });
    const inlineImages = Array.from(view.contentDOM.querySelectorAll<HTMLImageElement>('img.cm-live-inline-image'));
    expect(inlineImages).toHaveLength(2);
    expect(inlineImages.map((img) => [img.alt, img.getAttribute('src')])).toEqual([
      ['Local icon', dataUrl],
      ['Cell icon', dataUrl],
    ]);
    expect(view.contentDOM.querySelector('.cm-live-inline-image-fallback')?.textContent).toBe('Remote');
    expect(view.contentDOM.querySelector('.cm-live-figure img')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-live-figure-placeholder')?.textContent).toContain('data:text/html');

    const measure = vi.spyOn(view, 'requestMeasure');
    fireEvent.load(inlineImages[0]);
    fireEvent.error(inlineImages[0]);
    expect(measure).toHaveBeenCalledTimes(2);
  });

  it('decorates list markers, footnote definitions, escapes, unnumbered spaced math, callout/warning headers, and mixed refs', () => {
    const doc = [
      'Start',
      '',
      '## Intro {#sec:intro}',
      '',
      '- Bullet item with \\*escaped\\* text[^n1]',
      '1. Ordered item referencing [@sec:intro; @alpha]',
      '',
      '$$ * x^2 $$',
      '',
      '::: warning',
      'Watch out.',
      ':::',
      '',
      '[^n1]: Footnote body with $y=1$.',
    ].join('\n');
    const { view } = mountEditor(doc);
    expect(view.contentDOM.querySelector('.cm-live-list-bullet')?.textContent).toBe('•');
    expect(view.contentDOM.querySelector('.cm-live-list-marker')?.textContent).toBe('1.');
    expect(view.contentDOM.textContent).toContain('with *escaped* text');
    expect(view.contentDOM.querySelector('.cm-live-chip-ref')?.textContent).toBe('Section 1.1; (Smith, 2024)');
    const mathBlock = view.contentDOM.querySelector('.cm-live-math-block')!;
    expect(mathBlock.querySelector('.cm-live-math-number')).toBeNull();
    expect(mathBlock.querySelector('annotation')?.textContent).toBe('x^2');
    expect(view.contentDOM.querySelector('.cm-live-directive-header-warning .cm-live-directive-period')?.textContent).toBe('');
    expect(view.contentDOM.querySelector('.cm-live-footnote-num')?.textContent).toBe('1. ');

    select(view, doc.indexOf('[^n1]:'));
    expect(view.contentDOM.querySelector('.cm-live-footnote-num')).toBeNull();
    expect(view.contentDOM.textContent).toContain('[^n1]:');
  });

  it('renders frontmatter below # Title, syncs abstract citation order, shows References, and toggles cleanly with rawMode', () => {
    const onChangeMetadata = vi.fn();
    const metadata = {
      title: 'Parity Paper',
      authors: [{ name: 'Ada Lovelace', affiliation: 'Analytical Engine Lab', email: 'ada@example.org', corresponding: true }],
      date: '2026-12-09',
      abstract: 'Abstract cites [@alpha] with $E=mc^2$.',
      keywords: [],
      bibliographyStyle: 'numeric' as const,
    };
    const body = '# Parity Paper\n\nBody cites [@beta.2024/data+test:_-].\n';
    const editor = mountEditor(body, {
      metadata,
      bibliographyStyle: 'numeric',
      onChangeMetadata,
    });
    const { container, view } = editor;

    // Frontmatter is portaled into the CodeMirror slot immediately below `# Parity Paper`
    const slot = view.contentDOM.querySelector('.cm-live-frontmatter-slot');
    expect(slot).not.toBeNull();
    expect(slot?.textContent).toContain('Ada Lovelace†');
    expect(slot?.textContent).toContain('Analytical Engine Lab');
    expect(slot?.querySelector<HTMLInputElement>('.zen-date-input')?.value).toBe('2026-12-09');
    expect(slot?.querySelector('.zen-abstract .pv-citation')?.textContent).toBe('[1]');
    expect(slot?.querySelector('.zen-abstract .katex')).not.toBeNull();

    // Body citation is numbered [2] because Abstract cited [1]
    expect(view.contentDOM.querySelector('.cm-live-chip-citation')?.textContent).toBe('[2]');

    // References footer shows [1] alpha then [2] beta
    const refItems = Array.from(container.querySelectorAll('.zen-references li'));
    expect(refItems).toHaveLength(2);
    expect(refItems[0].textContent).toMatch(/^\[1\].*Smith/);
    expect(refItems[1].textContent).toMatch(/^\[2\].*Jones/);

    // Toggling rawMode moves frontmatter outside CodeMirror without losing it
    editor.update({ rawMode: true });
    expect(view.contentDOM.querySelector('.cm-live-frontmatter-slot')).toBeNull();
    expect(container.querySelector('.zen-frontmatter')?.textContent).toContain('Ada Lovelace†');

    // Returning to live mode puts frontmatter back below `# Parity Paper`
    editor.update({ rawMode: false });
    expect(view.contentDOM.querySelector('.cm-live-frontmatter-slot .zen-frontmatter')).not.toBeNull();
  });
});

describe('academic autocomplete', () => {
  it('allows Enter on the bare closing fence of a directive', async () => {
    const body = '::: theorem {#thm:x}\nText\n:::';
    const { view } = mountEditor(body);
    startAt(view);
    await waitFor(() => expect(completionStatus(view.state)).toBeNull());
    fireEvent.keyDown(view.contentDOM, { key: 'Enter' });
    expect(view.state.doc.toString()).toBe(body + '\n');
  });

  it.each([
    ['\\fra', '\\frac', '\\frac{}{}', '\\frac{'.length],
    ['\\nor', '\\norm', '\\norm{}', '\\norm{'.length],
    ['\\inne', '\\inner', '\\inner{}{}', '\\inner{'.length],
    ['\\sq', '\\sqrt', '\\sqrt{}', '\\sqrt{'.length],
    ['\\beg', '\\begin{align}', '\\begin{align}\n  \n\\end{align}', '\\begin{align}\n  '.length],
    ['::: theo', '::: theorem', '::: theorem {#thm:main "Theorem Title"}\n\n:::', '::: theorem {#thm:main "Theorem Title"}\n'.length],
  ])('puts the cursor inside the first field for %s', async (body, label, inserted, cursor) => {
    const { view } = mountEditor(body);
    startAt(view);
    await complete(view, label);
    expect(view.state.doc.toString()).toBe(inserted);
    expect(view.state.selection.main.head).toBe(cursor);
  });

  it('tabs from the numerator to the denominator', async () => {
    const { view } = mountEditor('\\fra');
    startAt(view);
    await complete(view, '\\frac');
    fireEvent.keyDown(view.contentDOM, { key: 'Tab' });
    expect(view.state.selection.main.head).toBe('\\frac{}{'.length);
  });

  it.each([
    ['[@alpha; @beta.', '', '[@alpha; @beta.2024/data+test:_-]'],
    ['[@alpha, p. 5; @bet', 'a]', '[@alpha, p. 5; @beta.2024/data+test:_-]'],
    ['[@b', 'ogus]', '[@beta.2024/data+test:_-]'],
    ['[@bet', ', p. 5]', '[@beta.2024/data+test:_-, p. 5]'],
    ['\\cite{alpha, beta.', '}', '\\cite{alpha, beta.2024/data+test:_-}'],
    ['\\cite[p. 5]{bet', '}', '\\cite[p. 5]{beta.2024/data+test:_-}'],
    ['\\citep[see][p. 5]{bet', '}', '\\citep[see][p. 5]{beta.2024/data+test:_-}'],
  ])('completes only the current key in %s', async (prefix, suffix, completed) => {
    const { view } = mountEditor(prefix + suffix);
    startAt(view, prefix.length);
    await complete(view, bibEntries[1].key);
    expect(view.state.doc.toString()).toBe(completed);
    expect(view.state.selection.main.head).toBe(completed.indexOf(bibEntries[1].key) + bibEntries[1].key.length);
  });

  it.each(['\\ref', '\\eqref'])('offers equation targets in %s and omits empty equation numbers', async (command) => {
    const parser = vi.mocked(parseAcademicMarkdown);
    const implementation = parser.getMockImplementation()!;
    parser.mockImplementationOnce((body) => {
      const parsed = implementation(body);
      parsed.labels.set('eq:unnumbered', {
        label: 'eq:unnumbered', kind: 'equation', prefix: 'Equation', number: '', line: 3,
      });
      return parsed;
    });
    const prefix = `Start\n\n$$* x $$\n\nSee [@eq:unnumbered].\n\n${command}{eq:un`;
    const { view } = mountEditor(prefix + '}');
    expect(view.contentDOM.querySelector('.cm-live-chip-ref')?.textContent).toBe('Equation');
    startAt(view, prefix.length);
    await waitFor(() => expect(currentCompletions(view.state)[0]?.detail).toBe('Equation'));
    await complete(view, 'eq:unnumbered');
    expect(view.state.doc.toString()).toContain(`${command}{eq:unnumbered}`);
  });

  it.each(['C:\\Documents ', 'word'])('offers LaTeX command completion after %s', async (prefix) => {
    const { view } = mountEditor(prefix + '\\fra');
    startAt(view);
    await complete(view, '\\frac');
    expect(view.state.doc.toString()).toBe(prefix + '\\frac{}{}');
  });

  it.each([
    ['```tex\n\\fra', ''],
    ['~~~tex\n[@al', '\n~~~'],
    ['> ```tex\n> \\fra', '\n> ```'],
    ['``\\fra', '``'],
    ['`[@al', ''],
    ['C:\\Documents\\frac', ''],
    ['\\\\server\\frac', ''],
  ])('does not offer completions in %s', async (prefix, suffix) => {
    const { view } = mountEditor(prefix + suffix);
    startAt(view, prefix.length);
    await waitFor(() => expect(completionStatus(view.state)).toBeNull());
  });
});

describe('editor state and attachments', () => {
  it('restores history, cursor selection, and canvas scroll after switching documents and remounting', () => {
    const first = mountEditor('Original');
    first.view.dispatch({ changes: { from: 0, insert: 'Edited ' }, userEvent: 'input.type' });
    select(first.view, 6, 3);
    first.canvas.scrollTop = 370;
    const props = { ...first.props, body: 'Edited Original' };
    first.update({ documentId: 'other-document', body: 'Other text' });
    expect(first.canvas.scrollTop).toBe(0);
    first.canvas.scrollTop = 90;
    first.update(props);
    expect(first.canvas.scrollTop).toBe(370);
    expect(first.view.state.selection.main).toMatchObject({ anchor: 6, head: 3 });
    first.unmount();

    const onChangeBody = vi.fn();
    const restored = mountEditor(props.body, { documentId: props.documentId, onChangeBody });
    expect(restored.canvas.scrollTop).toBe(370);
    expect(restored.view.state.selection.main).toMatchObject({ anchor: 6, head: 3 });
    expect(undo(restored.view)).toBe(true);
    expect(restored.view.state.doc.toString()).toBe('Original');
    expect(onChangeBody).toHaveBeenCalledWith('Original');
  });

  it.each([false, true])('maps undo past external body sync (while unmounted = %s)', (unmounted) => {
    let editor = mountEditor('First\nOld snapshot text');
    editor.view.dispatch({ changes: { from: 0, insert: 'Edit ' }, userEvent: 'input.type' });
    select(editor.view, 2, editor.view.state.doc.length);
    const originalProps = editor.props;
    const replacement = 'Edit First\nRestored';
    if (unmounted) {
      editor.unmount();
      editor = mountEditor(replacement, { ...originalProps, body: replacement });
    } else {
      editor.update({ body: replacement });
    }
    expect(editor.view.state.selection.main).toMatchObject({ anchor: 2, head: replacement.length });
    expect(originalProps.onChangeBody).toHaveBeenCalledTimes(1);
    expect(undo(editor.view)).toBe(true);
    expect(editor.view.state.doc.toString()).toBe('First\nRestored');
    expect(undo(editor.view)).toBe(false);
  });

  it('does not add a body-only undo step when restoring with no earlier edits', () => {
    const editor = mountEditor('Current');
    editor.update({ body: 'Restored' });
    expect(undo(editor.view)).toBe(false);
    expect(editor.view.state.doc.toString()).toBe('Restored');
    expect(editor.props.onChangeBody).not.toHaveBeenCalled();
  });

  it.each([false, true])('maps selections through edits above them during external sync (unmounted = %s)', (unmounted) => {
    const body = 'Introduction\nMiddle\nLast line';
    const prefix = 'Extra\n';
    const editor = mountEditor(body);
    const start = body.indexOf('Last');
    select(editor.view, start + 4, start);
    if (unmounted) {
      editor.unmount();
      const restored = mountEditor(prefix + body, { ...editor.props, body: prefix + body });
      expect(restored.view.state.selection.main).toMatchObject({
        anchor: start + prefix.length + 4, head: start + prefix.length,
      });
    } else {
      editor.update({ body: prefix + body });
      expect(editor.view.state.selection.main).toMatchObject({
        anchor: start + prefix.length + 4, head: start + prefix.length,
      });
    }
  });

  it('maps a pasted image selection through edits and ignores subsequent cursor movement', async () => {
    const upload = deferred<string>();
    const onDropImageFile = vi.fn(() => upload.promise);
    const { view } = mountEditor('abc def ghi', { onDropImageFile });
    select(view, 4, 7);
    pasteImage(view);
    expect(onDropImageFile).toHaveBeenCalledWith(image);
    view.dispatch({ changes: { from: 0, insert: '1 ' } });
    select(view, 0);
    upload.resolve('figures/example.png');
    await upload.promise;
    expect(view.state.doc.toString()).toBe('1 abc \n![Figure caption](figures/example.png){#fig:example width=85%}\n ghi');
    expect(view.state.selection.main.head).toBe(0);
  });

  it.each([6, null])('uses the drop coordinates or selection fallback (%s)', async (dropPosition) => {
    const upload = deferred<string>();
    const { view } = mountEditor('alpha beta', { onDropImageFile: () => upload.promise });
    select(view, 5);
    const locate = vi.spyOn(view, 'posAtCoords').mockReturnValue(dropPosition);
    const event = Object.assign(
      new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 40, clientY: 80 }),
      { dataTransfer: { files: [image] } },
    );
    expect(fireEvent(view.contentDOM, event)).toBe(false);
    expect(locate).toHaveBeenCalledWith({ x: 40, y: 80 });
    select(view, 0);
    upload.resolve('figures/drop.png');
    await upload.promise;
    const position = dropPosition ?? 5;
    expect(view.state.doc.toString()).toBe(
      'alpha beta'.slice(0, position) + '\n![Figure caption](figures/drop.png){#fig:drop width=85%}\n' + 'alpha beta'.slice(position),
    );
  });

  it('discards resolved uploads after switching away and reopening the source document', async () => {
    const upload = deferred<string>();
    const editor = mountEditor('First', { onDropImageFile: () => upload.promise });
    const first = editor.props;
    pasteImage(editor.view);
    editor.update({ documentId: 'attachment-target', body: 'Second' });
    upload.resolve('figures/late.png');
    await upload.promise;
    expect(editor.view.state.doc.toString()).toBe('Second');
    editor.update(first);
    expect(editor.view.state.doc.toString()).toBe('First');
    expect(first.onChangeBody).not.toHaveBeenCalled();
  });

  it('discards a pending upload when a snapshot replaces the current body', async () => {
    const upload = deferred<string>();
    const editor = mountEditor('Original', { onDropImageFile: () => upload.promise });
    select(editor.view, 1, 4);
    pasteImage(editor.view);
    editor.update({ body: 'Snapshot' });
    upload.resolve('figures/late.png');
    await upload.promise;
    expect(editor.view.state.doc.toString()).toBe('Snapshot');
    expect(editor.props.onChangeBody).not.toHaveBeenCalled();
  });

  it.each(['paste', 'drop'])('uploads the full %s batch in order and skips files that fail', async (source) => {
    const first = new File(['1'], 'first.png', { type: 'image/png' });
    const failed = new File(['2'], 'failed.png', { type: 'image/png' });
    const last = new File(['3'], 'last.png', { type: 'image/png' });
    const files = [first, failed, last];
    const onDropImageFile = vi.fn(async (file: File) => {
      if (file === failed) throw new Error('Storage failed');
      return `figures/${file.name}`;
    });
    const { view } = mountEditor('Original', { onDropImageFile });
    if (source === 'paste') {
      pasteImage(view, files);
    } else {
      vi.spyOn(view, 'posAtCoords').mockReturnValue(0);
      fireEvent.drop(view.contentDOM, { dataTransfer: { files } });
    }
    await waitFor(() => {
      expect(view.state.doc.toString()).toBe(
        '\n![Figure caption](figures/first.png){#fig:first width=85%}\n' +
        '![Figure caption](figures/last.png){#fig:last width=85%}\nOriginal',
      );
      expect(onDropImageFile.mock.calls).toEqual(files.map((file) => [file]));
    });
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('Original');
  });

  it('handles rejected uploads and leaves the body unchanged', async () => {
    const upload = deferred<string | null>();
    const { view, props } = mountEditor('Original', { onDropImageFile: () => upload.promise });
    pasteImage(view);
    upload.reject(new Error('Storage failed'));
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe('Original');
    expect(props.onChangeBody).not.toHaveBeenCalled();
  });
});
