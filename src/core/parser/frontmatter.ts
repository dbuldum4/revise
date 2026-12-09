import { parseDocument as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { Author, PaperMetadata } from '../../types/document';
import { stripFencedCode } from './markdownAst';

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
  const normalized = rawMarkdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const opening = normalized.match(/^---[ \t]*\n/);
  const afterOpening = opening ? normalized.slice(opening[0].length) : '';
  const closing = afterOpening.match(/^---[ \t]*(?:\n|$)/m);

  if (!closing) {
    const h1 = stripFencedCode(normalized).match(/^ {0,3}#[ \t]+(.+)$/m);
    return {
      metadata: {
        ...DEFAULT_METADATA,
        title: h1 ? h1[1].replace(/\s*\{#[^}]+\}\s*$/, '').trim() : DEFAULT_METADATA.title,
      },
      body: normalized,
    };
  }

  const closingIndex = closing.index!;
  const yamlSource = afterOpening.slice(0, closingIndex);
  const body = afterOpening.slice(closingIndex + closing[0].length).replace(/^(?:[ \t]*\n)+/, '');
  const parsed = readMetadata(yamlSource);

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

function readMetadata(source: string): Record<string, unknown> {
  const document = parseYaml(source);
  let recovered: Record<string, unknown> = {};
  try {
    const value: unknown = document.toJS();
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      recovered = value as Record<string, unknown>;
    }
    if (document.errors.length === 0) return recovered;
  } catch {
    // Unresolved aliases can prevent converting the whole document.
  }
  // A malformed value can consume subsequent keys. Re-read intact top-level fields.
  const keys = Array.from(source.matchAll(/^[a-zA-Z]\w*:/gm));
  for (const [index, match] of keys.entries()) {
    const field = parseYaml(source.slice(match.index, keys[index + 1]?.index));
    if (field.errors.length) continue;
    try {
      Object.assign(recovered, field.toJS());
    } catch {
      // A field that depends on an alias outside its own YAML fragment can only be read above.
    }
  }
  return recovered;
}

function normalizeBoolean(value: unknown): boolean {
  return typeof value === 'string' ? value.trim().toLowerCase() === 'true' : Boolean(value);
}

function normalizeAuthors(input: unknown): Author[] {
  if (typeof input === 'string' && input.trim()) {
    return [{ name: input.trim(), affiliation: '' }];
  }
  if (!Array.isArray(input)) {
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
          equalContribution: normalizeBoolean(obj.equalContribution),
          corresponding: normalizeBoolean(obj.corresponding),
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
  return `---\n${yamlText}\n---\n\n${body.replace(/^(?:[ \t]*\r?\n)+/, '')}`;
}
