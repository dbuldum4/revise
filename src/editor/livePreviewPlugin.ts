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

export interface LivePreviewContext {
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
  assets: Map<string, LocalAsset>;
  rawMode: boolean;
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
    period.textContent = this.kind === 'epistemic' || this.kind === 'note' ? '' : '.';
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
  constructor(
    readonly headers: string[],
    readonly alignments: Array<'left' | 'center' | 'right'>,
    readonly rows: string[][],
    readonly caption: string | undefined,
    readonly tableNumber: number,
    readonly from: number,
  ) {
    super();
  }

  eq(other: LiveTableWidget): boolean {
    return (
      this.from === other.from &&
      this.tableNumber === other.tableNumber &&
      this.caption === other.caption &&
      this.alignments.join(',') === other.alignments.join(',') &&
      this.headers.join('|') === other.headers.join('|') &&
      this.rows.map((r) => r.join('|')).join('\n') ===
        other.rows.map((r) => r.join('|')).join('\n')
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'cm-live-table-wrap';

    if (this.caption) {
      const cap = document.createElement('div');
      cap.className = 'cm-live-table-caption';
      cap.innerHTML = `<strong>Table ${this.tableNumber}:</strong> ${renderInlineHtmlLite(this.caption)}`;
      wrap.appendChild(cap);
    }

    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'cm-live-table-scroll';

    const table = document.createElement('table');
    table.className = 'cm-live-booktabs';

    const thead = document.createElement('thead');
    const trHead = document.createElement('tr');
    this.headers.forEach((cell, idx) => {
      const th = document.createElement('th');
      th.style.textAlign = this.alignments[idx] || 'left';
      th.innerHTML = renderInlineHtmlLite(cell);
      trHead.appendChild(th);
    });
    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const row of this.rows) {
      const tr = document.createElement('tr');
      this.headers.forEach((_, idx) => {
        const td = document.createElement('td');
        td.style.textAlign = this.alignments[idx] || 'left';
        td.innerHTML = renderInlineHtmlLite(row[idx] || '');
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    scrollWrap.appendChild(table);
    wrap.appendChild(scrollWrap);

    wrap.addEventListener('mousedown', (e) => {
      if (isScrollbarClick(e, scrollWrap)) return;
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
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
    readonly from: number,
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
      this.from === other.from
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const fig = document.createElement('figure');
    fig.className = 'cm-live-figure';

    if (this.resolvedUrl) {
      const img = document.createElement('img');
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
    cap.innerHTML = `<strong>Figure ${this.figureNumber}:</strong> ${renderInlineHtmlLite(this.caption)}`;
    fig.appendChild(cap);

    fig.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return fig;
  }
}

class HorizontalRuleWidget extends WidgetType {
  toDOM(): HTMLElement {
    const hr = document.createElement('hr');
    hr.className = 'cm-live-hr';
    return hr;
  }
}

function renderInlineHtmlLite(raw: string): string {
  let out = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  out = out.replace(/\$([^$\n]+)\$/g, (_m, tex: string) => {
    const decoded = tex
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    return renderKatex(decoded, false).html;
  });

  out = out
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  return out;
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

function splitPipeRow(line: string): string[] {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isSeparatorLine(line: string): boolean {
  if (!line.startsWith('|')) return false;
  const cells = splitPipeRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseAligns(line: string): Array<'left' | 'center' | 'right'> {
  return splitPipeRow(line).map((c) => {
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

function buildDecorations(state: EditorState): DecorationSet {
  const ctx = state.field(livePreviewContextField);
  if (ctx.rawMode) {
    return Decoration.none;
  }

  const doc = state.doc;
  const fullText = doc.toString();
  const parsed: ParsedDocument = parseAcademicMarkdown(fullText);
  const decos: Array<Range<Decoration>> = [];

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
      }
    }
  };
  indexBlocks(parsed.blocks);

  const directiveStack: DirectiveKind[] = [];

  let lineNo = 1;
  while (lineNo <= doc.lines) {
    const line = doc.line(lineNo);
    const trimmed = line.text.trim();

    // 1. Fenced code block ```...```
    if (trimmed.startsWith('```')) {
      decos.push(Decoration.line({ class: 'cm-live-code-fence' }).range(line.from));
      lineNo++;
      while (lineNo <= doc.lines && !doc.line(lineNo).text.trim().startsWith('```')) {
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
      const starUnnumbered = trimmed.startsWith('$$*');
      const openLen = starUnnumbered ? 3 : 2;
      const afterOpen = trimmed.slice(openLen);
      let endLine = startLine;
      let tex = '';

      if (afterOpen.includes('$$') && afterOpen.trim().endsWith('$$')) {
        tex = afterOpen.slice(0, afterOpen.lastIndexOf('$$')).trim();
      } else {
        const buf: string[] = [];
        if (afterOpen.trim()) buf.push(afterOpen);
        let cur = lineNo + 1;
        while (cur <= doc.lines) {
          const l = doc.line(cur);
          const idx = l.text.indexOf('$$');
          if (idx !== -1) {
            const before = l.text.slice(0, idx);
            if (before.trim()) buf.push(before);
            endLine = l;
            break;
          }
          buf.push(l.text);
          endLine = l;
          cur++;
        }
        tex = buf.join('\n').trim();
      }

      const mathMeta = mathByLine.get(lineNo);
      const touching = selectionTouches(state, startLine.from, endLine.to);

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
          }).range(startLine.from, endLine.to),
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

      lineNo = endLine.number + 1;
      continue;
    }

    // 3. Academic directives `::: theorem ...` / `:::`
    const dirMeta = directiveByLine.get(lineNo);
    if (dirMeta) {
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
    if (
      trimmed.startsWith('|') &&
      lineNo + 1 <= doc.lines &&
      isSeparatorLine(doc.line(lineNo + 1).text.trim())
    ) {
      const startLine = line;
      const headers = splitPipeRow(trimmed);
      const alignments = parseAligns(doc.line(lineNo + 1).text.trim());
      const rows: string[][] = [];
      let endLine = doc.line(lineNo + 1);
      let cur = lineNo + 2;
      while (cur <= doc.lines && doc.line(cur).text.trim().startsWith('|')) {
        rows.push(splitPipeRow(doc.line(cur).text.trim()));
        endLine = doc.line(cur);
        cur++;
      }

      let caption: string | undefined;
      if (cur <= doc.lines) {
        const capMatch = doc
          .line(cur)
          .text.trim()
          .match(/^(?:Table:|:\s)\s*(.+?)(?:\s*\{#([a-zA-Z0-9:_-]+)\})?$/);
        if (capMatch) {
          caption = capMatch[1].trim();
          endLine = doc.line(cur);
          cur++;
        }
      }

      const touching = selectionTouches(state, startLine.from, endLine.to);
      if (!touching) {
        const tableNum = tabByLine.get(lineNo)?.number ?? 1;
        decos.push(
          Decoration.replace({
            widget: new LiveTableWidget(
              headers,
              alignments,
              rows,
              caption,
              tableNum,
              startLine.from,
            ),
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
    const figMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)(?:\{([^}]*)\})?$/);
    if (figMatch) {
      if (!selectionOnLine(state, line.from, line.to)) {
        const caption = figMatch[1].trim();
        const src = figMatch[2].trim();
        const attrs = figMatch[3] || '';
        const widthMatch = attrs.match(FIGURE_WIDTH_ATTR_REGEX);
        const asset = ctx.assets.get(src);
        const resolvedUrl =
          asset?.dataUrl || (src.startsWith('data:') || src.startsWith('blob:') ? src : undefined);
        const figNum = figByLine.get(lineNo)?.number ?? 1;
        decos.push(
          Decoration.replace({
            widget: new LiveFigureWidget(
              src,
              resolvedUrl,
              caption,
              figNum,
              widthMatch?.[1],
              line.from,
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
            widget: new HorizontalRuleWidget(),
          }).range(line.from, line.to),
        );
      }
      lineNo++;
      continue;
    }

    // 7. Heading `# ...` (Document Title H1 with LaTeX bars, or numbered LaTeX sections)
    const hMatch = line.text.match(/^(#{1,4})(\s+)(.+)$/);
    if (hMatch) {
      const meta = headingByLine.get(lineNo);
      const isTitle = Boolean(meta?.isTitle);
      const effectiveLevel = meta?.level ?? hMatch[1].length;
      const touchingLine = selectionOnLine(state, line.from, line.to);

      decos.push(
        Decoration.line({
          class: isTitle
            ? 'cm-live-doc-title'
            : `cm-live-h cm-live-h${effectiveLevel}`,
        }).range(line.from),
      );

      if (!touchingLine) {
        const hashEnd = line.from + hMatch[1].length + hMatch[2].length;
        if (!isTitle && meta?.number) {
          decos.push(
            Decoration.replace({
              widget: new SectionNumberWidget(meta.number, effectiveLevel),
            }).range(line.from, hashEnd),
          );
        } else {
          decos.push(Decoration.replace({}).range(line.from, hashEnd));
        }

        const trailingLabel = line.text.match(/\s*\{#[a-zA-Z0-9:_-]+\}\s*$/);
        if (trailingLabel && trailingLabel.index !== undefined) {
          decos.push(
            Decoration.replace({}).range(line.from + trailingLabel.index, line.to),
          );
        }
      }

      decorateInlineTokensOnLine(state, line, parsed, ctx, decos, true);
      lineNo++;
      continue;
    }

    // 8. Blockquote
    if (trimmed.startsWith('>')) {
      decos.push(Decoration.line({ class: 'cm-live-blockquote' }).range(line.from));
      const gtIdx = line.text.indexOf('>');
      if (!selectionOnLine(state, line.from, line.to) && gtIdx !== -1) {
        const hideEnd =
          line.text[gtIdx + 1] === ' ' ? line.from + gtIdx + 2 : line.from + gtIdx + 1;
        decos.push(Decoration.replace({}).range(line.from + gtIdx, hideEnd));
      }
    }

    // 9. Footnote definition line
    if (/^\[\^[^\]]+\]:/.test(trimmed)) {
      decos.push(Decoration.line({ class: 'cm-live-footnote-def' }).range(line.from));
    }

    // 10. Regular line inline tokens
    decorateInlineTokensOnLine(state, line, parsed, ctx, decos, false);
    lineNo++;
  }

  return Decoration.set(decos, true);
}

function decorateInlineTokensOnLine(
  state: EditorState,
  line: { from: number; to: number; text: string },
  parsed: ParsedDocument,
  ctx: LivePreviewContext,
  decos: Array<Range<Decoration>>,
  skipHeadingLabelEnd: boolean,
) {
  const text = line.text;
  const maxLen = skipHeadingLabelEnd
    ? text.replace(/\s*\{#[a-zA-Z0-9:_-]+\}\s*$/, '').length
    : text.length;

  let i = 0;
  while (i < maxLen) {
    if (text[i] === '\\' && i + 1 < maxLen) {
      const rest = text.slice(i, maxLen);

      const lCite = rest.match(/^\\(cite[pt]?)(?:\[([^\]]*)\])?\{([^}]+)\}/);
      if (lCite) {
        const from = line.from + i;
        const to = from + lCite[0].length;
        if (!selectionTouches(state, from, to)) {
          const keys = lCite[3]
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean);
          const { label, tooltip, unresolved } = formatCiteChip(
            keys,
            lCite[1] as 'cite' | 'citep' | 'citet',
            lCite[2],
            ctx,
            parsed,
          );
          decos.push(
            Decoration.replace({
              widget: new AcademicChipWidget(label, tooltip, 'citation', unresolved, from),
            }).range(from, to),
          );
        } else {
          decos.push(Decoration.mark({ class: 'cm-live-syntax-active' }).range(from, to));
        }
        i += lCite[0].length;
        continue;
      }

      const lRef = rest.match(/^\\(eqref|autoref|ref)\{([^}]+)\}/);
      if (lRef) {
        const from = line.from + i;
        const to = from + lRef[0].length;
        if (!selectionTouches(state, from, to)) {
          const { label, tooltip, unresolved } = formatRefChip(
            lRef[2].trim(),
            lRef[1] === 'eqref',
            parsed.labels,
          );
          decos.push(
            Decoration.replace({
              widget: new AcademicChipWidget(label, tooltip, 'ref', unresolved, from),
            }).range(from, to),
          );
        } else {
          decos.push(Decoration.mark({ class: 'cm-live-syntax-active' }).range(from, to));
        }
        i += lRef[0].length;
        continue;
      }

      i += 2;
      continue;
    }

    // Inline math `$ ... $`
    if (text[i] === '$' && text[i + 1] !== '$') {
      let end = i + 1;
      while (end < maxLen) {
        if (text[end] === '\\') {
          end += 2;
          continue;
        }
        if (text[end] === '$' && text[end + 1] !== '$') break;
        end++;
      }
      if (end < maxLen && end > i + 1) {
        const from = line.from + i;
        const to = line.from + end + 1;
        const tex = text.slice(i + 1, end).trim();
        if (!selectionTouches(state, from, to)) {
          decos.push(
            Decoration.replace({
              widget: new InlineMathWidget(tex, from),
            }).range(from, to),
          );
        } else {
          decos.push(Decoration.mark({ class: 'cm-live-math-source-inline' }).range(from, to));
          decos.push(
            Decoration.widget({
              widget: new InlineMathLiveHintWidget(tex),
              side: 1,
            }).range(to),
          );
        }
        i = end + 1;
        continue;
      }
    }

    // Inline code
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1 && end < maxLen) {
        const from = line.from + i;
        const to = line.from + end + 1;
        const touching = selectionTouches(state, from, to);
        decos.push(Decoration.mark({ class: 'cm-live-inline-code' }).range(from + 1, to - 1));
        if (!touching) {
          decos.push(Decoration.replace({}).range(from, from + 1));
          decos.push(Decoration.replace({}).range(to - 1, to));
        }
        i = end + 1;
        continue;
      }
    }

    // Footnote reference
    if (text[i] === '[' && text[i + 1] === '^') {
      const end = text.indexOf(']', i + 2);
      if (end !== -1 && end < maxLen && text[end + 1] !== ':') {
        const id = text.slice(i + 2, end).trim();
        const from = line.from + i;
        const to = line.from + end + 1;
        if (!selectionTouches(state, from, to) && id) {
          const fn = parsed.footnotes.get(id);
          decos.push(
            Decoration.replace({
              widget: new AcademicChipWidget(
                fn ? String(fn.number) : `?${id}`,
                fn ? fn.raw : `Missing footnote [^${id}]`,
                'footnote',
                !fn,
                from,
              ),
            }).range(from, to),
          );
        }
        i = end + 1;
        continue;
      }
    }

    // Bracketed citation or cross-reference `[@...]`
    if (text[i] === '[' && text[i + 1] === '@') {
      const end = text.indexOf(']', i + 2);
      if (end !== -1 && end < maxLen) {
        const inside = text.slice(i + 1, end).trim();
        const from = line.from + i;
        const to = line.from + end + 1;
        const touching = selectionTouches(state, from, to);

        const refMatch = inside.match(
          /^@((?:eq|sec|thm|lem|prop|cor|def|asm|rem|fig|tab|alg):[a-zA-Z0-9:_-]+)$/,
        );
        if (refMatch) {
          if (!touching) {
            const { label, tooltip, unresolved } = formatRefChip(
              refMatch[1],
              refMatch[1].startsWith('eq:'),
              parsed.labels,
            );
            decos.push(
              Decoration.replace({
                widget: new AcademicChipWidget(label, tooltip, 'ref', unresolved, from),
              }).range(from, to),
            );
          } else {
            decos.push(Decoration.mark({ class: 'cm-live-syntax-active' }).range(from, to));
          }
          i = end + 1;
          continue;
        }

        const citeParts = inside.split(';').map((p) => p.trim());
        const keys: string[] = [];
        let locator: string | undefined;
        let valid = true;
        for (const p of citeParts) {
          const m = p.match(/^@([a-zA-Z0-9_:-]+)(?:,\s*(.+))?$/);
          if (!m) {
            valid = false;
            break;
          }
          keys.push(m[1]);
          if (m[2]) locator = m[2].trim();
        }
        if (valid && keys.length > 0) {
          if (!touching) {
            const { label, tooltip, unresolved } = formatCiteChip(
              keys,
              'citep',
              locator,
              ctx,
              parsed,
            );
            decos.push(
              Decoration.replace({
                widget: new AcademicChipWidget(label, tooltip, 'citation', unresolved, from),
              }).range(from, to),
            );
          } else {
            decos.push(Decoration.mark({ class: 'cm-live-syntax-active' }).range(from, to));
          }
          i = end + 1;
          continue;
        }
      }
    }

    // Bold `**...**`
    if (text[i] === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2);
      if (end !== -1 && end < maxLen && end > i + 2) {
        const from = line.from + i;
        const to = line.from + end + 2;
        const touching = selectionTouches(state, from, to);
        decos.push(Decoration.mark({ class: 'cm-live-strong' }).range(from + 2, to - 2));
        if (!touching) {
          decos.push(Decoration.replace({}).range(from, from + 2));
          decos.push(Decoration.replace({}).range(to - 2, to));
        }
        decorateInnerMathOnly(state, line.from, text, i + 2, end, decos);
        i = end + 2;
        continue;
      }
    }

    // Strikethrough
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end !== -1 && end < maxLen && end > i + 2) {
        const from = line.from + i;
        const to = line.from + end + 2;
        const touching = selectionTouches(state, from, to);
        decos.push(Decoration.mark({ class: 'cm-live-strike' }).range(from + 2, to - 2));
        if (!touching) {
          decos.push(Decoration.replace({}).range(from, from + 2));
          decos.push(Decoration.replace({}).range(to - 2, to));
        }
        i = end + 2;
        continue;
      }
    }

    // Italic `*...*`
    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      let end = i + 1;
      while (end < maxLen) {
        if (text[end] === '\\') {
          end += 2;
          continue;
        }
        if (text[end] === '*' && text[end + 1] !== '*' && text[end - 1] !== ' ') break;
        end++;
      }
      if (end < maxLen && end > i + 1) {
        const from = line.from + i;
        const to = line.from + end + 1;
        const touching = selectionTouches(state, from, to);
        decos.push(Decoration.mark({ class: 'cm-live-em' }).range(from + 1, to - 1));
        if (!touching) {
          decos.push(Decoration.replace({}).range(from, from + 1));
          decos.push(Decoration.replace({}).range(to - 1, to));
        }
        decorateInnerMathOnly(state, line.from, text, i + 1, end, decos);
        i = end + 1;
        continue;
      }
    }

    // Link `[text](url)`
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1 && closeParen < maxLen) {
          const from = line.from + i;
          const to = line.from + closeParen + 1;
          const touching = selectionTouches(state, from, to);
          decos.push(
            Decoration.mark({ class: 'cm-live-link' }).range(from + 1, line.from + closeBracket),
          );
          if (!touching) {
            decos.push(Decoration.replace({}).range(from, from + 1));
            decos.push(Decoration.replace({}).range(line.from + closeBracket, to));
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    i++;
  }
}

function decorateInnerMathOnly(
  state: EditorState,
  lineFrom: number,
  text: string,
  start: number,
  end: number,
  decos: Array<Range<Decoration>>,
) {
  let i = start;
  while (i < end) {
    if (text[i] === '$' && text[i + 1] !== '$') {
      let close = i + 1;
      while (close < end && !(text[close] === '$' && text[close - 1] !== '\\')) close++;
      if (close < end && close > i + 1) {
        const from = lineFrom + i;
        const to = lineFrom + close + 1;
        const tex = text.slice(i + 1, close).trim();
        if (!selectionTouches(state, from, to)) {
          decos.push(
            Decoration.replace({
              widget: new InlineMathWidget(tex, from),
            }).range(from, to),
          );
        }
        i = close + 1;
        continue;
      }
    }
    i++;
  }
}

function formatCiteChip(
  keys: string[],
  command: 'cite' | 'citep' | 'citet',
  locator: string | undefined,
  ctx: LivePreviewContext,
  parsed: ParsedDocument,
): { label: string; tooltip: string; unresolved: boolean } {
  const unresolved = keys.some((k) => !ctx.bibMap.has(k));
  const label = formatInlineCitation(
    keys,
    ctx.bibMap,
    parsed.citationOrder,
    ctx.bibliographyStyle,
    command,
    locator,
  );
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
  const text =
    isEqRef || target.kind === 'equation'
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
    livePreviewContextField.init(() => initialContext),
    livePreviewField,
  ];
}
