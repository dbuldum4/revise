import { parseInlines, type InlineNode, type ParsedDocument } from './markdownAst';
import type { Author, BibEntry } from '../../types/document';

export interface PaperContentModel {
  parsed: ParsedDocument;
  abstractInlineNodes: InlineNode[];
}

export function getVisibleAuthors(authors: Author[]): Author[] {
  return authors.filter(
    (author) => author.name.trim() || author.affiliation.trim() || author.email?.trim(),
  );
}

export function mergeAbstractIntoParsed(
  body: ParsedDocument,
  abstractText: string | undefined,
): PaperContentModel {
  if (!abstractText) {
    return { parsed: body, abstractInlineNodes: [] };
  }
  const footnotes = new Map(body.footnotes);
  const footnoteOrder = [...body.footnoteOrder];
  const abstract = {
    titleModeH1: false,
    secCounters: [0, 0, 0] as [number, number, number],
    appendixMode: false,
    appendixCounter: 0,
    eqCounter: 0,
    figCounter: 0,
    tabCounter: 0,
    directiveCounters: new Map(),
    labels: body.labels,
    footnotesRaw: new Map<string, string>(),
    footnotes,
    footnoteOrder,
    citedKeys: [] as string[],
    citationOrder: new Map<string, number>(),
    outline: [],
    usedDirectives: new Set(),
    hasMath: false,
    hasTables: false,
    hasFigures: false,
    hasCodeBlocks: false,
    hasAppendix: false,
  } satisfies Parameters<typeof parseInlines>[1];
  const abstractInlineNodes = parseInlines(abstractText, abstract);
  const citedKeys = [...new Set([...abstract.citedKeys, ...body.citedKeys])];
  const citationsChanged =
    citedKeys.length !== body.citedKeys.length ||
    citedKeys.some((key, index) => body.citedKeys[index] !== key);
  const footnotesChanged = footnoteOrder.length !== body.footnoteOrder.length;
  if (!citationsChanged && !footnotesChanged) {
    return { parsed: body, abstractInlineNodes };
  }
  return {
    abstractInlineNodes,
    parsed: {
      ...body,
      footnotes,
      footnoteOrder,
      citedKeys,
      citationOrder: new Map(citedKeys.map((key, index) => [key, index + 1])),
    },
  };
}

export function getCitedBibEntries(
  citedKeys: string[],
  bibMap: ReadonlyMap<string, BibEntry>,
): Array<{ entry: BibEntry; number: number }> {
  const entries: Array<{ entry: BibEntry; number: number }> = [];
  citedKeys.forEach((key, idx) => {
    const entry = bibMap.get(key);
    if (entry) entries.push({ entry, number: idx + 1 });
  });
  return entries;
}
