import {
  EditorState,
  Range,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
} from '@codemirror/view';
import type { BibEntry, LocalAsset } from '../types/document';
import {
  formatInlineCitation,
  formatReferenceEntry,
  mergeAbstractIntoParsed,
  NUMBERED_DIRECTIVES,
  parseAcademicMarkdown,
  type DirectiveKind,
  type LabelTarget,
  type ParsedDocument,
} from '../core/parser';
import { renderKatex } from '../core/utils/katex';
import {
  FIGURE_WIDTH_ATTR_REGEX,
  resolveFigureWidthCss,
} from '../core/utils/figureWidth';
import { resolvePreviewImage } from '../core/utils/previewImage';

export interface LivePreviewContext {
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
  assets: Map<string, LocalAsset>;
  rawMode: boolean;
  abstract?: string;
  frontmatterHost?: HTMLElement | null;
}

export const setLivePreviewContext = StateEffect.define<LivePreviewContext>();

const defaultContext: LivePreviewContext = {
  bibMap: new Map(),
  bibliographyStyle: 'authoryear',
  assets: new Map(),
  rawMode: false,
};

const livePreviewContextField = StateField.define<LivePreviewContext>({
  create: () => defaultContext,
  update(value, tr) {
    for (const eff of tr.effects) {
      if (eff.is(setLivePreviewContext)) {
        return eff.value;
      }
    }
    return value;
  },
});

function parseDocument(state: EditorState): ParsedDocument | null {
  try {
    return parseAcademicMarkdown(state.doc.toString());
  } catch {
    // A parser failure should leave the editable source available.
    return null;
  }
}

export const parsedDocumentField = StateField.define<ParsedDocument | null>({
  create: parseDocument,
  update: (parsed, tr) => tr.docChanged ? parseDocument(tr.state) : parsed,
});

function isScrollbarClick(e: MouseEvent, scrollEl: HTMLElement): boolean {
  if (e.target !== scrollEl) return false;
  const rect = scrollEl.getBoundingClientRect();
  const onHorizontalBar =
    scrollEl.scrollWidth > scrollEl.clientWidth &&
    e.clientY - rect.top >= scrollEl.clientHeight;
  const onVerticalBar =
    scrollEl.scrollHeight > scrollEl.clientHeight &&
    e.clientX - rect.left >= scrollEl.clientWidth;
  return onHorizontalBar || onVerticalBar;
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly from: number,
  ) {
    super();
  }

  eq(other: InlineMathWidget): boolean {
    return this.tex === other.tex && this.from === other.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-live-math-inline';
    const { html, error } = renderKatex(this.tex, false);
    span.innerHTML = html;
    if (error) {
      span.classList.add('cm-live-math-error');
      span.title = error;
    }
    span.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({
        selection: { anchor: Math.min(this.from + 1, view.state.doc.length) },
      });
      view.focus();
    });
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class InlineMathLiveHintWidget extends WidgetType {
  constructor(readonly tex: string) {
    super();
  }

  eq(other: InlineMathLiveHintWidget): boolean {
    return this.tex === other.tex;
  }

  toDOM(): HTMLElement {
    const pill = document.createElement('span');
    pill.className = 'cm-live-math-editing-pill';
    const { html } = renderKatex(this.tex, false);
    pill.innerHTML = html;
    return pill;
  }
}

class DisplayMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly eqNumber: number | undefined,
    readonly label: string | undefined,
    readonly from: number,
    readonly isLivePreviewBelow = false,
  ) {
    super();
  }

  eq(other: DisplayMathWidget): boolean {
    return (
      this.tex === other.tex &&
      this.eqNumber === other.eqNumber &&
      this.label === other.label &&
      this.from === other.from &&
      this.isLivePreviewBelow === other.isLivePreviewBelow
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = [
      'cm-live-math-block',
      this.isLivePreviewBelow ? 'cm-live-math-block-editing-preview' : '',
      this.eqNumber !== undefined ? 'has-eq-number' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const eqContent = document.createElement('div');
    eqContent.className = 'cm-live-math-block-formula';
    const { html, error } = renderKatex(this.tex, true);
    eqContent.innerHTML = html;
    if (error) {
      eqContent.classList.add('cm-live-math-error');
      eqContent.title = error;
    }
    wrap.appendChild(eqContent);

    if (this.eqNumber !== undefined) {
      const numEl = document.createElement('span');
      numEl.className = 'cm-live-math-number';
      numEl.textContent = `(${this.eqNumber})`;
      if (this.label) numEl.title = `\\label{${this.label}}`;
      wrap.appendChild(numEl);
    }

    if (!this.isLivePreviewBelow) {
      wrap.addEventListener('mousedown', (e) => {
        if (isScrollbarClick(e, eqContent)) return;
        e.preventDefault();
        const targetPos = Math.min(this.from + 3, view.state.doc.length);
        view.dispatch({ selection: { anchor: targetPos } });
        view.focus();
      });
    }

    return wrap;
  }

  ignoreEvent(event: Event): boolean {
    if (
      event instanceof MouseEvent &&
      event.target instanceof HTMLElement &&
      event.target.classList.contains('cm-live-math-block-formula') &&
      isScrollbarClick(event, event.target)
    ) {
      return true;
    }
    return false;
  }
}

class SectionNumberWidget extends WidgetType {
  constructor(
    readonly number: string,
    readonly level: number,
  ) {
    super();
  }

  eq(other: SectionNumberWidget): boolean {
    return this.number === other.number && this.level === other.level;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = `cm-live-sec-num cm-live-sec-num-h${this.level}`;
    span.textContent = `${this.number}  `;
    return span;
  }
}

class AcademicChipWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly tooltip: string,
    readonly kind: 'citation' | 'ref' | 'footnote',
    readonly unresolved: boolean,
    readonly from: number,
  ) {
    super();
  }

  eq(other: AcademicChipWidget): boolean {
    return (
      this.label === other.label &&
      this.tooltip === other.tooltip &&
      this.kind === other.kind &&
      this.unresolved === other.unresolved &&
      this.from === other.from
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.kind === 'footnote' ? 'sup' : 'span');
    el.className = `cm-live-chip cm-live-chip-${this.kind}${this.unresolved ? ' is-unresolved' : ''}`;
    el.textContent = this.label;
    if (this.tooltip) el.title = this.tooltip;
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(this.from + 1, view.state.doc.length) } });
      view.focus();
    });
    return el;
  }
}

