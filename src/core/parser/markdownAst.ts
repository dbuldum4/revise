import { getDisplayMathEnvironment, isUnnumberedMath } from '../utils/katex';
import { FIGURE_WIDTH_ATTR_REGEX } from '../utils/figureWidth';

export type DirectiveKind =
  | 'theorem'
  | 'lemma'
  | 'proposition'
  | 'corollary'
  | 'definition'
  | 'assumption'
  | 'remark'
  | 'example'
  | 'proof'
  | 'algorithm'
  | 'abstract'
  | 'epistemic'
  | 'callout'
  | 'note'
  | 'warning';

export const NUMBERED_DIRECTIVES = new Set<DirectiveKind>([
  'theorem',
  'lemma',
  'proposition',
  'corollary',
  'definition',
  'assumption',
  'remark',
  'example',
  'algorithm',
]);

export const DIRECTIVE_DISPLAY_NAMES: Record<DirectiveKind, string> = {
  theorem: 'Theorem',
  lemma: 'Lemma',
  proposition: 'Proposition',
  corollary: 'Corollary',
  definition: 'Definition',
  assumption: 'Assumption',
  remark: 'Remark',
  example: 'Example',
  proof: 'Proof',
  algorithm: 'Algorithm',
  abstract: 'Abstract',
  epistemic: 'Epistemic Status',
  callout: 'Note',
  note: 'Note',
  warning: 'Caution',
};

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'emphasis'; children: InlineNode[] }
  | { type: 'strikethrough'; children: InlineNode[] }
  | { type: 'code'; value: string }
  | { type: 'mathInline'; tex: string }
  | { type: 'link'; text: InlineNode[]; url: string }
  | { type: 'image'; alt: string; src: string }
  | {
      type: 'citation';
      keys: string[];
      command: 'cite' | 'citep' | 'citet';
      locator?: string;
      prenote?: string;
    }
  | { type: 'ref'; label: string; isEqRef: boolean }
  | { type: 'footnoteRef'; id: string };

export interface ListItem {
  children: InlineNode[];
  subBlocks?: BlockNode[];
}

export type BlockNode =
  | {
      type: 'heading';
      level: 1 | 2 | 3 | 4;
      isTitle?: boolean;
      number: string;
      isAppendix: boolean;
      label: string;
      rawText: string;
      children: InlineNode[];
      line: number;
    }
  | {
      type: 'paragraph';
      children: InlineNode[];
      line: number;
    }
  | {
      type: 'mathBlock';
      tex: string;
      label?: string;
      number?: number;
      unnumbered: boolean;
      line: number;
    }
  | {
      type: 'directive';
      kind: DirectiveKind;
      title?: string;
      label?: string;
      number?: number;
      displayLabel: string;
      blocks: BlockNode[];
      line: number;
    }
  | {
      type: 'figure';
      src: string;
      alt: string;
      caption: InlineNode[];
      rawCaption: string;
      label?: string;
      number: number;
      width?: string;
      line: number;
    }
  | {
      type: 'table';
      headers: InlineNode[][];
      alignments: Array<'left' | 'center' | 'right'>;
      rows: InlineNode[][][];
      caption?: InlineNode[];
      rawCaption?: string;
      label?: string;
      number: number;
      line: number;
    }
  | {
      type: 'codeBlock';
      language: string;
      code: string;
      line: number;
    }
  | {
      type: 'blockquote';
      blocks: BlockNode[];
      line: number;
    }
  | {
      type: 'list';
      ordered: boolean;
      start?: number;
      items: ListItem[];
      line: number;
    }
  | {
      type: 'hr';
      line: number;
    };

export interface LabelTarget {
  label: string;
  kind: 'section' | 'equation' | 'theorem' | 'figure' | 'table';
  prefix: string;
  number: string;
  title?: string;
  line: number;
}

export interface FootnoteDef {
  id: string;
  number: number;
  raw: string;
  children: InlineNode[];
}

export interface OutlineItem {
  level: 1 | 2 | 3 | 4;
  number: string;
  title: string;
  label: string;
  line: number;
  isAppendix: boolean;
}

export interface ParsedDocument {
  blocks: BlockNode[];
  documentTitle?: string;
  titleLine?: number;
  labels: Map<string, LabelTarget>;
  footnotes: Map<string, FootnoteDef>;
  footnoteOrder: string[];
  citedKeys: string[];
  citationOrder: Map<string, number>;
  outline: OutlineItem[];
  usedDirectives: Set<DirectiveKind>;
  hasMath: boolean;
  hasTables: boolean;
  hasFigures: boolean;
  hasCodeBlocks: boolean;
  hasAppendix: boolean;
}

interface ParseContext {
  titleModeH1: boolean;
  documentTitle?: string;
  titleLine?: number;
  secCounters: [number, number, number];
  appendixMode: boolean;
  appendixCounter: number;
  eqCounter: number;
  figCounter: number;
  tabCounter: number;
  directiveCounters: Map<DirectiveKind, number>;
  labels: Map<string, LabelTarget>;
  footnotesRaw: Map<string, string>;
  footnotes: Map<string, FootnoteDef>;
  footnoteOrder: string[];
  citedKeys: string[];
  citationOrder: Map<string, number>;
  outline: OutlineItem[];
  usedDirectives: Set<DirectiveKind>;
  hasMath: boolean;
  hasTables: boolean;
  hasFigures: boolean;
  hasCodeBlocks: boolean;
  hasAppendix: boolean;
}

