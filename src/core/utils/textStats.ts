import { parseAcademicMarkdown, stripFencedCode, type BlockNode, type InlineNode } from '../parser/markdownAst';

export interface DocumentStats {
  words: number;
  characters: number;
  readingMinutes: number;
  estimatedPages: number;
  equationCount: number;
  citationCount: number;
}

export function computeDocumentStats(body: string, abstract: string): DocumentStats {
  const combined = `${abstract}\n\n${body}`;

  const parsed = parseAcademicMarkdown(body);
  let equationCount = 0;
  let figureCount = 0;
  let tableCount = 0;
  let citationCount = 0;
  const countedFootnotes = new Set<string>();

  function countInlines(nodes: InlineNode[]) {
    for (const node of nodes) {
      if (node.type === 'citation') citationCount++;
      if (node.type === 'image') figureCount++;
      if ('children' in node) countInlines(node.children);
      if (node.type === 'link') countInlines(node.text);
      if (node.type === 'footnoteRef' && !countedFootnotes.has(node.id)) {
        countedFootnotes.add(node.id);
      }
    }
  }

  function countBlocks(blocks: BlockNode[]) {
    for (const block of blocks) {
      if (block.type === 'mathBlock') equationCount += block.rowCount ?? 1;
      if (block.type === 'figure') {
        figureCount++;
        countInlines(block.caption);
      }
      if (block.type === 'table') {
        tableCount++;
        block.headers.forEach(countInlines);
        block.rows.forEach((row) => row.forEach(countInlines));
        if (block.caption) countInlines(block.caption);
      }
      if ('children' in block) countInlines(block.children);
      if ('blocks' in block) countBlocks(block.blocks);
      if (block.type === 'list') {
        for (const item of block.items) {
          countInlines(item.children);
          if (item.subBlocks) countBlocks(item.subBlocks);
        }
      }
    }
  }
  countBlocks(parsed.blocks);
  for (const id of countedFootnotes) {
    const footnote = parsed.footnotes.get(id);
    if (footnote) countInlines(footnote.children);
  }

  const cleaned = stripFencedCode(combined.replace(/\r\n/g, '\n'))
    .replace(/\$\$[\s\S]*?\$\$/g, ' EQUATION ')
    .replace(/\$[^$\n]+\$/g, ' math ')
    .replace(/:::\s*\w+[^\n]*/g, ' ')
    .replace(/^:::\s*$/gm, ' ')
    .replace(/\{#[^}]+\}/g, ' ')
    .replace(/[#*_`~>]/g, ' ');

  const words = cleaned.trim().split(/\s+/).filter(Boolean).length;
  const characters = combined.length;
  const readingMinutes = Math.max(1, Math.ceil(words / 220));
  const basePages = words / 540;
  const visualWeight = equationCount * 0.09 + figureCount * 0.38 + tableCount * 0.28 + 0.35;
  const estimatedPages = Math.max(0.5, Math.round((basePages + visualWeight) * 10) / 10);

  return {
    words,
    characters,
    readingMinutes,
    estimatedPages,
    equationCount,
    citationCount,
  };
}