class DirectiveHeaderWidget extends WidgetType {
  constructor(
    readonly kind: DirectiveKind,
    readonly displayLabel: string,
    readonly title: string | undefined,
    readonly from: number,
  ) {
    super();
  }

  eq(other: DirectiveHeaderWidget): boolean {
    return (
      this.kind === other.kind &&
      this.displayLabel === other.displayLabel &&
      this.title === other.title &&
      this.from === other.from
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const header = document.createElement('div');
    header.className = `cm-live-directive-header cm-live-directive-header-${this.kind}`;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'cm-live-directive-label';
    labelSpan.textContent = this.displayLabel;
    header.appendChild(labelSpan);

    if (this.title) {
      const titleSpan = document.createElement('span');
      titleSpan.className = 'cm-live-directive-title';
      titleSpan.textContent = ` (${this.title})`;
      header.appendChild(titleSpan);
    }

    const period = document.createElement('span');
    period.className = 'cm-live-directive-period';
    period.textContent = ['epistemic', 'note', 'callout', 'warning'].includes(this.kind) ? '' : '.';
    header.appendChild(period);

    header.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return header;
  }
}

class DirectiveFooterWidget extends WidgetType {
  constructor(
    readonly kind: DirectiveKind,
    readonly from: number,
  ) {
    super();
  }

  eq(other: DirectiveFooterWidget): boolean {
    return this.kind === other.kind && this.from === other.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const footer = document.createElement('div');
    footer.className = `cm-live-directive-footer cm-live-directive-footer-${this.kind}`;
    if (this.kind === 'proof') {
      const qed = document.createElement('span');
      qed.className = 'cm-live-qed';
      qed.textContent = '□';
      footer.appendChild(qed);
    }
    footer.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return footer;
  }
}

class LiveTableWidget extends WidgetType {
  constructor(readonly html: string) {
    super();
  }

  eq(other: LiveTableWidget): boolean {
    return this.html === other.html;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-table-wrap';
    wrap.innerHTML = this.html;
    const scrollWrap = wrap.querySelector<HTMLElement>('.cm-live-table-scroll')!;

    wrap.addEventListener('mousedown', (e) => {
      if (isScrollbarClick(e, scrollWrap)) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(wrap) } });
      view.focus();
    });
    return wrap;
  }
}

class LiveFigureWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly resolvedUrl: string | undefined,
    readonly caption: string,
    readonly figureNumber: number,
    readonly width: string | undefined,
    readonly captionHtml: string,
  ) {
    super();
  }

  eq(other: LiveFigureWidget): boolean {
    return (
      this.src === other.src &&
      this.resolvedUrl === other.resolvedUrl &&
      this.caption === other.caption &&
      this.figureNumber === other.figureNumber &&
      this.width === other.width &&
      this.captionHtml === other.captionHtml
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const fig = document.createElement('figure');
    fig.className = 'cm-live-figure';

    if (this.resolvedUrl) {
      const img = document.createElement('img');
      const measure = () => {
        if (img.isConnected) view.requestMeasure();
      };
      img.addEventListener('load', measure);
      img.addEventListener('error', measure);
      img.src = this.resolvedUrl;
      img.alt = this.caption;
      const cssWidth = resolveFigureWidthCss(this.width);
      if (cssWidth) {
        img.style.width = cssWidth;
      }
      fig.appendChild(img);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'cm-live-figure-placeholder';
      placeholder.textContent = `Figure: ${this.src} (drag & drop an image to attach locally)`;
      fig.appendChild(placeholder);
    }

    const cap = document.createElement('figcaption');
    cap.innerHTML = `<strong>Figure ${this.figureNumber}:</strong> ${this.captionHtml}`;
    fig.appendChild(cap);

    fig.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: view.posAtDOM(fig) } });
      view.focus();
    });
    return fig;
  }
}

class HorizontalRuleWidget extends WidgetType {
  constructor(readonly from: number) {
    super();
  }

  eq(other: HorizontalRuleWidget): boolean {
    return this.from === other.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const hr = document.createElement('hr');
    hr.className = 'cm-live-hr';
    hr.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return hr;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class FrontmatterSlotWidget extends WidgetType {
  constructor(readonly host: HTMLElement) {
    super();
  }

  eq(other: FrontmatterSlotWidget): boolean {
    return this.host === other.host;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-frontmatter-slot';
    wrap.appendChild(this.host);
    return wrap;
  }

  destroy(dom: HTMLElement): void {
    if (this.host.parentNode === dom) {
      dom.removeChild(this.host);
    }
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class InlineImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly resolvedUrl: string | undefined,
    readonly alt: string,
    readonly from: number,
  ) {
    super();
  }

  eq(other: InlineImageWidget): boolean {
    return (
      this.src === other.src &&
      this.resolvedUrl === other.resolvedUrl &&
      this.alt === other.alt &&
      this.from === other.from
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const focusSource = (e: MouseEvent) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(this.from + 1, view.state.doc.length) } });
      view.focus();
    };

    if (this.resolvedUrl) {
      const img = document.createElement('img');
      img.className = 'cm-live-inline-image';
      const measure = () => {
        if (img.isConnected) view.requestMeasure();
      };
      img.addEventListener('load', measure);
      img.addEventListener('error', measure);
      img.src = this.resolvedUrl;
      img.alt = this.alt;
      img.addEventListener('mousedown', focusSource);
      return img;
    }

    const span = document.createElement('span');
    span.className = 'cm-live-inline-image-fallback';
    span.textContent = this.alt;
    span.addEventListener('mousedown', focusSource);
    return span;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class ListBulletWidget extends WidgetType {
  constructor(readonly from: number) {
    super();
  }

  eq(other: ListBulletWidget): boolean {
    return this.from === other.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-live-list-bullet';
    span.textContent = '•';
    span.setAttribute('aria-hidden', 'true');
    span.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return span;
  }
}

class FootnoteDefNumberWidget extends WidgetType {
  constructor(
    readonly number: number,
    readonly from: number,
  ) {
    super();
  }