const VALID_DIRECTIVES = new Set<string>(Object.keys(DIRECTIVE_DISPLAY_NAMES));
const MAX_PARSE_DEPTH = 32;
const DIRECTIVE_OPEN = /^:::\s*([a-zA-Z]+)(?:\s+(.*))?$/;
const TRAILING_LABEL = /\s*\{#([\p{L}\p{N}:_+./-]+)\}$/u;
const LEADING_LABEL = /^\{#([\p{L}\p{N}:_+./-]+)\}/u;

type CodeFence = { marker: string; language: string };

function openCodeFence(line: string): CodeFence | undefined {
  const match = line.match(/^(`{3,})([^`]*)$|^(~{3,})(.*)$/);
  if (match) {
    const info = match[2] ?? match[4];
    return { marker: match[1] ?? match[3], language: info.trim().split(/\s+/)[0] };
  }
}

function closesCodeFence(line: string, fence: CodeFence): boolean {
  return line.startsWith(fence.marker) && /^(?:`+|~+)$/.test(line);
}

export function stripFencedCode(source: string): string {
  let fence: CodeFence | undefined;
  return source.split('\n').map((line) => {
    const trimmed = line.trim();
    if (fence) {
      if (closesCodeFence(trimmed, fence)) fence = undefined;
      return '';
    }
    fence = openCodeFence(trimmed);
    return fence ? '' : line;
  }).join('\n');
}

// Directives and document-level pre-passes must ignore their own syntax in verbatim blocks.
function opaqueBlockLines() {
  let fence: CodeFence | undefined;
  let inMath = false;
  return (trimmed: string): boolean => {
    if (fence) {
      if (closesCodeFence(trimmed, fence)) fence = undefined;
      return true;
    }
    if (inMath) {
      if (findUnescapedDelimiter(trimmed, '$$', 0) !== -1) inMath = false;
      return true;
    }
    fence = openCodeFence(trimmed);
    if (fence) return true;
    if (trimmed.startsWith('$$')) {
      inMath = findUnescapedDelimiter(trimmed, '$$', 2) === -1;
      return true;
    }
    return false;
  };
}

function matchDirective(line: string): RegExpMatchArray | null {
  const match = line.match(DIRECTIVE_OPEN);
  return match && VALID_DIRECTIVES.has(match[1].toLowerCase()) ? match : null;
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 48) || 'section'
  );
}

export function parseAcademicMarkdown(body: string): ParsedDocument {
  const normalized = body.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');

  // Appendix H1s do not compete with the opening title.
  const isOpaque = opaqueBlockLines();
  let directiveDepth = 0;
  let firstH1IsAppendix = false;
  let sawH1 = false;
  let mainH1Count = 0;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (isOpaque(trimmed)) continue;
    if (matchDirective(trimmed)) directiveDepth++;
    if (trimmed === ':::') directiveDepth = Math.max(0, directiveDepth - 1);
    if (directiveDepth || !/^ {0,3}#\s+/.test(rawLine)) continue;
    const isAppendix = /^#\s+appendix\b/i.test(trimmed);
    if (!sawH1) firstH1IsAppendix = isAppendix;
    sawH1 = true;
    if (!isAppendix) mainH1Count++;
  }
  const titleModeH1 = mainH1Count === 1 && !firstH1IsAppendix;

  const ctx: ParseContext = {
    titleModeH1,
    secCounters: [0, 0, 0],
    appendixMode: false,
    appendixCounter: 0,
    eqCounter: 0,
    figCounter: 0,
    tabCounter: 0,
    directiveCounters: new Map(),
    labels: new Map(),
    footnotesRaw: new Map(),
    footnotes: new Map(),
    footnoteOrder: [],
    citedKeys: [],
    citationOrder: new Map(),
    outline: [],
    usedDirectives: new Set(),
    hasMath: false,
    hasTables: false,
    hasFigures: false,
    hasCodeBlocks: false,
    hasAppendix: false,
  };

  // Pre-pass: extract footnote definitions `[^id]: ...`
  const contentLines: Array<{ text: string; lineNum: number }> = [];
  const isFootnoteOpaque = opaqueBlockLines();
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const fnMatch = !isFootnoteOpaque(line.trim()) && line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (fnMatch) {
      const id = fnMatch[1].trim();
      const parts = [fnMatch[2]];
      while (
        i + 1 < rawLines.length &&
        /^(?: {2,}|\t)\S/.test(rawLines[i + 1]) &&
        !openCodeFence(rawLines[i + 1].trim()) &&
        !rawLines[i + 1].trim().startsWith('$$')
      ) {
        i++;
        parts.push(rawLines[i].trim());
      }
      ctx.footnotesRaw.set(id, parts.join(' ').trim());
    } else {
      contentLines.push({ text: line, lineNum: i + 1 });
    }
  }

  const blocks = parseBlocks(contentLines, ctx);

  // Keep unused definitions available without adding them to the cited bibliography.
  const unusedFootnotesContext = { ...ctx, citedKeys: [], citationOrder: new Map<string, number>() };
  for (const id of ctx.footnotesRaw.keys()) {
    if (!ctx.footnotes.has(id)) registerFootnote(id, unusedFootnotesContext, 0);
  }

  return {
    blocks,
    documentTitle: ctx.documentTitle,
    titleLine: ctx.titleLine,
    labels: ctx.labels,
    footnotes: ctx.footnotes,
    footnoteOrder: ctx.footnoteOrder,
    citedKeys: ctx.citedKeys,
    citationOrder: ctx.citationOrder,
    outline: ctx.outline,
    usedDirectives: ctx.usedDirectives,
    hasMath: ctx.hasMath,
    hasTables: ctx.hasTables,
    hasFigures: ctx.hasFigures,
    hasCodeBlocks: ctx.hasCodeBlocks,
    hasAppendix: ctx.hasAppendix,
  };
}

function parseBlocks(
  lines: Array<{ text: string; lineNum: number }>,
  ctx: ParseContext,
  depth = 0,
): BlockNode[] {
  if (depth >= MAX_PARSE_DEPTH) {
    return lines.length ? [{
      type: 'paragraph',
      children: [{ type: 'text', value: lines.map(({ text }) => text).join('\n') }],
      line: lines[0].lineNum,
    }] : [];
  }
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const { text, lineNum } = lines[i];
    const trimmed = text.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr', line: lineNum });
      i++;
      continue;
    }

    // Fenced code block ```lang
    const codeOpen = openCodeFence(trimmed);
    if (codeOpen) {
      const { language } = codeOpen;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closesCodeFence(lines[i].text.trim(), codeOpen)) {
        codeLines.push(lines[i].text);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```
      ctx.hasCodeBlocks = true;
      blocks.push({
        type: 'codeBlock',
        language,
        code: codeLines.join('\n'),
        line: lineNum,
      });
      continue;
    }

    // Academic fenced directive `::: theorem {#thm:main "Title"}`
    const dirOpen = matchDirective(trimmed);
    if (dirOpen) {
      const kind = dirOpen[1].toLowerCase() as DirectiveKind;
      const meta = parseDirectiveHeader(dirOpen[2] || '');
      const innerLines: Array<{ text: string; lineNum: number }> = [];
      i++;
      let directiveDepth = 1;
      const isInnerOpaque = opaqueBlockLines();
      while (i < lines.length) {
        const curTrim = lines[i].text.trim();
        if (!isInnerOpaque(curTrim)) {
          if (matchDirective(curTrim)) directiveDepth++;
          if (curTrim === ':::' && --directiveDepth === 0) {
            i++;
            break;
          }
        }
        innerLines.push(lines[i]);
        i++;
      }

      ctx.usedDirectives.add(kind);
      let num: number | undefined;
      if (NUMBERED_DIRECTIVES.has(kind)) {
        num = (ctx.directiveCounters.get(kind) || 0) + 1;
        ctx.directiveCounters.set(kind, num);
      }

      const baseName = DIRECTIVE_DISPLAY_NAMES[kind];
      const displayLabel = num !== undefined ? `${baseName} ${num}` : baseName;

      if (meta.label && num !== undefined) {
        ctx.labels.set(meta.label, {
          label: meta.label,
          kind: 'theorem',
          prefix: baseName,
          number: String(num),
          title: meta.title,
          line: lineNum,
        });
      }

      const innerBlocks = parseBlocks(innerLines, ctx, depth + 1);
      blocks.push({
        type: 'directive',
        kind,
        title: meta.title,
        label: meta.label,
        number: num,
        displayLabel,
        blocks: innerBlocks,
        line: lineNum,
      });
      continue;
    }

    // Display math block `$$...$$` or `$$*`
    if (trimmed.startsWith('$$')) {
      const starUnnumbered = trimmed.startsWith('$$*');
      const mathLines: string[] = [];
      let current = trimmed.slice(starUnnumbered ? 3 : 2);
      let tail = '';
      i++;
      while (true) {
        const end = findUnescapedDelimiter(current, '$$', 0);
        if (end !== -1) {
          mathLines.push(current.slice(0, end));
          tail = current.slice(end + 2).trimStart();
          break;
        }
        mathLines.push(current);
        if (i === lines.length) break;
        current = lines[i++].text;
      }

      let mathBody = mathLines.join('\n').trim();
      const trailingLabel = tail.match(LEADING_LABEL);
      const innerLabel = mathBody.match(TRAILING_LABEL);
      let attributeLabel: string | undefined;
      if (trailingLabel) {
        attributeLabel = trailingLabel[1];
        tail = tail.slice(trailingLabel[0].length).trimStart();
      } else if (innerLabel) {
        attributeLabel = innerLabel[1];
        mathBody = mathBody.slice(0, innerLabel.index).trimEnd();
      }

      const math = registerMathRows(mathBody, attributeLabel, starUnnumbered, lineNum, ctx);
      ctx.hasMath = true;
      blocks.push({ type: 'mathBlock', ...math, line: lineNum });
      if (tail) {
        blocks.push({ type: 'paragraph', children: parseInlines(tail, ctx), line: lines[i - 1].lineNum });
      }
      continue;
    }

    // Heading `# ...`
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const rawLevel = headingMatch[1].length as 1 | 2 | 3 | 4;
      let rawTitle = headingMatch[2].trim();
      let explicitLabel: string | undefined;
      const labelMatch = rawTitle.match(TRAILING_LABEL);
      if (labelMatch) {
        explicitLabel = labelMatch[1];
        rawTitle = rawTitle.slice(0, labelMatch.index).trim();
      }

      if (depth > 0) {
        blocks.push({
          type: 'paragraph',
          children: [{ type: 'strong', children: parseInlines(rawTitle, ctx) }],
          line: lineNum,
        });
        i++;
        continue;
      }

      // Single `# Title` at the top acts as the document title (rendered with LaTeX bars)
      if (ctx.titleModeH1 && rawLevel === 1 && ctx.documentTitle === undefined && !/^appendix\b/i.test(rawTitle)) {
        ctx.documentTitle = rawTitle;
        ctx.titleLine = lineNum;
        blocks.push({
          type: 'heading',
          level: 1,
          isTitle: true,
          number: '',
          isAppendix: false,
          label: explicitLabel || 'doc:title',
          rawText: rawTitle,
          children: parseInlines(rawTitle, ctx),
          line: lineNum,
        });
        i++;
        continue;
      }

      // When `# Title` is used as title, `##` maps to section level 1, `###` to 2, `####` to 3
      const level = (ctx.titleModeH1 ? Math.max(1, rawLevel - 1) : rawLevel) as 1 | 2 | 3 | 4;

      // Check for Appendix transition on top-level section `Appendix`
      if (level === 1 && /^appendix\b/i.test(rawTitle) && !ctx.appendixMode) {
        ctx.appendixMode = true;
        ctx.hasAppendix = true;
        ctx.appendixCounter = 0;
        ctx.secCounters = [0, 0, 0];
      }

      let number = '';
      if (ctx.appendixMode) {
        if (level === 1) {
          ctx.appendixCounter++;
          ctx.secCounters[1] = 0;
          ctx.secCounters[2] = 0;
          const letter = String.fromCharCode(64 + Math.min(26, ctx.appendixCounter));
          number = letter;
        } else if (level === 2) {
          if (ctx.appendixCounter === 0) ctx.appendixCounter = 1;
          ctx.secCounters[1]++;
          ctx.secCounters[2] = 0;
          const letter = String.fromCharCode(64 + Math.min(26, ctx.appendixCounter));
          number = `${letter}.${ctx.secCounters[1]}`;
        } else if (level === 3) {
          if (ctx.appendixCounter === 0) ctx.appendixCounter = 1;
          if (ctx.secCounters[1] === 0) ctx.secCounters[1] = 1;
          ctx.secCounters[2]++;
          const letter = String.fromCharCode(64 + Math.min(26, ctx.appendixCounter));
          number = `${letter}.${ctx.secCounters[1]}.${ctx.secCounters[2]}`;
        }
      } else {
        if (level === 1) {
          ctx.secCounters[0]++;
          ctx.secCounters[1] = 0;
          ctx.secCounters[2] = 0;
          number = `${ctx.secCounters[0]}`;
        } else if (level === 2) {
          if (ctx.secCounters[0] === 0) ctx.secCounters[0] = 1;
          ctx.secCounters[1]++;
          ctx.secCounters[2] = 0;
          number = `${ctx.secCounters[0]}.${ctx.secCounters[1]}`;
        } else if (level === 3) {
          if (ctx.secCounters[0] === 0) ctx.secCounters[0] = 1;
          if (ctx.secCounters[1] === 0) ctx.secCounters[1] = 1;
          ctx.secCounters[2]++;
          number = `${ctx.secCounters[0]}.${ctx.secCounters[1]}.${ctx.secCounters[2]}`;
        }
      }

      const baseLabel = explicitLabel || `sec:${slugify(rawTitle)}`;
      let label = baseLabel;
      for (let suffix = 2; ctx.labels.has(label); suffix++) label = `${baseLabel}-${suffix}`;
      ctx.labels.set(label, {
        label,
        kind: 'section',
        prefix: ctx.appendixMode ? 'Appendix' : 'Section',
        number: number || rawTitle,
        title: rawTitle,
        line: lineNum,
      });

      ctx.outline.push({
        level,
        number,
        title: rawTitle,
        label,
        line: lineNum,
        isAppendix: ctx.appendixMode,
      });

      blocks.push({
        type: 'heading',
        level,
        number,
        isAppendix: ctx.appendixMode,
        label,
        rawText: rawTitle,
        children: parseInlines(rawTitle, ctx),
        line: lineNum,
      });
      i++;
      continue;
    }

    // Standalone Figure `![Caption](src){#fig:id width=80%}`
    const figMatch = matchFigure(trimmed);
    if (figMatch) {
      const { rawCaption, src, attrs } = figMatch;
      ctx.figCounter++;
      ctx.hasFigures = true;
      if (attrs.label) {
        ctx.labels.set(attrs.label, {
          label: attrs.label,
          kind: 'figure',
          prefix: 'Figure',
          number: String(ctx.figCounter),
          title: rawCaption,
          line: lineNum,
        });
      }
      blocks.push({
        type: 'figure',
        src,
        alt: rawCaption,
        rawCaption,
        caption: parseInlines(rawCaption, ctx),
        label: attrs.label,
        number: ctx.figCounter,
        width: attrs.width,
        line: lineNum,
      });
      i++;
      continue;
    }

    // GFM Table: `| a | b |` followed by `| --- | ---: |`
    if (
      trimmed.startsWith('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1].text.trim())
    ) {
      const headerCells = splitTableRow(trimmed);
      const alignments = parseTableAlignments(lines[i + 1].text.trim());
      i += 2;
      const rawRows: string[][] = [];
      while (i < lines.length && lines[i].text.trim().startsWith('|')) {
        rawRows.push(splitTableRow(lines[i].text.trim()));
        i++;
      }

      // Check optional trailing caption line `Table: Caption {#tab:results}`
      let rawCaption: string | undefined;
      let label: string | undefined;
      if (i < lines.length) {
        const capMatch = lines[i].text
          .trim()
          .match(/^(?:Table:|:\s)\s*(.+?)(?:\s*\{#([a-zA-Z0-9:_-]+)\})?$/);
        if (capMatch) {
          rawCaption = capMatch[1].trim();
          label = capMatch[2];
          i++;
        }
      }

      ctx.tabCounter++;
      ctx.hasTables = true;
      if (label) {
        ctx.labels.set(label, {
          label,
          kind: 'table',
          prefix: 'Table',
          number: String(ctx.tabCounter),
          title: rawCaption,
          line: lineNum,
        });
      }

      blocks.push({
        type: 'table',
        headers: headerCells.map((c) => parseInlines(c, ctx)),
        alignments: headerCells.map((_, idx) => alignments[idx] || 'left'),
        rows: rawRows.map((row) =>
          headerCells.map((_, idx) => parseInlines(row[idx] || '', ctx)),
        ),
        caption: rawCaption ? parseInlines(rawCaption, ctx) : undefined,
        rawCaption,
        label,
        number: ctx.tabCounter,
        line: lineNum,
      });
      continue;
    }

    // Blockquote `> ...`
    if (trimmed.startsWith('>')) {
      const quoteLines: Array<{ text: string; lineNum: number }> = [];
      while (i < lines.length && lines[i].text.trim().startsWith('>')) {
        quoteLines.push({
          text: lines[i].text.replace(/^\s*>\s?/, ''),
          lineNum: lines[i].lineNum,
        });
        i++;
      }
      blocks.push({
        type: 'blockquote',
        blocks: parseBlocks(quoteLines, ctx, depth + 1),
        line: lineNum,
      });
      continue;
    }

    // Unordered or Ordered List
    const listStart = matchListLine(text);
    if (listStart) {
      const { indent, ordered, start } = listStart;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const cur = matchListLine(lines[i].text);
        if (!cur || cur.indent !== indent || cur.ordered !== ordered) break;
        const itemLines = [cur.content];
        i++;
        while (
          i < lines.length &&
          lines[i].text.trim() !== '' &&
          !matchListLine(lines[i].text) &&
          !isBlockBoundary(lines[i].text.trim())
        ) {
          itemLines.push(lines[i].text.trim());
          i++;
        }
        const item: ListItem = { children: parseInlines(itemLines.join(' '), ctx) };
        let next = i;
        while (next < lines.length && !lines[next].text.trim()) next++;
        const nestedStart = matchListLine(lines[next]?.text ?? '');
        if (nestedStart && nestedStart.indent > indent) {
          i = next;
          let nestedIndent = nestedStart.indent;
          while (i < lines.length) {
            const { text } = lines[i];
            if (text.trim()) {
              const lineIndent = leadingIndent(text);
              if (lineIndent <= indent) break;
              nestedIndent = Math.min(nestedIndent, lineIndent);
            }
            i++;
          }
          const nestedLines = lines.slice(next, i).map((line) => ({
            ...line,
            text: line.text.slice(nestedIndent),
          }));
          item.subBlocks = parseBlocks(nestedLines, ctx, depth + 1);
        }
        items.push(item);
      }
      blocks.push({ type: 'list', ordered, ...(ordered && start !== 1 && { start }), items, line: lineNum });
      continue;
    }

    // Paragraph (gather lines until blank line or block boundary)
    const paraLines: string[] = [text];
    i++;
    while (i < lines.length) {
      const nextTrim = lines[i].text.trim();
      if (!nextTrim || isBlockBoundary(nextTrim) || matchListLine(lines[i].text)) {
        break;
      }
      // Check if next line begins a table
      if (
        nextTrim.startsWith('|') &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1].text.trim())
      ) {
        break;
      }
      paraLines.push(lines[i].text);
      i++;
    }

    blocks.push({
      type: 'paragraph',
      children: parseInlines(paraLines.join(' ').trim(), ctx),
      line: lineNum,
    });
  }

  return blocks;
}

function registerMathRows(
  tex: string,
  attributeLabel: string | undefined,
  starred: boolean,
  line: number,
  ctx: ParseContext,
): Pick<Extract<BlockNode, { type: 'mathBlock' }>, 'tex' | 'label' | 'number' | 'unnumbered'> {
  let env = getDisplayMathEnvironment(tex);
  if (starred && env && !env.endsWith('*')) {
    tex = tex.replace('\\begin{' + env + '}', '\\begin{' + env + '*}')
      .replace('\\end{' + env + '}', '\\end{' + env + '*}');
    env += '*';
  }
  const start = env ? ('\\begin{' + env + '}').length : 0;
  const end = env ? tex.lastIndexOf('\\end{' + env + '}') : tex.length;
  const body = tex.slice(start, end === -1 ? undefined : end);
  const multiRow = env !== undefined && /^(align|gather)\*?$/.test(env);
  const rows = multiRow ? splitMathRows(body) : [{ start: 0, end: body.length }];
  const unnumberedEnv = env ? env.endsWith('*') : starred;
  const hasLabel = /\\label\{/.test(withoutMathComments(body));
  let label: string | undefined;
  let number: number | undefined;
  const edited: string[] = [tex.slice(0, start)];
  let offset = 0;

  for (const [index, range] of rows.entries()) {
    const row = body.slice(range.start, range.end);
    const visible = withoutMathComments(row);
    const rowNumber = !unnumberedEnv && !isUnnumberedMath(visible) ? ++ctx.eqCounter : undefined;
    number ??= rowNumber;
    const keepLabels = !multiRow || rowNumber !== undefined || unnumberedEnv;
    const labels = keepLabels
      ? Array.from(visible.matchAll(/\\label\{([^}]+)\}/g), (match) => match[1].trim())
      : [];
    let exportedRow = keepLabels ? row : replaceMathLabels(row, '');
    if (keepLabels && attributeLabel && index === rows.length - 1 && !hasLabel) {
      labels.push(attributeLabel);
      if (env) exportedRow += '\n\\label{' + attributeLabel + '}\n';
    }
    if (env && rowNumber === undefined && labels.length && !/\\tag\*?\s*\{/.test(visible)) {
      exportedRow = replaceMathLabels(exportedRow, '\\tag*{}$&');
    }
    for (const key of labels) {
      label ??= key;
      ctx.labels.set(key, {
        label: key,
        kind: 'equation',
        prefix: 'Equation',
        number: rowNumber === undefined ? '' : String(rowNumber),
        line,
      });
    }
    edited.push(body.slice(offset, range.start), exportedRow);
    offset = range.end;
  }

  edited.push(body.slice(offset), end === -1 ? '' : tex.slice(end));
  return { tex: edited.join(''), label, number, unnumbered: number === undefined };
}

function withoutMathComments(tex: string): string {
  return tex.replace(/\\\\|\\%|%[^\n]*/g, (token) => token.startsWith('%') ? '' : token);
}

function replaceMathLabels(tex: string, replacement: string): string {
  return tex.replace(/\\\\|\\%|%[^\n]*|\\label\{[^}]*\}/g, (token) => {
    return token.startsWith('\\label') ? replacement.replace('$&', () => token) : token;
  });
}

function splitMathRows(body: string): Array<{ start: number; end: number }> {
  const rows: Array<{ start: number; end: number }> = [];
  let braceDepth = 0;
  let envDepth = 0;
  let start = 0;
  const tokens = /\\%|%[^\n]*|\\begin\{[^}]+\}|\\end\{[^}]+\}|\\\\\*?(?:[ \t]*\[[^\]\n]*\])?|\\[{}]|[{}]/g;
  for (const match of body.matchAll(tokens)) {
    const token = match[0];
    if (token.startsWith('\\begin')) envDepth++;
    else if (token.startsWith('\\end')) envDepth = Math.max(0, envDepth - 1);
    else if (token === '{') braceDepth++;
    else if (token === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (token.startsWith('\\\\') && envDepth === 0 && braceDepth === 0) {
      rows.push({ start, end: match.index });
      start = match.index + token.length;
    }
  }
  if (withoutMathComments(body.slice(start)).trim() || !rows.length) {
    rows.push({ start, end: body.length });
  }
  return rows;
}

function isBlockBoundary(trimmed: string): boolean {
  return (
    /^#{1,4}\s+/.test(trimmed) ||
    trimmed.startsWith('$$') ||
    Boolean(openCodeFence(trimmed)) ||
    trimmed.startsWith('>') ||
    Boolean(matchDirective(trimmed)) ||
    trimmed === ':::' ||
    /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
    Boolean(matchFigure(trimmed))
  );
}

function leadingIndent(line: string): number {
  return line.length - line.trimStart().length;
}

function matchListLine(line: string) {
  const match = line.match(/^([ \t]*)(?:[-*+]|(\d{1,9})[.)])\s+(.+)$/);
  if (!match) return null;
  return {
    indent: match[1].length,
    ordered: match[2] !== undefined,
    start: match[2] === undefined ? undefined : Number(match[2]),
    content: match[3].trim(),
  };
}

