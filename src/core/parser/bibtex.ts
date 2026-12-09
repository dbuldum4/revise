import type { BibEntry } from '../../types/document';

const LATEX_ACCENTS: Record<string, string> = {
  "'": '\u0301', '"': '\u0308', '`': '\u0300', '^': '\u0302', '~': '\u0303',
  '=': '\u0304', '.': '\u0307', c: '\u0327', v: '\u030c', u: '\u0306',
  H: '\u030b', r: '\u030a', k: '\u0328', b: '\u0331', d: '\u0323',
};

function cleanLatexText(input: string): string {
  return input
    .replace(/\\(["'`^~=.])\s*\{?(\\[ij]|[a-zA-Z])\}?|\\([cvurHkbd])(?:\{(\\[ij]|[a-zA-Z])\}|\s+(\\[ij]|[a-zA-Z]))/g,
      (_match, symbol, symbolLetter, command, bracedLetter, spacedLetter) => {
        const letter = symbolLetter ?? bracedLetter ?? spacedLetter;
        return letter.replace(/^\\/, '') + LATEX_ACCENTS[symbol ?? command];
      })
    .replace(/\\(?:emph|text(?:bf|it|md|rm|sc|sf|sl|tt|up))\s*(?=\{)/g, '')
    .replace(/[{}]/g, '')
    .replace(/\\&/g, '&')
    .replace(/--/g, '–')
    .replace(/[~\s]+/g, ' ')
    .trim()
    .normalize('NFC');
}

function parseAuthorList(rawAuthor: string): string[] {
  const authors: string[] = [];
  let depth = 0;
  let start = 0;
  for (const token of rawAuthor.matchAll(/\\[{}]|[{}]|\s+and\s+/gi)) {
    if (token[0] === '{') depth++;
    else if (token[0] === '}') depth--;
    else if (depth === 0 && /^\s/.test(token[0])) {
      authors.push(rawAuthor.slice(start, token.index));
      start = token.index + token[0].length;
    }
  }
  authors.push(rawAuthor.slice(start));

  return authors.map((part, index) => {
    const cleaned = cleanLatexText(part);
    if (index === authors.length - 1 && /^others$/i.test(cleaned)) return 'et al.';
    if (!part.trimStart().startsWith('{') && cleaned.includes(',')) {
      const [last, ...rest] = cleaned.split(',').map((s) => s.trim());
      return (rest.join(' ') + ' ' + last).trim();
    }
    return cleaned;
  }).filter(Boolean);
}

export function getAuthorLastName(fullName: string): string {
  const cleaned = fullName.trim();
  if (!cleaned) return 'Anon';
  if (cleaned.includes(',')) {
    return cleaned.split(',')[0].trim();
  }
  const parts = cleaned.split(/\s+/);
  return parts[parts.length - 1] || cleaned;
}

export function parseBibtex(source: string): BibEntry[] {
  const entries: BibEntry[] = [];
  const text = source || '';
  const strings = new Map<string, string>();
  const entryStart = /%[^\n]*|@([a-z]+)\s*([({])/gi;
  const recoveryStart = /^[ \t]*@[a-z]+\s*[({]/gim;
  let recovery = false;

  for (let match = entryStart.exec(text); match; match = entryStart.exec(text)) {
    if (!match[1]) continue; // Comment outside an entry.
    const type = match[1].toLowerCase();
    const close = match[2] === '{' ? '}' : ')';
    const start = entryStart.lastIndex;
    // Once an entry is unbalanced, resynchronize on line-start entries. Limit
    // later recovery scans to one candidate at a time.
    if (recovery) recoveryStart.lastIndex = start;
    const nextEntry = recovery ? recoveryStart.exec(text)?.index : undefined;
    const limit = nextEntry ?? text.length;
    const end = findBibValueEnd(text, start, close, type !== 'comment', limit);
    if (end === -1) {
      recoveryStart.lastIndex = start;
      const next = recoveryStart.exec(text);
      if (!next) break;
      recovery = true;
      entryStart.lastIndex = next.index;
      continue;
    }
    recovery = false;
    const raw = text.slice(match.index, end + 1);
    const inner = text.slice(start, end);
    entryStart.lastIndex = end + 1;

    if (type === 'comment' || type === 'preamble') continue;
    if (type === 'string') {
      for (const [name, value] of Object.entries(parseBibFields(inner, strings))) {
        strings.set(name, value);
      }
      continue;
    }

    const entryKey = inner.match(/^(?:\s|%[^\n]*)*([^,\s%]+)(?:\s|%[^\n]*)*,/);
    if (!entryKey) continue;
    const key = entryKey[1];
    const fields = parseBibFields(inner.slice(entryKey[0].length), strings);

    const authors = parseAuthorList(fields.author || fields.editor || '');
    const year = cleanLatexText(fields.year || fields.date?.slice(0, 4) || 'n.d.');
    const title = cleanLatexText(fields.title || key);
    const venue = cleanLatexText(
      fields.booktitle ||
        fields.journal ||
        fields.publisher ||
        (fields.eprint ? `arXiv:${fields.eprint}` : '') ||
        fields.howpublished ||
        '',
    );

    entries.push({
      key,
      type,
      fields,
      raw,
      authors,
      year,
      title,
      venue,
    });
  }

  return entries;
}

function findBibValueEnd(
  text: string, start: number, delimiter: string, inEntry: boolean, limit = text.length,
): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < limit; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
    } else if (ch === '%' && inEntry && depth === 0 && !quoted) {
      const next = text.indexOf('\n', i);
      i = next === -1 ? limit : next;
    } else if (depth === 0 && !quoted && ch === delimiter) {
      return i;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
    } else if (ch === '"' && depth === 0 && inEntry) {
      quoted = !quoted;
    }
  }
  return -1;
}

function parseBibFields(source: string, strings: Map<string, string>): Record<string, string> {
  const fields: Record<string, string> = {};
  const whitespace = /(?:\s|%[^\n]*)*/y;
  const field = /(?:[\s,]|%[^\n]*)*([a-zA-Z0-9_-]+)(?:\s|%[^\n]*)*=(?:\s|%[^\n]*)*/y;
  const bareValue = /[^\s,%#]+/y;
  let i = 0;

  while (i < source.length) {
    field.lastIndex = i;
    const name = field.exec(source)?.[1].toLowerCase();
    if (!name) {
      const next = source.indexOf(',', i);
      if (next === -1) break;
      i = next + 1;
      continue;
    }

    i = field.lastIndex;
    let value = '';
    while (i < source.length) {
      const open = source[i];
      if (open === '{' || open === '"') {
        // In a braced value, even an unpaired quote is literal.
        const end = findBibValueEnd(source, i + 1, open === '{' ? '}' : '"', false);
        if (end === -1) return fields;
        value += source.slice(i + 1, end);
        i = end + 1;
      } else {
        bareValue.lastIndex = i;
        const literal = bareValue.exec(source)?.[0];
        if (literal === undefined) break;
        value += strings.get(literal.toLowerCase()) ?? literal;
        i = bareValue.lastIndex;
      }
      whitespace.lastIndex = i;
      whitespace.exec(source);
      i = whitespace.lastIndex;
      if (source[i] !== '#') break;
      whitespace.lastIndex = i + 1;
      whitespace.exec(source);
      i = whitespace.lastIndex;
    }

    fields[name] = value.trim();
  }

  return fields;
}

export function formatInlineCitation(
  keys: string[],
  bibMap: Map<string, BibEntry>,
  orderMap: Map<string, number>,
  style: 'authoryear' | 'numeric',
  command: 'cite' | 'citep' | 'citet' = 'citep',
  locator?: string,
): string {
  if (style === 'numeric') {
    const nums = keys.map((k) => {
      const idx = orderMap.get(k);
      return idx !== undefined ? String(idx) : `?${k}`;
    });
    const suffix = locator ? `, ${locator}` : '';
    return `[${nums.join(', ')}${suffix}]`;
  }

  const formatted = keys.map((k, index) => {
    const entry = bibMap.get(k);
    if (!entry) return `?${k}`;
    const shortAuthor = formatShortAuthors(entry.authors);
    if (command === 'citet') {
      const suffix = locator && index === keys.length - 1 ? `, ${locator}` : '';
      return `${shortAuthor} (${entry.year}${suffix})`;
    }
    return `${shortAuthor}, ${entry.year}`;
  });

  if (command === 'citet') {
    return formatted.join('; ');
  }

  const suffix = locator ? `, ${locator}` : '';
  return `(${formatted.join('; ')}${suffix})`;
}

export function formatShortAuthors(authors: string[]): string {
  if (authors.length === 0) return 'Anonymous';
  if (authors.length === 1) return authors[0] === 'et al.' ? 'et al.' : getAuthorLastName(authors[0]);
  if (authors.length === 2 && authors[1] !== 'et al.') {
    return `${getAuthorLastName(authors[0])} & ${getAuthorLastName(authors[1])}`;
  }
  return `${getAuthorLastName(authors[0])} et al.`;
}

export function formatReferenceEntry(entry: BibEntry): string {
  const authorText =
    entry.authors.length > 0 ? entry.authors.join(', ').replace(/, et al\.$/, ' et al.') : 'Anonymous';
  const parts = [`${authorText} (${entry.year}).`, `${entry.title}.`];
  if (entry.venue) {
    const venueDetails = [
      entry.venue,
      entry.fields.volume ? `vol. ${entry.fields.volume}` : '',
      entry.fields.pages ? `pp. ${cleanLatexText(entry.fields.pages)}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    parts.push(`${venueDetails}.`);
  }
  return parts.join(' ');
}