  eq(other: FootnoteDefNumberWidget): boolean {
    return this.number === other.number && this.from === other.from;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-live-footnote-num';
    span.textContent = `${this.number}. `;
    span.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return span;
  }
}

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function selectionOnLine(state: EditorState, lineFrom: number, lineTo: number): boolean {
  return selectionTouches(state, lineFrom, lineTo);
}

function splitPipeRow(line: string): { cells: string[]; hasPipe: boolean } {
  const cells: string[] = [];
  let start = 0;
  let hasPipe = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') {
      i++;
      continue;
    }
    const literal = readInlineLiteral(line, i, line.length);
    if (literal) {
      i = literal.to - 1;
    } else if (line[i] === '|') {
      hasPipe = true;
      if (i > 0) cells.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (start < line.length || !hasPipe) cells.push(line.slice(start).trim());
  return { cells, hasPipe };
}

function parseAligns(cells: string[]): Array<'left' | 'center' | 'right'> {
  return cells.map((c) => {
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

function renderTableHtml(
  headers: string[],
  rows: string[][],
  alignments: ReturnType<typeof parseAligns>,
  caption: string | undefined,
  number: number | undefined,
  context: InlineRenderContext,
): string {
  const cell = (tag: 'th' | 'td', text: string, column: number) =>
    `<${tag} style="text-align:${alignments[column]}">${renderInlineHtmlLite(text, context)}</${tag}>`;
  const head = headers.map((text, i) => cell('th', text, i)).join('');
  const body = rows.map((row) =>
    `<tr>${headers.map((_, i) => cell('td', row[i] ?? '', i)).join('')}</tr>`,
  ).join('');
  const title = number === undefined ? 'Table' : `Table ${number}`;
  const captionHtml = caption
    ? `<div class="cm-live-table-caption"><strong>${title}:</strong> ${renderInlineHtmlLite(caption, context)}</div>`
    : '';
  return `${captionHtml}<div class="cm-live-table-scroll"><table class="cm-live-booktabs">` +
    `<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const renderedBlocks = new WeakMap<ParsedDocument, {
  preview: LivePreviewContext;
  htmlByLine: Map<number, string>;
}>();

function renderBlockOnce({ parsed, preview }: InlineRenderContext, line: number, render: () => string): string {
  let cache = renderedBlocks.get(parsed);
  if (!cache || cache.preview !== preview) {
    cache = { preview, htmlByLine: new Map() };
    renderedBlocks.set(parsed, cache);
  }
  const previous = cache.htmlByLine.get(line);
  if (previous !== undefined) return previous;
  const html = render();
  cache.htmlByLine.set(line, html);
  return html;
}

function closingMathDelimiter(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text.startsWith('$$', i)) return i;
  }
  return -1;
}

const mergedAbstractCache = new WeakMap<ParsedDocument, { abstract: string; parsed: ParsedDocument }>();

function getEffectiveParsed(parsed: ParsedDocument, abstractText: string | undefined): ParsedDocument {
  if (!abstractText) return parsed;
  const cached = mergedAbstractCache.get(parsed);
  if (cached && cached.abstract === abstractText) return cached.parsed;
  const merged = mergeAbstractIntoParsed(parsed, abstractText).parsed;
  mergedAbstractCache.set(parsed, { abstract: abstractText, parsed: merged });
  return merged;
}

const TRAILING_LABEL_REGEX = /\s*\{#[\p{L}\p{N}\p{M}:_+./-]+\}\s*$/u;
const LEADING_LABEL_TAIL_REGEX = /^\s*(?:\{#[\p{L}\p{N}\p{M}:_+./-]+\}\s*)?/u;

function buildDecorations(state: EditorState): DecorationSet {
  const ctx = state.field(livePreviewContextField);
  if (ctx.rawMode) {
    return Decoration.none;
  }

  const baseParsed = state.field(parsedDocumentField);
  if (!baseParsed) return Decoration.none;
  const parsed = getEffectiveParsed(baseParsed, ctx.abstract);
  const inlineContext = { parsed, preview: ctx };
  const doc = state.doc;
  const decos: Array<Range<Decoration>> = [];

  if (ctx.frontmatterHost && parsed.titleLine !== undefined && parsed.titleLine >= 1 && parsed.titleLine <= doc.lines) {
    const titleLine = doc.line(parsed.titleLine);
    decos.push(
      Decoration.widget({
        widget: new FrontmatterSlotWidget(ctx.frontmatterHost),
        block: true,
        side: 1,
      }).range(titleLine.to),
    );
  }

  const headingByLine = new Map<number, { level: number; number: string; isTitle?: boolean }>();
  const mathByLine = new Map<number, { number?: number; label?: string }>();
  const figByLine = new Map<number, { number: number }>();
  const tabByLine = new Map<number, { number: number }>();
  const directiveByLine = new Map<number, { kind: DirectiveKind; displayLabel: string; title?: string }>();

  const indexBlocks = (blocks: ParsedDocument['blocks']) => {
    for (const b of blocks) {
      if (b.type === 'heading') {
        headingByLine.set(b.line, { level: b.level, number: b.number, isTitle: b.isTitle });
      } else if (b.type === 'mathBlock') {
        mathByLine.set(b.line, { number: b.number, label: b.label });
      } else if (b.type === 'figure') {
        figByLine.set(b.line, { number: b.number });
      } else if (b.type === 'table') {
        tabByLine.set(b.line, { number: b.number });
      } else if (b.type === 'directive') {
        directiveByLine.set(b.line, {
          kind: b.kind,
          displayLabel: b.displayLabel,
          title: b.title,
        });
        indexBlocks(b.blocks);
      } else if (b.type === 'blockquote') {
        indexBlocks(b.blocks);
      } else if (b.type === 'list') {
        for (const item of b.items) {
          if (item.subBlocks) indexBlocks(item.subBlocks);
        }
      }
    }
  };
  indexBlocks(parsed.blocks);

  const directiveStack: DirectiveKind[] = [];

  let lineNo = 1;
  while (lineNo <= doc.lines) {
    const line = doc.line(lineNo);
    const trimmed = line.text.trim();

    // 1. Fenced code blocks use backticks or tildes.
    const fence = trimmed.match(/^(`{3,})[^`]*$|^(~{3,})/);
    if (fence) {
      const marker = fence[1] ?? fence[2];
      const closingFence = new RegExp(`^${marker[0]}{${marker.length},}$`);
      decos.push(Decoration.line({ class: 'cm-live-code-fence' }).range(line.from));
      lineNo++;
      while (lineNo <= doc.lines && !closingFence.test(doc.line(lineNo).text.trim())) {
        decos.push(Decoration.line({ class: 'cm-live-code-line' }).range(doc.line(lineNo).from));
        lineNo++;
      }
      if (lineNo <= doc.lines) {
        decos.push(Decoration.line({ class: 'cm-live-code-fence' }).range(doc.line(lineNo).from));
        lineNo++;
      }
      continue;
    }

    // 2. Display math block `$$...$$`
    if (trimmed.startsWith('$$')) {
      const startLine = line;
      let endLine = startLine;
      const openIdx = line.text.indexOf('$$');
      const starMarker = line.text.slice(openIdx + 2).match(/^(?:\*|[ \t]+\*(?=\s|$))/);
      let from = openIdx + 2 + (starMarker?.[0].length ?? 0);
      const mathLines: string[] = [];
      let end = line.text.length;
      for (let number = lineNo; number <= doc.lines; number++) {
        endLine = doc.line(number);
        const close = closingMathDelimiter(endLine.text, from);
        if (close !== -1) {
          mathLines.push(endLine.text.slice(from, close));
          const tail = endLine.text.slice(close + 2);
          const attributes = tail.match(LEADING_LABEL_TAIL_REGEX);
          end = close + 2 + (attributes?.[0].length ?? 0);
          break;
        }
        mathLines.push(endLine.text.slice(from));
        end = endLine.text.length;
        from = 0;
      }

      const mathEnd = endLine.from + end;
      const tex = mathLines.join('\n').replace(TRAILING_LABEL_REGEX, '').trim();
      const mathMeta = mathByLine.get(lineNo);
      const touching = selectionTouches(state, startLine.from, mathEnd);

      if (!touching) {
        decos.push(
          Decoration.replace({
            widget: new DisplayMathWidget(
              tex,
              mathMeta?.number,
              mathMeta?.label,
              startLine.from,
              false,
            ),
            block: true,
          }).range(startLine.from, mathEnd),
        );
      } else {
        for (let ln = startLine.number; ln <= endLine.number; ln++) {
          decos.push(
            Decoration.line({ class: 'cm-live-math-source-line' }).range(doc.line(ln).from),
          );
        }
        decos.push(
          Decoration.widget({
            widget: new DisplayMathWidget(
              tex,
              mathMeta?.number,
              mathMeta?.label,
              startLine.from,
              true,
            ),
            block: true,
            side: 1,
          }).range(endLine.to),
        );
      }

      decorateInlineTokensOnLine(state, endLine, inlineContext, decos, false, end);
      lineNo = endLine.number + 1;
      continue;
    }

    // 3. Academic directives `::: theorem ...` / `:::`
    const dirMeta = directiveByLine.get(lineNo);
    if (dirMeta && !trimmed.startsWith('>')) {
      directiveStack.push(dirMeta.kind);
      decos.push(
        Decoration.line({
          class: `cm-live-dir-line cm-live-dir-${dirMeta.kind} cm-live-dir-start`,
        }).range(line.from),
      );
      if (!selectionOnLine(state, line.from, line.to)) {
        decos.push(
          Decoration.replace({
            widget: new DirectiveHeaderWidget(
              dirMeta.kind,
              dirMeta.displayLabel,
              dirMeta.title,
              line.from,
            ),
          }).range(line.from, line.to),
        );
      }
      lineNo++;
      continue;
    }

    if (trimmed === ':::' && directiveStack.length > 0) {
      const closingKind = directiveStack.pop()!;
      decos.push(
        Decoration.line({
          class: `cm-live-dir-line cm-live-dir-${closingKind} cm-live-dir-end`,
        }).range(line.from),
      );
      if (!selectionOnLine(state, line.from, line.to)) {
        decos.push(
          Decoration.replace({
            widget: new DirectiveFooterWidget(closingKind, line.from),
          }).range(line.from, line.to),
        );
      }
      lineNo++;
      continue;
    }

    if (directiveStack.length > 0) {
      const activeKind = directiveStack[directiveStack.length - 1];
      const italicClass =
        NUMBERED_DIRECTIVES.has(activeKind) &&
        ['theorem', 'lemma', 'proposition', 'corollary'].includes(activeKind)
          ? ' cm-live-dir-italic'
          : '';
      decos.push(
        Decoration.line({
          class: `cm-live-dir-line cm-live-dir-${activeKind}${italicClass}`,
        }).range(line.from),
      );
    }

    // 4. GFM Table -> Booktabs academic table widget
    const separator = lineNo < doc.lines && /^\s*[:|-]/.test(doc.line(lineNo + 1).text)
      ? splitPipeRow(doc.line(lineNo + 1).text.trim())
      : null;
    const header = separator?.cells.length && separator.cells.every((cell) => /^:?-+:?$/.test(cell))
      ? splitPipeRow(trimmed)
      : null;
    if (trimmed && header && separator && (header.hasPipe || separator.hasPipe) &&
        header.cells.length === separator.cells.length) {
      const startLine = line;
      const headers = header.cells;
      const alignments = parseAligns(separator.cells);
      const rows: string[][] = [];
      let endLine = doc.line(lineNo + 1);
      let cur = lineNo + 2;
      while (cur <= doc.lines) {
        const row = doc.line(cur).text.trim();
        if (!row || /^(?:Table:|:\s|>|#{1,6}\s|```|~~~|:::|\$\$|!\[|\[\^[^\]]+\]:|[-*+]\s|\d+[.)]\s)/.test(row) ||
            /^(?:-{3,}|\*{3,}|_{3,})$/.test(row)) break;
        const { cells, hasPipe } = splitPipeRow(row);
        if (!hasPipe && headers.length > 1) break;
        rows.push(cells);
        endLine = doc.line(cur);
        cur++;
      }