function isTableSeparator(line: string): boolean {
  if (!line.startsWith('|')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let start = line.startsWith('|') ? 1 : 0;
  for (let i = start; i < line.length; i++) {
    if (line[i] === '\\') {
      i++;
    } else if (line[i] === '`' || line[i] === '$') {
      const span = line[i] === '`' ? findCodeSpan(line, i) : undefined;
      const end = span?.end ?? (line[i] === '$' ? findClosingInlineMath(line, i) : -1);
      if (end !== -1) i = end - 1;
    } else if (line[i] === '|') {
      cells.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (start < line.length) cells.push(line.slice(start).trim());
  return cells;
}

function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(line).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function parseDirectiveHeader(rest: string): { label?: string; title?: string } {
  const trimmed = rest.trim();
  if (!trimmed) return {};
  const brace = trimmed.match(/^\{((?:[^}"']|"[^"]*"|'[^']*')*)\}(.*)$/);
  if (brace) {
    const inside = brace[1];
    const trailing = brace[2].trim();
    const labelMatch = inside.match(/(?:^|\s)#([\p{L}\p{N}:_+./-]+)/u);
    const titleMatch = inside.match(/"([^"]+)"|'([^']+)'/);
    return {
      label: labelMatch ? labelMatch[1] : undefined,
      title: titleMatch ? titleMatch[1] || titleMatch[2] : trailing || undefined,
    };
  }
  const titleQuote = trimmed.match(/^"([^"]+)"$/);
  return { title: titleQuote ? titleQuote[1] : trimmed };
}

function parseAttrs(attrStr: string): { label?: string; width?: string } {
  const labelMatch = attrStr.match(/(?:^|\s)#([\p{L}\p{N}:_+./-]+)/u);
  const widthMatch = attrStr.match(FIGURE_WIDTH_ATTR_REGEX);
  return {
    label: labelMatch ? labelMatch[1] : undefined,
    width: widthMatch ? widthMatch[1] : undefined,
  };
}

type InlineContext = Partial<ParseContext> & Pick<ParseContext,
  'citationOrder' | 'citedKeys' | 'footnoteOrder' | 'footnotes' | 'footnotesRaw' | 'hasMath'
>;

function registerCitationKeys(keys: string[], ctx: InlineContext) {
  for (const k of keys) {
    if (!ctx.citationOrder.has(k)) {
      ctx.citedKeys.push(k);
      ctx.citationOrder.set(k, ctx.citationOrder.size + 1);
    }
  }
}

function registerFootnote(id: string, ctx: InlineContext, depth: number) {
  if (!ctx.footnoteOrder.includes(id)) ctx.footnoteOrder.push(id);
  const raw = ctx.footnotesRaw.get(id);
  if (raw === undefined || ctx.footnotes.has(id)) return;
  const footnote: FootnoteDef = { id, raw, number: ctx.footnotes.size + 1, children: [] };
  ctx.footnotes.set(id, footnote);
  footnote.children = parseInlines(raw, ctx, depth + 1);
}

export function parseInlines(text: string, ctx: InlineContext, depth = 0): InlineNode[] {
  if (depth >= MAX_PARSE_DEPTH) return text ? [{ type: 'text', value: text }] : [];
  const nodes: InlineNode[] = [];
  let i = 0;
  let textBuf = '';

  const flushText = () => {
    if (textBuf) {
      nodes.push({ type: 'text', value: textBuf });
      textBuf = '';
    }
  };

  while (i < text.length) {
    // Escaped character `\$`, `\*`, `\\`
    if (text[i] === '\\' && i + 1 < text.length) {
      const rest = text.slice(i);

      // LaTeX citations: \cite{a,b}, \citep{a,b}, \citet{a}
      const latexCite = rest.match(/^\\(cite[pt]?)(?:\[([^\]]*)\])?(?:\[([^\]]*)\])?\{([^}]+)\}/);
      if (latexCite) {
        flushText();
        const command = latexCite[1] as 'cite' | 'citep' | 'citet';
        const prenote = latexCite[3] === undefined ? undefined : latexCite[2]?.trim();
        const locator = (latexCite[3] ?? latexCite[2])?.trim() || undefined;
        const keys = latexCite[4]
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean);
        registerCitationKeys(keys, ctx);
        nodes.push({ type: 'citation', keys, command, locator, ...(prenote !== undefined && { prenote }) });
        i += latexCite[0].length;
        continue;
      }

      // LaTeX cross-reference: \ref{...}, \eqref{...}, \autoref{...}
      const latexRef = rest.match(/^\\(eqref|autoref|ref)\{([^}]+)\}/);
      if (latexRef) {
        flushText();
        nodes.push({
          type: 'ref',
          label: latexRef[2].trim(),
          isEqRef: latexRef[1] === 'eqref',
        });
        i += latexRef[0].length;
        continue;
      }

      // Escaped markdown punctuation
      if ('*_$[]()!`~#|\\'.includes(text[i + 1])) {
        textBuf += text[i + 1];
        i += 2;
        continue;
      }
    }

    // Inline math `$ ... $` (not `$$`)
    if (text[i] === '$') {
      const end = findClosingInlineMath(text, i);
      if (end !== -1) {
        flushText();
        const tex = text.slice(i + 1, end - 1);
        ctx.hasMath = true;
        nodes.push({ type: 'mathInline', tex });
        i = end;
        continue;
      }
    }

    // Inline code `` `...` ``
    if (text[i] === '`') {
      const span = findCodeSpan(text, i);
      if (span) {
        flushText();
        nodes.push({ type: 'code', value: span.value });
        i = span.end;
        continue;
      }
      const run = text.slice(i).match(/^`+/)![0];
      textBuf += run;
      i += run.length;
      continue;
    }

    // Footnote reference `[^id]`
    if (text[i] === '[' && text[i + 1] === '^') {
      const end = text.indexOf(']', i + 2);
      if (end !== -1) {
        const id = text.slice(i + 2, end).trim();
        if (id && !id.includes(' ')) {
          flushText();
          registerFootnote(id, ctx, depth);
          nodes.push({ type: 'footnoteRef', id });
          i = end + 1;
          continue;
        }
      }
    }

    // Bracketed citation or cross-reference: `[@key1; @key2, p. 4]` or `[@eq:loss]`
    if (text[i] === '[' && text[i + 1] === '@') {
      const end = text.indexOf(']', i + 2);
      if (end !== -1) {
        const inside = text.slice(i + 1, end).trim();
        // Check if single cross-reference `[@eq:...]` / `[@sec:...]` / `[@thm:...]` / `[@fig:...]` / `[@tab:...]`
        const crossRef = inside.match(
          /^@((?:eq|sec|thm|lem|prop|cor|def|asm|rem|fig|tab|alg):[\p{L}\p{N}:_+./-]+)$/u,
        );
        if (crossRef) {
          flushText();
          const label = crossRef[1];
          nodes.push({
            type: 'ref',
            label,
            isEqRef: label.startsWith('eq:'),
          });
          i = end + 1;
          continue;
        }

        // Otherwise bibliographic citation list
        const citeParts = inside.split(';').map((p) => p.trim());
        const keys: string[] = [];
        let locator: string | undefined;
        let valid = true;
        for (const part of citeParts) {
          const m = part.match(/^@([a-zA-Z0-9_.:/+-]+)(?:,\s*(.+))?$/);
          if (!m) {
            valid = false;
            break;
          }
          keys.push(m[1]);
          if (m[2]) locator = m[2].trim();
        }
        if (valid && keys.length > 0) {
          flushText();
          registerCitationKeys(keys, ctx);
          nodes.push({ type: 'citation', keys, command: 'citep', locator });
          i = end + 1;
          continue;
        }
      }
    }

    // Markdown links and images share the same balanced label and destination syntax.
    if (text[i] === '[' || (text[i] === '!' && text[i + 1] === '[')) {
      const image = text[i] === '!';
      const destination = matchLinkDestination(text, image ? i + 1 : i);
      if (destination) {
        flushText();
        const { label, url, end } = destination;
        nodes.push(image
          ? { type: 'image', alt: label.replace(/\\([\[\]\\])/g, '$1'), src: url }
          : { type: 'link', text: parseInlines(label, ctx, depth + 1), url });
        i = end;
        continue;
      }
    }

    if (text.startsWith('***', i)) {
      const end = findUnescapedDelimiter(text, '***', i + 3);
      if (end > i + 3) {
        flushText();
        nodes.push({
          type: 'strong',
          children: [{ type: 'emphasis', children: parseInlines(text.slice(i + 3, end), ctx, depth + 1) }],
        });
        i = end + 3;
        continue;
      }
    }

    // Bold `**...**`
    if (text[i] === '*' && text[i + 1] === '*') {
      const end = findUnescapedDelimiter(text, '**', i + 2);
      if (end !== -1 && end > i + 2) {
        flushText();
        nodes.push({
          type: 'strong',
          children: parseInlines(text.slice(i + 2, end), ctx, depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough `~~...~~`
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = findUnescapedDelimiter(text, '~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flushText();
        nodes.push({
          type: 'strikethrough',
          children: parseInlines(text.slice(i + 2, end), ctx, depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Italic `*...*`
    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      const end = findClosingSingleStar(text, i + 1);
      if (end !== -1) {
        flushText();
        nodes.push({
          type: 'emphasis',
          children: parseInlines(text.slice(i + 1, end), ctx, depth + 1),
        });
        i = end + 1;
        continue;
      }
    }

    textBuf += text[i];
    i++;
  }

  flushText();
  return nodes;
}

function findClosingInlineMath(text: string, open: number): number {
  const start = open + 1;
  if (text[open - 1] === '$' || !text[start] || /[\s$]/.test(text[start])) return -1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '$') {
      const next = text[i + 1] ?? '';
      return !/\s/.test(text[i - 1]) && !/[\d$]/.test(next) ? i + 1 : -1;
    }
    if (text[i] === '\n') return -1;
  }
  return -1;
}

function findCodeSpan(text: string, start: number): { value: string; end: number } | undefined {
  const marker = text.slice(start).match(/^`+/)![0];
  const runs = /`+/g;
  runs.lastIndex = start + marker.length;
  for (let run = runs.exec(text); run; run = runs.exec(text)) {
    if (run[0].length === marker.length) {
      const value = text.slice(start + marker.length, run.index);
      return { value, end: runs.lastIndex };
    }
  }
}

function findUnescapedDelimiter(text: string, delimiter: string, start: number): number {
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text.startsWith(delimiter, i)) return i;
  }
  return -1;
}

function matchFigure(text: string) {
  if (!text.startsWith('![')) return null;
  const link = matchLinkDestination(text, 1);
  if (!link || !link.url) return null;
  const attrs = text.slice(link.end).trim().match(/^(?:\{([^}]*)\})?$/);
  return attrs ? { rawCaption: link.label.trim(), src: link.url, attrs: parseAttrs(attrs[1] ?? '') } : null;
}

function matchLinkDestination(text: string, start: number) {
  const bracket = findMatchingDelimiter(text, start, '[', ']');
  if (bracket === -1 || text[bracket + 1] !== '(') return null;
  const paren = findMatchingDelimiter(text, bracket + 1, '(', ')');
  if (paren === -1) return null;
  return {
    label: text.slice(start + 1, bracket),
    url: text.slice(bracket + 2, paren).trim().replace(/\\([()\\])/g, '$1'),
    end: paren + 1,
  };
}

function findMatchingDelimiter(text: string, openIdx: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return -1;
}

function findClosingSingleStar(text: string, start: number): number {
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text[i] === '*' && text[i + 1] !== '*' && text[i - 1] !== ' ') {
      return i;
    }
  }
  return -1;
}
