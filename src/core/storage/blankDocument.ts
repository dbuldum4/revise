import type { PaperDocument } from '../../types/document';

export function createBlankDocument(
  options: { id?: string; slug?: string } = {},
): PaperDocument {
  const now = Date.now();
  return {
    id: options.id ?? `doc-${now}-${Math.random().toString(36).slice(2, 6)}`,
    slug: options.slug ?? `untitled-${now % 10000}`,
    metadata: {
      title: 'Untitled',
      shortTitle: '',
      authors: [],
      date: new Date().toISOString().slice(0, 10),
      abstract: '',
      keywords: [],
      bibliographyStyle: 'authoryear',
    },
    body: '',
    bibtex: '',
    createdAt: now,
    updatedAt: now,
  };
}