      let caption: string | undefined;
      if (cur <= doc.lines) {
        const capMatch = doc
          .line(cur)
          .text.trim()
          .match(/^(?:Table:|:\s)\s*(.+)$/);
        if (capMatch) {
          caption = capMatch[1].replace(TRAILING_LABEL_REGEX, '').trim();
          endLine = doc.line(cur);
          cur++;
        }
      }

      const touching = selectionTouches(state, startLine.from, endLine.to);
      if (!touching) {
        // Use the parser's numbering so live captions agree with preview and cross-references.
        const tableNum = tabByLine.get(lineNo)?.number;
        const html = renderBlockOnce(inlineContext, lineNo, () =>
          renderTableHtml(headers, rows, alignments, caption, tableNum, inlineContext),
        );
        decos.push(
          Decoration.replace({
            widget: new LiveTableWidget(html),
            block: true,
          }).range(startLine.from, endLine.to),
        );
      } else {
        for (let ln = startLine.number; ln <= endLine.number; ln++) {
          decos.push(Decoration.line({ class: 'cm-live-table-source' }).range(doc.line(ln).from));
        }
      }

      lineNo = endLine.number + 1;
      continue;
    }

    // 5. Standalone Figure
    const figLink = trimmed.startsWith('![') ? readLink(trimmed, 1, trimmed.length) : null;
    const figAttrs = figLink ? trimmed.slice(figLink.to).match(/^(?:\{([^}]*)\})?$/) : null;
    if (figLink?.url && figAttrs) {
      if (!selectionOnLine(state, line.from, line.to)) {
        const caption = trimmed.slice(figLink.innerFrom, figLink.innerTo).trim();
        const src = figLink.url;
        const attrs = figAttrs[1] || '';
        const widthMatch = attrs.match(FIGURE_WIDTH_ATTR_REGEX);
        const resolvedUrl = resolvePreviewImage(src, ctx.assets);
        const figNum = figByLine.get(lineNo)?.number ?? 1;
        const captionHtml = renderBlockOnce(inlineContext, lineNo, () => renderInlineHtmlLite(caption, inlineContext));
        decos.push(
          Decoration.replace({
            widget: new LiveFigureWidget(
              src,
              resolvedUrl,
              caption,
              figNum,
              widthMatch?.[1],
              captionHtml,
            ),
            block: true,
          }).range(line.from, line.to),
        );
        lineNo++;
        continue;
      }
    }

    // 6. Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      if (!selectionOnLine(state, line.from, line.to)) {
        decos.push(
          Decoration.replace({
            widget: new HorizontalRuleWidget(line.from),
          }).range(line.from, line.to),
        );
      }
      lineNo++;
      continue;
    }

    // 7. Heading `# ...` (Document Title H1 with LaTeX bars, or numbered LaTeX sections)
    const quote = line.text.match(/^(?:[ \t]*>[ \t]?)+/);
    if (quote) {
      decos.push(Decoration.line({ class: 'cm-live-blockquote' }).range(line.from));
    }
    const quoteLength = quote?.[0].length ?? 0;
    const hMatch = line.text.slice(quoteLength).match(/^([ ]{0,3})(#{1,4})([ \t]+)(.+)$/);
    if (hMatch) {
      const meta = headingByLine.get(lineNo);
      const isTitle = Boolean(meta?.isTitle);
      const effectiveLevel = meta?.level ?? hMatch[2].length;
      const touchingLine = selectionOnLine(state, line.from, line.to);

      decos.push(
        Decoration.line({
          class: isTitle
            ? 'cm-live-doc-title'
            : `cm-live-h cm-live-h${effectiveLevel}`,
        }).range(line.from),
      );

      if (!touchingLine) {
        const hashEnd = line.from + quoteLength + hMatch[1].length + hMatch[2].length + hMatch[3].length;
        if (!isTitle && meta?.number) {
          decos.push(
            Decoration.replace({
              widget: new SectionNumberWidget(meta.number, effectiveLevel),
            }).range(line.from, hashEnd),
          );
        } else {
          decos.push(Decoration.replace({}).range(line.from, hashEnd));
        }

        const trailingLabel = line.text.match(TRAILING_LABEL_REGEX);
        if (trailingLabel && trailingLabel.index !== undefined) {
          decos.push(
            Decoration.replace({}).range(line.from + trailingLabel.index, line.to),
          );
        }
      }

      decorateInlineTokensOnLine(state, line, inlineContext, decos, true);
      lineNo++;
      continue;
    }

    // 8. Blockquote
    if (quote && !selectionOnLine(state, line.from, line.to)) {
      decos.push(Decoration.replace({}).range(line.from, line.from + quoteLength));
    }

    // 9. Footnote definition line
    const fnDefMatch = line.text.match(/^(\[\^([^\]]+)\]:)([ \t]*)/);
    if (fnDefMatch) {
      decos.push(Decoration.line({ class: 'cm-live-footnote-def' }).range(line.from));
      const fnId = fnDefMatch[2].trim();
      const fn = parsed.footnotes.get(fnId);
      const prefixLen = fnDefMatch[1].length + fnDefMatch[3].length;
      const prefixEnd = line.from + prefixLen;
      if (fn && !selectionTouches(state, line.from, prefixEnd)) {
        decos.push(
          Decoration.replace({
            widget: new FootnoteDefNumberWidget(fn.number, line.from),
          }).range(line.from, prefixEnd),
        );
      }
      decorateInlineTokensOnLine(state, line, inlineContext, decos, false, prefixLen);
      lineNo++;
      continue;
    }

    // 10. List item lines (unordered bullets / ordered markers)
    const listMatch = line.text.slice(quoteLength).match(/^([ \t]*)(?:([-*+])|(\d{1,9}[.)]))([ \t]+)(.+)$/);
    if (listMatch) {
      decos.push(Decoration.line({ class: 'cm-live-list-line' }).range(line.from));
      const markerStart = line.from + quoteLength + listMatch[1].length;
      const markerText = listMatch[2] ?? listMatch[3];
      const markerEnd = markerStart + markerText.length;
      if (!selectionTouches(state, markerStart, markerEnd + listMatch[4].length)) {
        if (listMatch[2]) {
          decos.push(
            Decoration.replace({
              widget: new ListBulletWidget(markerStart),
            }).range(markerStart, markerEnd),
          );
        } else {
          decos.push(
            Decoration.mark({ class: 'cm-live-list-marker' }).range(markerStart, markerEnd),
          );
        }
      }
      const contentStart = quoteLength + listMatch[1].length + markerText.length + listMatch[4].length;
      decorateInlineTokensOnLine(state, line, inlineContext, decos, false, contentStart);
      lineNo++;
      continue;
    }

    // 11. Regular line inline tokens
    decorateInlineTokensOnLine(state, line, inlineContext, decos, false);
    lineNo++;
  }

  return Decoration.set(decos, true);
}

