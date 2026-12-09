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
      label?: string;
      line: number;
    }
  | {
      type: 'mathBlock';
      tex: string;
      label?: string;
      /** All anchors on this display, including aliases and labels on later rows. */
      labels?: string[];
      rowCount?: number;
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
  /** Empty for a named target without a displayed number. */
  number: string;
  title?: string;
  line: number;
  /** Another label for the same equation row. */
  aliasOf?: string;
}

export function formatLabelTarget(target: LabelTarget): string {
  if (!target.number) return target.title || target.prefix;
  return target.kind === 'equation'
    ? `Eq. (${target.number})`
    : `${target.prefix} ${target.number}`;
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
  labelSuffixes: Map<string, number>;
  footnotesRaw: Map<string, string>;
  footnotes: Map<string, FootnoteDef>;
  footnoteOrder: string[];
  seenFootnotes?: Set<string>;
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
const REF_NAMESPACE = /^(?:eq|sec|thm|lem|prop|cor|def|asm|rem|ex|fig|tab|alg|note|proof|doc):./;
const VALID_IDENTIFIER = /^[\p{L}\p{N}\p{M}_.:/+-]+$/u;
const DIRECTIVE_OPEN = /^:::\s*([a-zA-Z]+)(?:\s+(.*))?$/;
const TRAILING_LABEL = /\s*\{#([\p{L}\p{N}\p{M}:_+./-]+)\}$/u;
const LEADING_LABEL = /^\{#([\p{L}\p{N}\p{M}:_+./-]+)\}/u;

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

  const ctx: ParseContext = {
    titleModeH1: false,
    secCounters: [0, 0, 0],
    appendixMode: false,
    appendixCounter: 0,
    eqCounter: 0,
    figCounter: 0,
    tabCounter: 0,
    directiveCounters: new Map(),
    labels: new Map(),
    labelSuffixes: new Map(),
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

  // Appendix H1s do not compete with the opening title.
  const isOpaque = opaqueBlockLines();
  let directiveDepth = 0;
  let firstH1IsAppendix = false;
  let sawH1 = false;
  let mainH1Count = 0;
  for (const { text: rawLine } of contentLines) {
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
  ctx.titleModeH1 = mainH1Count === 1 && !firstH1IsAppendix;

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

      const label = meta.label && registerLabel(meta.label, {
        kind: 'theorem',
        prefix: baseName,
        number: num === undefined ? '' : String(num),
        title: meta.title,
        line: lineNum,
      }, ctx);

      const innerBlocks = parseBlocks(innerLines, ctx, depth + 1);
      blocks.push({
        type: 'directive',
        kind,
        title: meta.title,
        label,
        number: num,
        displayLabel,
        blocks: innerBlocks,
        line: lineNum,
      });
      continue;
    }

    // Display math block `$$...$$` or `$$*`
    if (trimmed.startsWith('$$')) {
      const starMarker = trimmed.slice(2).match(/^(?:\*|[ \t]+\*(?=\s|$))/);
      const starUnnumbered = starMarker !== null;
      const mathLines: string[] = [];
      let current = trimmed.slice(2 + (starMarker?.[0].length ?? 0));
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
      const attributeLabels = [];
      if (innerLabel) {
        attributeLabels.push(innerLabel[1]);
        mathBody = mathBody.slice(0, innerLabel.index).trimEnd();
      }
      if (trailingLabel) {
        attributeLabels.push(trailingLabel[1]);
        tail = tail.slice(trailingLabel[0].length).trimStart();
      }

      const math = registerMathRows(mathBody, attributeLabels, starUnnumbered, lineNum, ctx);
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
        const label = explicitLabel && registerLabel(explicitLabel, {
          kind: 'section', prefix: 'Heading', number: '', title: rawTitle, line: lineNum,
        }, ctx);
        blocks.push({
          type: 'paragraph',
          ...(label && { label }),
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
          label: registerLabel(explicitLabel || 'doc:title', {
            kind: 'section', prefix: 'Title', number: '', title: rawTitle, line: lineNum,
          }, ctx),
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

      const label = registerLabel(explicitLabel || 'sec:' + slugify(rawTitle), {
        kind: 'section',
        prefix: ctx.appendixMode ? 'Appendix' : 'Section',
        number: number || rawTitle,
        title: rawTitle,
        line: lineNum,
      }, ctx);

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
      const label = attrs.label && registerLabel(attrs.label, {
        kind: 'figure', prefix: 'Figure', number: String(ctx.figCounter), title: rawCaption, line: lineNum,
      }, ctx);
      blocks.push({
        type: 'figure',
        src,
        alt: rawCaption,
        rawCaption,
        caption: parseInlines(rawCaption, ctx),
        label,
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
          .match(/^(?:Table:|:\s)\s*(.+)$/);
        if (capMatch) {
          const labelMatch = capMatch[1].match(TRAILING_LABEL);
          rawCaption = capMatch[1].slice(0, labelMatch?.index).trim();
          label = labelMatch?.[1];
          i++;
        }
      }

      ctx.tabCounter++;
      ctx.hasTables = true;
      if (label) {
        label = registerLabel(label, {
          kind: 'table', prefix: 'Table', number: String(ctx.tabCounter), title: rawCaption, line: lineNum,
        }, ctx);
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
            text: removeIndent(line.text, nestedIndent),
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

function registerLabel(base: string, target: Omit<LabelTarget, 'label'>, ctx: ParseContext): string {
  let label = base;
  if (ctx.labels.has(label)) {
    let suffix = ctx.labelSuffixes.get(base) ?? 2;
    do label = base + '-' + suffix++;
    while (ctx.labels.has(label));
    ctx.labelSuffixes.set(base, suffix);
  }
  ctx.labels.set(label, { ...target, label });
  return label;
}

function registerMathRows(
  tex: string,
  attributeLabels: string[],
  starred: boolean,
  line: number,
  ctx: ParseContext,
): Omit<Extract<BlockNode, { type: 'mathBlock' }>, 'type' | 'line'> {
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
  const ranges = multiRow ? splitMathRows(body) : [{ start: 0, end: body.length }];
  const rows = ranges.map((range) => {
    const { tex: row, labels } = extractMathLabels(body.slice(range.start, range.end));
    const visible = withoutMathComments(row);
    const suppressed = isUnnumberedMath(visible);
    const tag = visible.match(/\\tag\*?\s*\{([^}]*)\}/);
    return { ...range, row, labels, suppressed, tag };
  });
  const unnumberedEnv = env ? env.endsWith('*') : starred;
  // A trailing block attribute belongs to the last row that can carry a reference.
  let attributeRow = rows.length - 1;
  if (multiRow && !unnumberedEnv) {
    while (attributeRow >= 0 && rows[attributeRow].suppressed && !rows[attributeRow].tag) attributeRow--;
    if (attributeRow < 0) attributeRow = rows.length - 1;
  }
  const labels: string[] = [];
  let number: number | undefined;
  const edited: string[] = [tex.slice(0, start)];
  let offset = 0;

  for (const [index, range] of rows.entries()) {
    const rowNumber = !unnumberedEnv && !range.suppressed && !range.tag ? ++ctx.eqCounter : undefined;
    number ??= rowNumber;
    const keepLabels = !multiRow || rowNumber !== undefined || unnumberedEnv || range.tag;
    const sourceLabels = new Set(keepLabels ? range.labels : []);
    if (index === attributeRow) attributeLabels.forEach((label) => sourceLabels.add(label));
    let primary: string | undefined;
    for (const key of sourceLabels) {
      const label = registerLabel(key, {
        kind: 'equation',
        prefix: 'Equation',
        number: range.tag?.[1] ?? (rowNumber === undefined ? '' : String(rowNumber)),
        line,
        ...(primary && { aliasOf: primary }),
      }, ctx);
      primary ??= label;
      labels.push(label);
    }
    // amsmath permits one label per row. The exporter writes aliases from that label.
    const command = env && primary
      ? '\n' + (rowNumber === undefined && !range.tag ? '\\tag*{}' : '') + '\\label{' + primary + '}\n'
      : '';
    // A label on its own line can leave an empty paragraph after extraction.
    const row = range.row.replace(/\n(?:[ \t]*\n)+/g, '\n');
    edited.push(body.slice(offset, range.start), command ? row.trimEnd() : row, command);
    offset = range.end;
  }

  edited.push(body.slice(offset), end === -1 ? '' : tex.slice(end));
  return {
    tex: edited.join(''),
    ...(labels.length && { label: labels[0], labels }),
    ...(multiRow && { rowCount: rows.length }),
    number,
    unnumbered: number === undefined,
  };
}

function withoutMathComments(tex: string): string {
  return tex.replace(/\\\\|\\%|%[^\n]*/g, (token) => token.startsWith('%') ? '' : token);
}

/** Separate label commands from math, including the full argument of an invalid label. */
function extractMathLabels(tex: string): { tex: string; labels: string[] } {
  const labels: string[] = [];
  const tokens = /\\\\|\\%|%[^\n]*|\\label\s*\{/g;
  const parts: string[] = [];
  let offset = 0;
  for (let token = tokens.exec(tex); token; token = tokens.exec(tex)) {
    if (!token[0].startsWith('\\label')) continue;
    const closing = findMatchingDelimiter(tex, tokens.lastIndex - 1, '{', '}');
    parts.push(tex.slice(offset, token.index));
    if (closing === -1) return { tex: parts.join(''), labels };
    const key = tex.slice(tokens.lastIndex, closing).trim();
    if (VALID_IDENTIFIER.test(key)) labels.push(key);
    offset = tokens.lastIndex = closing + 1;
  }
  parts.push(tex.slice(offset));
  return { tex: parts.join(''), labels };
}

function splitMathRows(body: string): Array<{ start: number; end: number }> {
  const rows: Array<{ start: number; end: number }> = [];
  let braceDepth = 0;
  let envDepth = 0;
  let start = 0;
  const tokens = /\\label\s*\{|\\%|%[^\n]*|\\begin\{[^}]+\}|\\end\{[^}]+\}|\\\\\*?(?:[ \t]*\[[^\]\n]*\])?|\\[{}]|[{}]/g;
  for (let match = tokens.exec(body); match; match = tokens.exec(body)) {
    const token = match[0];
    if (token.startsWith('\\label')) {
      const closing = findMatchingDelimiter(body, tokens.lastIndex - 1, '{', '}');
      if (closing === -1) break;
      tokens.lastIndex = closing + 1;
    } else if (token.startsWith('\\begin')) envDepth++;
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
  return indentation(line, Infinity).columns;
}

function indentation(line: string, limit: number) {
  let columns = 0;
  let index = 0;
  while (columns < limit && index < line.length) {
    if (line[index] === ' ') columns++;
    else if (line[index] === '\t') columns += 4 - columns % 4;
    else break;
    index++;
  }
  return { columns, index };
}

function removeIndent(line: string, columns: number): string {
  const indent = indentation(line, columns);
  if (indent.columns === columns && columns % 4 === 0) return line.slice(indent.index);
  // Re-align any remaining tabs when the removed prefix changes the tab stops.
  const fullIndent = indentation(line, Infinity);
  return ' '.repeat(Math.max(0, fullIndent.columns - columns)) + line.slice(fullIndent.index);
}

function matchListLine(line: string) {
  const match = line.match(/^([ \t]*)(?:[-*+]|(\d{1,9})[.)])\s+(.+)$/);
  if (!match) return null;
  return {
    indent: leadingIndent(match[1]),
    ordered: match[2] !== undefined,
    start: match[2] === undefined ? undefined : Number(match[2]),
    content: match[3].trim(),
  };
}

function isTableSeparator(line: string): boolean {
  if (!line.startsWith('|')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c.trim()));
}

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let codeSpan: ReturnType<typeof makeCodeSpanFinder> | undefined;
  let start = line.startsWith('|') ? 1 : 0;
  for (let i = start; i < line.length; i++) {
    if (line[i] === '\\') {
      i++;
    } else if (line[i] === '`') {
      codeSpan ??= makeCodeSpanFinder(line);
      const run = codeSpan(i);
      i = (run.end ?? run.openEnd) - 1;
    } else if (line[i] === '$') {
      const end = findClosingInlineMath(line, i);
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
    const labelMatch = inside.match(/(?:^|\s)#([\p{L}\p{N}\p{M}:_+./-]+)(?=\s|$)/u);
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
  const labelMatch = attrStr.match(/(?:^|\s)#([\p{L}\p{N}\p{M}:_+./-]+)(?=\s|$)/u);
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
  const seen = ctx.seenFootnotes ??= new Set(ctx.footnoteOrder);
  if (!seen.has(id)) {
    seen.add(id);
    ctx.footnoteOrder.push(id);
  }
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

  const latexCitePattern = /\\(cite[pt]?)(?:\[([^\[\]\r\n]*)\])?(?:\[([^\[\]\r\n]*)\])?\{([\p{L}\p{N}\p{M}_.:/+,\s-]+)\}/yu;
  const latexRefPattern = /\\(eqref|autoref|ref)\{\s*([\p{L}\p{N}\p{M}_.:/+-]+)\s*\}/yu;
  const footnotePattern = /\[\^([^\s\[\]]+)\]/y;
  const bracketCitation = /\[(@[^\[\]]+)\]/y;
  let codeSpan: ReturnType<typeof makeCodeSpanFinder> | undefined;
  let brackets: Map<number, number> | undefined;
  let parens: Map<number, number> | undefined;

  const flushText = () => {
    if (textBuf) {
      nodes.push({ type: 'text', value: textBuf });
      textBuf = '';
    }
  };

  while (i < text.length) {
    // Escaped character `\$`, `\*`, `\\`
    if (text[i] === '\\' && i + 1 < text.length) {
      // LaTeX citations: \cite{a,b}, \citep{a,b}, \citet{a}
      latexCitePattern.lastIndex = i;
      const latexCite = latexCitePattern.exec(text);
      if (latexCite) {
        const keys = latexCite[4].split(',').map((key) => key.trim());
        if (keys.every((key) => VALID_IDENTIFIER.test(key))) {
          flushText();
          const command = latexCite[1] as 'cite' | 'citep' | 'citet';
          const prenote = latexCite[3] === undefined ? undefined : latexCite[2]?.trim();
          const locator = (latexCite[3] ?? latexCite[2])?.trim() || undefined;
          registerCitationKeys(keys, ctx);
          nodes.push({ type: 'citation', keys, command, locator, ...(prenote !== undefined && { prenote }) });
          i = latexCitePattern.lastIndex;
          continue;
        }
      }

      // LaTeX cross-references share the same identifier grammar as definitions.
      latexRefPattern.lastIndex = i;
      const latexRef = latexRefPattern.exec(text);
      if (latexRef) {
        flushText();
        nodes.push({ type: 'ref', label: latexRef[2], isEqRef: latexRef[1] === 'eqref' });
        i = latexRefPattern.lastIndex;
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
        const { tex } = extractMathLabels(text.slice(i + 1, end - 1));
        ctx.hasMath = true;
        nodes.push({ type: 'mathInline', tex });
        i = end;
        continue;
      }
    }

    // Inline code `` `...` ``
    if (text[i] === '`') {
      codeSpan ??= makeCodeSpanFinder(text);
      const run = codeSpan(i);
      if (run.end !== undefined) {
        flushText();
        nodes.push({ type: 'code', value: text.slice(run.openEnd, run.end - (run.openEnd - i)) });
      } else {
        textBuf += text.slice(i, run.openEnd);
      }
      i = run.end ?? run.openEnd;
      continue;
    }

    if (text[i] === '[' && text[i + 1] === '^') {
      footnotePattern.lastIndex = i;
      const match = footnotePattern.exec(text);
      if (match) {
        flushText();
        registerFootnote(match[1], ctx, depth);
        nodes.push({ type: 'footnoteRef', id: match[1] });
        i = footnotePattern.lastIndex;
        continue;
      }
    }

    if (text[i] === '[' && text[i + 1] === '@') {
      bracketCitation.lastIndex = i;
      const match = bracketCitation.exec(text);
      const items = match && match[1].split(';')
        .map((part) => part.trim().match(/^@([\p{L}\p{N}\p{M}_.:/+-]+)(?:,\s*(.+))?$/u));
      if (items && items.every((item) => item !== null)) {
        flushText();
        appendCitationGroup(items, nodes, ctx);
        i = bracketCitation.lastIndex;
        continue;
      }
    }

    // Use one delimiter index per inline string, even for unmatched runs.
    if (text[i] === '[' || (text[i] === '!' && text[i + 1] === '[')) {
      const image = text[i] === '!';
      const start = image ? i + 1 : i;
      brackets ??= indexDelimiterPairs(text, '[', ']');
      const bracket = brackets.get(start);
      if (bracket !== undefined && text[bracket + 1] === '(') {
        parens ??= indexDelimiterPairs(text, '(', ')');
        const paren = parens.get(bracket + 1);
        if (paren !== undefined) {
          flushText();
          const { label, url, end } = linkDestination(text, start, bracket, paren);
          nodes.push(image
            ? { type: 'image', alt: label.replace(/\\([\[\]\\])/g, '$1'), src: url }
            : { type: 'link', text: parseInlines(label, ctx, depth + 1), url });
          i = end;
          continue;
        }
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

function appendCitationGroup(items: RegExpMatchArray[], nodes: InlineNode[], ctx: InlineContext) {
  let keys: string[] = [];
  let locator: string | undefined;
  let emitted = false;
  const separator = () => {
    if (emitted) nodes.push({ type: 'text', value: '; ' });
    emitted = true;
  };
  const flush = () => {
    if (!keys.length) return;
    separator();
    registerCitationKeys(keys, ctx);
    nodes.push({ type: 'citation', keys, command: 'citep', locator });
    keys = [];
    locator = undefined;
  };
  for (const [, key, note] of items) {
    if (REF_NAMESPACE.test(key) && !note) {
      flush();
      separator();
      nodes.push({ type: 'ref', label: key, isEqRef: key.startsWith('eq:') });
    } else {
      keys.push(key);
      if (note) locator = note.trim();
    }
  }
  flush();
}

function makeCodeSpanFinder(text: string) {
  const startsByLength = new Map<number, number[]>();
  for (const run of text.matchAll(/`+/g)) {
    const length = run[0].length;
    if (!startsByLength.has(length)) startsByLength.set(length, []);
    startsByLength.get(length)!.push(run.index);
  }
  const marker = /`+/y;
  return (start: number) => {
    marker.lastIndex = start;
    const length = marker.exec(text)![0].length;
    const openEnd = marker.lastIndex;
    const candidates = startsByLength.get(length) ?? [];
    let lo = 0;
    let hi = candidates.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (candidates[mid] < openEnd) lo = mid + 1;
      else hi = mid;
    }
    return { openEnd, end: lo < candidates.length ? candidates[lo] + length : undefined };
  };
}

function indexDelimiterPairs(text: string, open: string, close: string): Map<number, number> {
  const starts: number[] = [];
  const pairs = new Map<number, number>();
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === open) starts.push(i);
    else if (text[i] === close && starts.length) pairs.set(starts.pop()!, i);
  }
  return pairs;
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
  return linkDestination(text, start, bracket, paren);
}

function linkDestination(text: string, start: number, bracket: number, paren: number) {
  const destination = text.slice(bracket + 2, paren).trim();
  const path = destination.replace(/\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\([^()]*\))$/, '');
  return {
    label: text.slice(start + 1, bracket),
    url: path.replace(/^<([^<>]*)>$/, '$1').replace(/\\([()\\])/g, '$1'),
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
