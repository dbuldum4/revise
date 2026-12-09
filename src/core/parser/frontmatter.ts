import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Author, PaperMetadata } from '../../types/document';

export const DEFAULT_METADATA: PaperMetadata = {
  title: 'Untitled Document',
  shortTitle: '',
  authors: [
    {
      name: 'First Author',
      affiliation: 'Department of Computer Science',
      email: 'author@university.edu',
    },
  ],
  date: new Date().toISOString().slice(0, 10),
  abstract: '',
  keywords: [],
  bibliographyStyle: 'authoryear',
};

export function parseFrontmatterDocument(rawMarkdown: string): {
  metadata: PaperMetadata;
  body: string;
} {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);

  if (!match) {
    const h1 = normalized.match(/^#\s+(.+)$/m);
    return {
      metadata: {
        ...DEFAULT_METADATA,
        title: h1 ? h1[1].replace(/\s*\{#[^}]+\}\s*$/, '').trim() : DEFAULT_METADATA.title,
      },
      body: normalized,
    };
  }

  const yamlSource = match[1];
  const body = match[2].replace(/^\n+/, '');

  let parsed: Record<string, unknown> = {};
  try {
    const raw = parseYaml(yamlSource);
    if (raw && typeof raw === 'object') {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    // Graceful fallback if frontmatter YAML is malformed
  }

  const authors = normalizeAuthors(parsed.authors);
  const metadata: PaperMetadata = {
    title: typeof parsed.title === 'string' ? parsed.title : DEFAULT_METADATA.title,
    shortTitle: typeof parsed.shortTitle === 'string' ? parsed.shortTitle : '',
    authors,
    date: typeof parsed.date === 'string' ? parsed.date : DEFAULT_METADATA.date,
    abstract: typeof parsed.abstract === 'string' ? parsed.abstract.trim() : '',
    keywords: Array.isArray(parsed.keywords)
      ? parsed.keywords.map((k) => String(k)).filter(Boolean)
      : [],
    bibliographyStyle:
      parsed.bibliographyStyle === 'numeric' || parsed.bibliographyStyle === 'authoryear'
        ? parsed.bibliographyStyle
        : 'authoryear',
  };

  return { metadata, body };
}

function normalizeAuthors(input: unknown): Author[] {
  if (!Array.isArray(input) || input.length === 0) {
    return DEFAULT_METADATA.authors.map((a) => ({ ...a }));
  }

  return input
    .map((entry): Author | null => {
      if (typeof entry === 'string') {
        return { name: entry, affiliation: '' };
      }
      if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        return {
          name: typeof obj.name === 'string' ? obj.name : 'Author',
          affiliation: typeof obj.affiliation === 'string' ? obj.affiliation : '',
          email: typeof obj.email === 'string' ? obj.email : undefined,
          equalContribution: Boolean(obj.equalContribution),
          corresponding: Boolean(obj.corresponding),
        };
      }
      return null;
    })
    .filter((a): a is Author => a !== null);
}

export function serializeFrontmatterDocument(metadata: PaperMetadata, body: string): string {
  const frontmatterObj: Record<string, unknown> = {
    title: metadata.title,
    ...(metadata.shortTitle ? { shortTitle: metadata.shortTitle } : {}),
    authors: metadata.authors.map((a) => ({
      name: a.name,
      affiliation: a.affiliation,
      ...(a.email ? { email: a.email } : {}),
      ...(a.equalContribution ? { equalContribution: true } : {}),
      ...(a.corresponding ? { corresponding: true } : {}),
    })),
    date: metadata.date,
    bibliographyStyle: metadata.bibliographyStyle || 'authoryear',
    ...(metadata.keywords.length > 0 ? { keywords: metadata.keywords } : {}),
    ...(metadata.abstract ? { abstract: metadata.abstract } : {}),
  };

  const yamlText = stringifyYaml(frontmatterObj, { lineWidth: 100 }).trim();
  return `---\n${yamlText}\n---\n\n${body.trimStart()}`;
}