interface InlineRenderContext {
  parsed: ParsedDocument;
  preview: LivePreviewContext;
}

interface InlineSpan {
  from: number;
  to: number;
  innerFrom: number;
  innerTo: number;
}

type InlineLiteral = InlineSpan & { kind: 'code' | 'math' };
type InlineMarkup = InlineSpan & { kind: 'strong' | 'em' | 'strong-em' | 'strike' | 'link' };
type InlineImageToken = InlineSpan & { kind: 'image'; url: string };
type MixedChipPart =
  | { kind: 'citation'; keys: string[]; command: 'cite' | 'citep' | 'citet'; locator?: string; prenote?: string }
  | { kind: 'ref'; key: string; isEqRef: boolean };
type InlineChip = { from: number; to: number } & (
  | MixedChipPart
  | { kind: 'footnote'; key: string }
  | { kind: 'mixed'; parts: MixedChipPart[] }
);
type InlineToken =
  | InlineLiteral
  | InlineMarkup
  | InlineImageToken
  | InlineChip
  | { from: number; to: number; kind: 'escape' };

function readInlineLiteral(text: string, from: number, limit: number): InlineLiteral | null {
  if (text[from] === '`' && text[from - 1] !== '`') {
    let innerFrom = from + 1;
    while (innerFrom < limit && text[innerFrom] === '`') innerFrom++;
    const width = innerFrom - from;
    for (let i = text.indexOf('`', innerFrom); i !== -1 && i < limit; i = text.indexOf('`', i)) {
      const innerTo = i;
      do { i++; } while (i < limit && text[i] === '`');
      if (i - innerTo === width) return { kind: 'code', from, to: i, innerFrom, innerTo };
    }
  }

  if (text[from] === '$' && text[from - 1] !== '$' && text[from + 1] !== '$') {
    for (let i = from + 1; i < limit; i++) {
      if (text[i] === '\\') {
        i++;
        continue;
      }
      if (text[i] === '$' && text[i + 1] !== '$' && text[i - 1] !== '$') {
        const currency = /\d/.test(text[from + 1]) &&
          (/\s/.test(text[i - 1]) || /\d/.test(text[i + 1] ?? ''));
        if (i === from + 1 || currency) return null;
        return { kind: 'math', from, to: i + 1, innerFrom: from + 1, innerTo: i };
      }
    }
  }
  return null;
}

