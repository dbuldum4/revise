import { extractMathLabel, isUnnumberedMath } from '../utils/katex';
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
  | {
      type: 'citation';
      keys: string[];
      command: 'cite' | 'citep' | 'citet';
      locator?: string;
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

  // Detect single top-level `# Title` convention (outside code fences)
  let h1Count = 0;
  let firstH1IsAppendix = false;
  let inFence = false;
  for (const rawLine of rawLines) {
    const t = rawLine.trim();
    if (t.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^#\s+/.test(t)) {
      if (h1Count === 0 && /^#\s+appendix\b/i.test(t)) firstH1IsAppendix = true;
      h1Count++;
    }
  }
  const titleModeH1 = h1Count === 1 && !firstH1IsAppendix;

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
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const fnMatch = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (fnMatch) {
      const id = fnMatch[1].trim();
      const parts = [fnMatch[2]];
      while (i + 1 < rawLines.length && /^(?:\s{2,}|\t)/.test(rawLines[i + 1])) {
        i++;
        parts.push(rawLines[i].trim());
      }
      ctx.footnotesRaw.set(id, parts.join(' ').trim());
    } else {
      contentLines.push({ text: line, lineNum: i + 1 });
    }
  }

  const blocks = parseBlocks(contentLines, ctx);

  // Materialize footnotes in order of appearance, then any unreferenced footnotes
  for (const id of ctx.footnoteOrder) {
    const raw = ctx.footnotesRaw.get(id);
    if (raw !== undefined && !ctx.footnotes.has(id)) {
      const number = ctx.footnotes.size + 1;
      ctx.footnotes.set(id, {
        id,
        number,
        raw,
        children: parseInlines(raw, ctx),
      });
    }
  }
  for (const [id, raw] of ctx.footnotesRaw.entries()) {
    if (!ctx.footnotes.has(id)) {
      const number = ctx.footnotes.size + 1;
      ctx.footnoteOrder.push(id);
      ctx.footnotes.set(id, {
        id,
        number,
        raw,
        children: parseInlines(raw, ctx),
      });
    }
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
): BlockNode[] {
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
    const codeOpen = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
    if (codeOpen) {
      const language = codeOpen[1] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].text.trim().startsWith('```')) {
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
    const dirOpen = trimmed.match(/^:::\s*([a-zA-Z]+)(?:\s+(.*))?$/);
    if (dirOpen && VALID_DIRECTIVES.has(dirOpen[1].toLowerCase())) {
      const kind = dirOpen[1].toLowerCase() as DirectiveKind;
      const meta = parseDirectiveHeader(dirOpen[2] || '');
      const innerLines: Array<{ text: string; lineNum: number }> = [];
      i++;
      let depth = 1;
      while (i < lines.length) {
        const curTrim = lines[i].text.trim();
        if (/^:::\s*[a-zA-Z]+/.test(curTrim)) {
          depth++;
          innerLines.push(lines[i]);
        } else if (curTrim === ':::') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
          innerLines.push(lines[i]);
        } else {
          innerLines.push(lines[i]);
        }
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

      const innerBlocks = parseBlocks(innerLines, ctx);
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
      const openDelimLen = starUnnumbered ? 3 : 2;
      const afterOpen = trimmed.slice(openDelimLen);
      let mathBody = '';

      // Single-line `$$ ... $$`
      if (afterOpen.includes('$$') && afterOpen.trim().endsWith('$$')) {
        mathBody = afterOpen.slice(0, afterOpen.lastIndexOf('$$')).trim();
        i++;
      } else {
        const mathLines: string[] = [];
        if (afterOpen.trim()) mathLines.push(afterOpen);
        i++;
        while (i < lines.length) {
          const cur = lines[i].text;
          const endIdx = cur.indexOf('$$');
          if (endIdx !== -1) {
            const before = cur.slice(0, endIdx);
            if (before.trim()) mathLines.push(before);
            i++;
            break;
          }
          mathLines.push(cur);
          i++;
        }
        mathBody = mathLines.join('\n').trim();
      }

      // Check optional trailing `{#eq:foo}` on opening/closing or `\label{eq:foo}` inside
      let label = extractMathLabel(mathBody);
      if (!label) {
        const braceLabel = mathBody.match(/\{#([a-zA-Z0-9:_-]+)\}\s*$/);
        if (braceLabel) {
          label = braceLabel[1];
          mathBody = mathBody.replace(/\{#([a-zA-Z0-9:_-]+)\}\s*$/, '').trim();
        }
      }

      const unnumbered = starUnnumbered || isUnnumberedMath(mathBody);
      let eqNumber: number | undefined;
      if (!unnumbered) {
        ctx.eqCounter++;
        eqNumber = ctx.eqCounter;
      }

      if (label && eqNumber !== undefined) {
        ctx.labels.set(label, {
          label,
          kind: 'equation',
          prefix: 'Equation',
          number: String(eqNumber),
          line: lineNum,
        });
      }

      ctx.hasMath = true;
      blocks.push({
        type: 'mathBlock',
        tex: mathBody,
        label,
        number: eqNumber,
        unnumbered,
        line: lineNum,
      });
      continue;
    }

    // Heading `# ...`
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const rawLevel = headingMatch[1].length as 1 | 2 | 3 | 4;
      let rawTitle = headingMatch[2].trim();
      let explicitLabel: string | undefined;
      const labelMatch = rawTitle.match(/\s*\{#([a-zA-Z0-9:_-]+)\}\s*$/);
      if (labelMatch) {
        explicitLabel = labelMatch[1];
        rawTitle = rawTitle.slice(0, labelMatch.index).trim();
      }

      // Single `# Title` at the top acts as the document title (rendered with LaTeX bars)
      if (ctx.titleModeH1 && rawLevel === 1 && ctx.documentTitle === undefined) {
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

      const label = explicitLabel || `sec:${slugify(rawTitle)}`;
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
    const figMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)(?:\{([^}]*)\})?$/);
    if (figMatch) {
      const rawCaption = figMatch[1].trim();
      const src = figMatch[2].trim();
      const attrs = parseAttrs(figMatch[3] || '');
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
        blocks: parseBlocks(quoteLines, ctx),
        line: lineNum,
      });
      continue;
    }

    // Unordered or Ordered List
    const listStart = matchListLine(text);
    if (listStart) {
      const ordered = listStart.ordered;
      const items: ListItem[] = [];
      while (i < lines.length) {
        const cur = matchListLine(lines[i].text);
        if (!cur || cur.ordered !== ordered) break;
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
        items.push({
          children: parseInlines(itemLines.join(' '), ctx),
        });
      }
      blocks.push({ type: 'list', ordered, items, line: lineNum });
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

function isBlockBoundary(trimmed: string): boolean {
  return (
    /^#{1,4}\s+/.test(trimmed) ||
    trimmed.startsWith('$$') ||
    trimmed.startsWith('```') ||
    trimmed.startsWith('>') ||
    /^:::\s*[a-zA-Z]+/.test(trimmed) ||
    trimmed === ':::' ||
    /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
    /^!\[[^\]]*\]\([^)]+\)(?:\{[^}]*\})?$/.test(trimmed)
  );
}

function matchListLine(line: string): { ordered: boolean; content: string } | null {
  const ul = line.match(/^\s*[-*+]\s+(.+)$/);
  if (ul) return { ordered: false, content: ul[1].trim() };
  const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
  if (ol) return { ordered: true, content: ol[1].trim() };
  return null;
}

function isTableSeparator(line: string): boolean {
  if (!line.startsWith('|')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c.trim()));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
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
  const brace = trimmed.match(/^\{([^}]*)\}(.*)$/);
  if (brace) {
    const inside = brace[1];
    const trailing = brace[2].trim();
    const labelMatch = inside.match(/#([a-zA-Z0-9:_-]+)/);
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
  const labelMatch = attrStr.match(/#([a-zA-Z0-9:_-]+)/);
  const widthMatch = attrStr.match(FIGURE_WIDTH_ATTR_REGEX);
  return {
    label: labelMatch ? labelMatch[1] : undefined,
    width: widthMatch ? widthMatch[1] : undefined,
  };
}

function registerCitationKeys(keys: string[], ctx: ParseContext) {
  for (const k of keys) {
    if (!ctx.citationOrder.has(k)) {
      ctx.citedKeys.push(k);
      ctx.citationOrder.set(k, ctx.citedKeys.length);
    }
  }
}

export function parseInlines(text: string, ctx: ParseContext): InlineNode[] {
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
      const latexCite = rest.match(/^\\(cite[pt]?)(?:\[([^\]]*)\])?\{([^}]+)\}/);
      if (latexCite) {
        flushText();
        const command = latexCite[1] as 'cite' | 'citep' | 'citet';
        const locator = latexCite[2]?.trim() || undefined;
        const keys = latexCite[3]
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean);
        registerCitationKeys(keys, ctx);
        nodes.push({ type: 'citation', keys, command, locator });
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
      if ('*_$[]`~#\\'.includes(text[i + 1])) {
        textBuf += text[i + 1];
        i += 2;
        continue;
      }
    }

    // Inline math `$ ... $` (not `$$`)
    if (text[i] === '$' && text[i + 1] !== '$') {
      const end = findClosingInlineMath(text, i + 1);
      if (end !== -1) {
        flushText();
        const tex = text.slice(i + 1, end).trim();
        ctx.hasMath = true;
        nodes.push({ type: 'mathInline', tex });
        i = end + 1;
        continue;
      }
    }

    // Inline code `` `...` ``
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end !== -1) {
        flushText();
        nodes.push({ type: 'code', value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Footnote reference `[^id]`
    if (text[i] === '[' && text[i + 1] === '^') {
      const end = text.indexOf(']', i + 2);
      if (end !== -1) {
        const id = text.slice(i + 2, end).trim();
        if (id && !id.includes(' ')) {
          flushText();
          if (!ctx.footnoteOrder.includes(id)) {
            ctx.footnoteOrder.push(id);
          }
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
          /^@((?:eq|sec|thm|lem|prop|cor|def|asm|rem|fig|tab|alg):[a-zA-Z0-9:_-]+)$/,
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
          const m = part.match(/^@([a-zA-Z0-9_:-]+)(?:,\s*(.+))?$/);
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

    // Markdown link `[text](url)`
    if (text[i] === '[') {
      const closeBracket = findMatchingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          flushText();
          const linkText = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, closeParen).trim();
          nodes.push({
            type: 'link',
            text: parseInlines(linkText, ctx),
            url,
          });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold `**...**`
    if (text[i] === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2);
      if (end !== -1 && end > i + 2) {
        flushText();
        nodes.push({
          type: 'strong',
          children: parseInlines(text.slice(i + 2, end), ctx),
        });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough `~~...~~`
    if (text[i] === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2);
      if (end !== -1 && end > i + 2) {
        flushText();
        nodes.push({
          type: 'strikethrough',
          children: parseInlines(text.slice(i + 2, end), ctx),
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
          children: parseInlines(text.slice(i + 1, end), ctx),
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

function findClosingInlineMath(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2;
      continue;
    }
    if (text[i] === '$' && text[i + 1] !== '$') {
      if (i > start) return i;
    }
    if (text[i] === '\n') return -1;
    i++;
  }
  return -1;
}

function findMatchingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']') {
      depth--;
      if (depth === 0) return i;
    }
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