function findClosingDelimiter(
  text: string, from: number, limit: number, open: '[' | '(', close: ']' | ')',
): number {
  let depth = 1;
  for (let i = from + 1; i < limit; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    const literal = open === '[' ? readInlineLiteral(text, i, limit) : null;
    if (literal) {
      i = literal.to - 1;
    } else if (text[i] === open) {
      depth++;
    } else if (text[i] === close && --depth === 0) {
      return i;
    }
  }
  return -1;
}

function readLink(text: string, from: number, limit: number) {
  const innerTo = findClosingDelimiter(text, from, limit, '[', ']');
  if (innerTo < 0 || text[innerTo + 1] !== '(') return null;
  const end = findClosingDelimiter(text, innerTo + 1, limit, '(', ')');
  if (end < 0) return null;
  const destination = text.slice(innerTo + 2, end).trim();
  const path = destination.replace(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^()]*\))$/, '');
  const url = path.replace(/^<([^<>]*)>$/, '$1').replace(/\\([()\\])/g, '$1');
  return {
    kind: 'link' as const,
    from,
    to: end + 1,
    innerFrom: from + 1,
    innerTo,
    url,
  };
}

function readInlineImage(text: string, from: number, limit: number): InlineImageToken | null {
  if (text[from] !== '!' || text[from + 1] !== '[') return null;
  const link = readLink(text, from + 1, limit);
  if (!link) return null;
  return {
    kind: 'image',
    from,
    to: link.to,
    innerFrom: link.innerFrom,
    innerTo: link.innerTo,
    url: link.url,
  };
}

const citePattern = /^\\(cite[pt]?)(?:\[([^\[\]\r\n]*)\])?(?:\[([^\[\]\r\n]*)\])?\{([\p{L}\p{N}\p{M}_.:/+,\s-]+)\}/u;
const refPattern = /^\\(eqref|autoref|ref)\{\s*([\p{L}\p{N}\p{M}_.:/+-]+)\s*\}/u;
const academicRefKey = /^(?:eq|sec|thm|lem|prop|cor|def|asm|rem|ex|fig|tab|alg|note|proof|doc):[\p{L}\p{N}\p{M}_.:/+-]+$/u;
const bracketKeyPart = /^@([\p{L}\p{N}\p{M}_.:/+-]+)(?:,\s*(.+))?$/u;

function readInlineChip(text: string, from: number, limit: number): InlineChip | null {
  if (text[from] === '\\') {
    const rest = text.slice(from, limit);
    const cite = rest.match(citePattern);
    if (cite) {
      const keys = cite[4].split(',').map((key) => key.trim()).filter(Boolean);
      if (keys.length > 0) {
        return {
          kind: 'citation', from, to: from + cite[0].length,
          keys,
          command: cite[1] as 'cite' | 'citep' | 'citet',
          locator: (cite[3] ?? cite[2])?.trim(),
          prenote: cite[3] === undefined ? undefined : cite[2]?.trim(),
        };
      }
    }
    const ref = rest.match(refPattern);
    if (ref) {
      return {
        kind: 'ref', from, to: from + ref[0].length, key: ref[2].trim(), isEqRef: ref[1] === 'eqref',
      };
    }
  }

  if (text[from] !== '[' || (text[from + 1] !== '@' && text[from + 1] !== '^')) return null;
  const end = text.indexOf(']', from + 2);
  if (end === -1 || end >= limit) return null;
  const content = text.slice(from + 2, end).trim();
  const to = end + 1;
  if (text[from + 1] === '^') {
    if (!content || /\s/.test(content) || text[to] === ':') return null;
    return { kind: 'footnote', from, to, key: content };
  }
  if (academicRefKey.test(content)) {
    return { kind: 'ref', from, to, key: content, isEqRef: content.startsWith('eq:') };
  }

  const parts: MixedChipPart[] = [];
  let keys: string[] = [];
  let locator: string | undefined;
  const flushCite = () => {
    if (!keys.length) return;
    parts.push({ kind: 'citation', keys, command: 'citep', locator });
    keys = [];
    locator = undefined;
  };
  for (const part of text.slice(from + 1, end).split(';')) {
    const match = part.trim().match(bracketKeyPart);
    if (!match) return null;
    const key = match[1];
    const note = match[2]?.trim();
    if (academicRefKey.test(key) && !note) {
      flushCite();
      parts.push({ kind: 'ref', key, isEqRef: key.startsWith('eq:') });
    } else {
      keys.push(key);
      locator = note ?? locator;
    }
  }
  flushCite();
  if (parts.length === 0) return null;
  if (parts.length === 1) {
    return { from, to, ...parts[0] };
  }
  return { kind: 'mixed', from, to, parts };
}

function readMarkup(
  text: string,
  from: number,
  limit: number,
  marker: string,
  kind: InlineMarkup['kind'],
  skipNestedEmphasis = true,
): InlineMarkup | null {
  const innerFrom = from + marker.length;
  if (innerFrom >= limit || /\s/.test(text[innerFrom])) return null;
  for (let i = innerFrom; i < limit; i++) {
    const token = readInlineLiteral(text, i, limit)
      ?? readInlineImage(text, i, limit)
      ?? (text[i] === '[' ? readLink(text, i, limit) : null)
      ?? readInlineChip(text, i, limit);
    if (token) {
      i = token.to - 1;
      continue;
    }
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text.startsWith(marker, i) && i > innerFrom && i + marker.length <= limit && !/\s/.test(text[i - 1])) {
      if (kind !== 'em' || !text.startsWith('**', i) || text.startsWith('***', i)) {
        return { kind, from, to: i + marker.length, innerFrom, innerTo: i };
      }
      if (!skipNestedEmphasis) return null;
    }
    // Give emphasis inside bold (and bold inside emphasis) its own closing stars.
    if (skipNestedEmphasis && kind === 'strong' && text[i] === '*' && text[i + 1] !== '*') {
      const nested = readMarkup(text, i, limit, '*', 'em', false);
      if (nested) i = nested.to - 1;
    } else if (skipNestedEmphasis && kind === 'em' && text.startsWith('**', i)) {
      const nested = readMarkup(text, i, limit, '**', 'strong', false);
      i = nested ? nested.to - 1 : i + 1;
    }
  }
  return null;
}

function* inlineTokens(text: string, from: number, to: number, allowLinks = true): Generator<InlineToken> {
  for (let i = from; i < to; i++) {
    let token: InlineToken | null = readInlineLiteral(text, i, to);
    if (!token) token = readInlineImage(text, i, to);
    if (!token && allowLinks && text[i] === '[') token = readLink(text, i, to);
    if (!token) token = readInlineChip(text, i, to);
    if (!token && text[i] === '\\' && i + 1 < to && '\\`*_{}[]()#+-.!~$|>'.includes(text[i + 1])) {
      token = { kind: 'escape', from: i, to: i + 2 };
    }
    if (!token && text[i] === '*') {
      if (text.startsWith('***', i)) token = readMarkup(text, i, to, '***', 'strong-em');
      else if (text.startsWith('**', i)) token = readMarkup(text, i, to, '**', 'strong');
      else token = readMarkup(text, i, to, '*', 'em');
      if (!token) {
        while (i + 1 < to && text[i + 1] === '*') i++;
      }
    }
    if (!token && text.startsWith('~~', i)) token = readMarkup(text, i, to, '~~', 'strike');
    if (token) {
      yield token;
      i = token.to - 1;
    }
  }
}

function resolveChip(token: InlineChip, { parsed, preview }: InlineRenderContext) {
  if (token.kind === 'citation') {
    return formatCiteChip(token, preview, parsed);
  }
  if (token.kind === 'ref') return formatRefChip(token.key, token.isEqRef, parsed.labels);
  if (token.kind === 'mixed') {
    const resolved = token.parts.map((part) =>
      part.kind === 'citation'
        ? formatCiteChip(part, preview, parsed)
        : formatRefChip(part.key, part.isEqRef, parsed.labels),
    );
    return {
      label: resolved.map((item) => item.label).join('; '),
      tooltip: resolved.map((item) => item.tooltip).filter(Boolean).join('\n\n'),
      unresolved: resolved.some((item) => item.unresolved),
    };
  }
  const footnote = parsed.footnotes.get(token.key);
  return {
    label: footnote ? String(footnote.number) : `?${token.key}`,
    tooltip: footnote?.raw ?? `Missing footnote [^${token.key}]`,
    unresolved: !footnote,
  };
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderInlineHtmlLite(
  text: string, context: InlineRenderContext, start = 0, end = text.length, allowLinks = true,
): string {
  let html = '';
  let pos = start;
  for (const token of inlineTokens(text, start, end, allowLinks)) {
    html += escapeHtml(text.slice(pos, token.from));
    pos = token.to;
    switch (token.kind) {
      case 'math':
        html += renderKatex(text.slice(token.innerFrom, token.innerTo).trim(), false).html;
        break;
      case 'code':
        html += `<code>${escapeHtml(text.slice(token.innerFrom, token.innerTo))}</code>`;
        break;
      case 'image': {
        const alt = text.slice(token.innerFrom, token.innerTo).replace(/\\([\[\]\\])/g, '$1');
        const resolvedUrl = resolvePreviewImage(token.url, context.preview.assets);
        html += resolvedUrl
          ? `<img class="cm-live-inline-image" src="${escapeHtml(resolvedUrl)}" alt="${escapeHtml(alt)}" />`
          : escapeHtml(alt);
        break;
      }
      case 'escape':
        html += escapeHtml(text[token.from + 1]);
        break;
      case 'citation':
      case 'ref':
      case 'mixed':
      case 'footnote': {
        const { label, tooltip, unresolved } = resolveChip(token, context);
        const chipKind = token.kind === 'mixed' ? 'ref' : token.kind;
        const tag = chipKind === 'footnote' ? 'sup' : 'span';
        const status = unresolved ? ' is-unresolved' : '';
        html += `<${tag} class="cm-live-chip cm-live-chip-${chipKind}${status}" title="${escapeHtml(tooltip)}">${escapeHtml(label)}</${tag}>`;
        break;
      }
      default: {
        const inner = renderInlineHtmlLite(
          text, context, token.innerFrom, token.innerTo, allowLinks && token.kind !== 'link',
        );
        if (token.kind === 'strong') html += `<strong>${inner}</strong>`;
        if (token.kind === 'em') html += `<em>${inner}</em>`;
        if (token.kind === 'strong-em') html += `<strong><em>${inner}</em></strong>`;
        if (token.kind === 'strike') html += `<del>${inner}</del>`;
        if (token.kind === 'link') html += `<span class="cm-live-link">${inner}</span>`;
      }
    }
  }
  return html + escapeHtml(text.slice(pos, end));
}

const inlineClasses = {
  code: 'cm-live-inline-code',
  strong: 'cm-live-strong',
  em: 'cm-live-em',
  'strong-em': 'cm-live-strong cm-live-em',
  strike: 'cm-live-strike',
  link: 'cm-live-link',
};

function decorateInlineTokensOnLine(
  state: EditorState,
  line: { from: number; text: string },
  context: InlineRenderContext,
  decos: Array<Range<Decoration>>,
  skipHeadingLabelEnd: boolean,
  start = 0,
) {
  const text = line.text;
  const limit = skipHeadingLabelEnd
    ? text.replace(TRAILING_LABEL_REGEX, '').length
    : text.length;

  function decorate(start: number, end: number, allowLinks: boolean) {
    for (const token of inlineTokens(text, start, end, allowLinks)) {
      const from = line.from + token.from;
      const to = line.from + token.to;
      const touching = selectionTouches(state, from, to);
      switch (token.kind) {
        case 'math': {
          const tex = text.slice(token.innerFrom, token.innerTo).trim();
          if (touching) {
            decos.push(Decoration.mark({ class: 'cm-live-math-source-inline' }).range(from, to));
            decos.push(Decoration.widget({ widget: new InlineMathLiveHintWidget(tex), side: 1 }).range(to));
          } else {
            decos.push(Decoration.replace({ widget: new InlineMathWidget(tex, from) }).range(from, to));
          }
          break;
        }
        case 'image': {
          const alt = text.slice(token.innerFrom, token.innerTo).replace(/\\([\[\]\\])/g, '$1');
          const resolvedUrl = resolvePreviewImage(token.url, context.preview.assets);
          if (!touching) {
            decos.push(
              Decoration.replace({
                widget: new InlineImageWidget(token.url, resolvedUrl, alt, from),
              }).range(from, to),
            );
          } else {
            decos.push(Decoration.mark({ class: 'cm-live-syntax-active' }).range(from, to));
          }
          break;
        }
        case 'citation':
        case 'ref':
        case 'mixed':
        case 'footnote': {
          const chipKind = token.kind === 'mixed' ? 'ref' : token.kind;
          if (!touching) {
            const { label, tooltip, unresolved } = resolveChip(token, context);
            const widget = new AcademicChipWidget(label, tooltip, chipKind, unresolved, from);
            decos.push(Decoration.replace({ widget }).range(from, to));
          } else if (chipKind !== 'footnote') {
            decos.push(Decoration.mark({ class: 'cm-live-syntax-active' }).range(from, to));
          }
          break;
        }
        case 'escape':
          if (!touching) {
            decos.push(Decoration.replace({}).range(from, from + 1));
          }
          break;
        default: {
          const innerFrom = line.from + token.innerFrom;
          const innerTo = line.from + token.innerTo;
          if (innerTo <= innerFrom) break;
          decos.push(Decoration.mark({ class: inlineClasses[token.kind] }).range(innerFrom, innerTo));
          if (!touching) {
            decos.push(Decoration.replace({}).range(from, innerFrom));
            decos.push(Decoration.replace({}).range(innerTo, to));
          }
          if (token.kind !== 'code') {
            decorate(token.innerFrom, token.innerTo, allowLinks && token.kind !== 'link');
          }
        }
      }
    }
  }

  decorate(start, limit, true);
}

function formatCiteChip(
  { keys, command, locator, prenote }: Extract<MixedChipPart, { kind: 'citation' }>,
  ctx: LivePreviewContext,
  parsed: ParsedDocument,
): { label: string; tooltip: string; unresolved: boolean } {
  const unresolved = keys.some((k) => !ctx.bibMap.has(k));
  const formatted = formatInlineCitation(
    keys,
    ctx.bibMap,
    parsed.citationOrder,
    ctx.bibliographyStyle,
    command,
    locator,
  );
  let label = formatted;
  if (prenote) {
    label = formatted.startsWith('(') || formatted.startsWith('[')
      ? formatted[0] + prenote + ' ' + formatted.slice(1)
      : prenote + ' ' + formatted;
  }
  const tooltip = keys
    .map((k) => {
      const entry = ctx.bibMap.get(k);
      return entry ? formatReferenceEntry(entry) : `Missing BibTeX key: @${k}`;
    })
    .join('\n\n');
  return { label, tooltip, unresolved };
}

function formatRefChip(
  labelKey: string,
  isEqRef: boolean,
  labels: Map<string, LabelTarget>,
): { label: string; tooltip: string; unresolved: boolean } {
  const target = labels.get(labelKey);
  if (!target) {
    return {
      label: `[?${labelKey}]`,
      tooltip: `Unresolved label "${labelKey}"`,
      unresolved: true,
    };
  }
  const text = !target.number
    ? target.prefix
    : isEqRef || target.kind === 'equation'
      ? `Eq. (${target.number})`
      : `${target.prefix} ${target.number}`;
  const tooltip = target.title
    ? `${text} — ${target.title} (line ${target.line})`
    : `${text} (line ${target.line})`;
  return { label: text, tooltip, unresolved: false };
}

const livePreviewField = StateField.define<DecorationSet>({
  create(state) {
    return buildDecorations(state);
  },
  update(decos, tr) {
    const contextChanged = tr.effects.some((e) => e.is(setLivePreviewContext));
    if (tr.docChanged || tr.selection || contextChanged) {
      return buildDecorations(tr.state);
    }
    return decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function createLivePreviewExtension(initialContext: LivePreviewContext): Extension {
  return [
    parsedDocumentField,
    livePreviewContextField.init(() => initialContext),
    livePreviewField,
  ];
}
