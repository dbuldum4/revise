import type { BibEntry } from '../../types/document';

const LATEX_ACCENTS: Array<[RegExp, string]> = [
  [/\\["']\{?([a-zA-Z])\}?/g, '$1'],
  [/\\`\{?([a-zA-Z])\}?/g, '$1'],
  [/\\\^\{?([a-zA-Z])\}?/g, '$1'],
  [/\\~\{?([a-zA-Z])\}?/g, '$1'],
  [/\\c\{([cCsS])\}/g, '$1'],
  [/\\&/g, '&'],
  [/--/g, '–'],
  [/~/g, ' '],
];

function cleanLatexText(input: string): string {
  let out = input.trim();
  for (const [pattern, replacement] of LATEX_ACCENTS) {
    out = out.replace(pattern, replacement);
  }
  // Remove protecting braces like {DNA} or {T}ransformer
  out = out.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  return out;
}

function parseAuthorList(rawAuthor: string): string[] {
  if (!rawAuthor.trim()) return [];
  return rawAuthor
    .split(/\s+and\s+/i)
    .map((part) => {
      const cleaned = cleanLatexText(part);
      if (cleaned.includes(',')) {
        const [last, ...rest] = cleaned.split(',').map((s) => s.trim());
        return `${rest.join(' ')} ${last}`.trim();
      }
      return cleaned;
    })
    .filter(Boolean);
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
  let i = 0;

  while (i < text.length) {
    const atIdx = text.indexOf('@', i);
    if (atIdx === -1) break;

    // Parse entry type
    let j = atIdx + 1;
    while (j < text.length && /[a-zA-Z]/.test(text[j])) j++;
    const type = text.slice(atIdx + 1, j).toLowerCase();

    while (j < text.length && /\s/.test(text[j])) j++;
    const openChar = text[j];
    if (openChar !== '{' && openChar !== '(') {
      i = j + 1;
      continue;
    }
    const closeChar = openChar === '{' ? '}' : ')';

    // Find matching closing brace/paren
    let depth = 0;
    let end = j;
    let inQuotes = false;
    while (end < text.length) {
      const ch = text[end];
      if (ch === '"' && text[end - 1] !== '\\') {
        inQuotes = !inQuotes;
      } else if (!inQuotes) {
        if (ch === openChar) depth++;
        else if (ch === closeChar) {
          depth--;
          if (depth === 0) break;
        }
      }
      end++;
    }

    if (depth !== 0) break;
    const raw = text.slice(atIdx, end + 1);
    const inner = text.slice(j + 1, end);
    i = end + 1;

    if (type === 'comment' || type === 'preamble' || type === 'string') {
      continue;
    }

    const commaIdx = inner.indexOf(',');
    if (commaIdx === -1) continue;

    const key = inner.slice(0, commaIdx).trim();
    const fieldsStr = inner.slice(commaIdx + 1);
    const fields = parseBibFields(fieldsStr);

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

function parseBibFields(str: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let i = 0;

  while (i < str.length) {
    // Skip whitespace & commas
    while (i < str.length && /[\s,]/.test(str[i])) i++;
    if (i >= str.length) break;

    // Read field name
    const nameStart = i;
    while (i < str.length && /[a-zA-Z0-9_-]/.test(str[i])) i++;
    const name = str.slice(nameStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }

    while (i < str.length && /\s/.test(str[i])) i++;
    if (str[i] !== '=') {
      // Skip to next comma
      while (i < str.length && str[i] !== ',') i++;
      continue;
    }
    i++; // skip '='

    while (i < str.length && /\s/.test(str[i])) i++;
    if (i >= str.length) break;

    let value = '';
    if (str[i] === '{') {
      let depth = 0;
      const valStart = i + 1;
      while (i < str.length) {
        if (str[i] === '{' && str[i - 1] !== '\\') depth++;
        else if (str[i] === '}' && str[i - 1] !== '\\') {
          depth--;
          if (depth === 0) {
            value = str.slice(valStart, i);
            i++;
            break;
          }
        }
        i++;
      }
    } else if (str[i] === '"') {
      i++;
      const valStart = i;
      while (i < str.length) {
        if (str[i] === '"' && str[i - 1] !== '\\') {
          value = str.slice(valStart, i);
          i++;
          break;
        }
        i++;
      }
    } else {
      const valStart = i;
      while (i < str.length && str[i] !== ',' && str[i] !== '\n') i++;
      value = str.slice(valStart, i).trim();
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

  const formatted = keys.map((k) => {
    const entry = bibMap.get(k);
    if (!entry) return `?${k}`;
    const shortAuthor = formatShortAuthors(entry.authors);
    if (command === 'citet') {
      return `${shortAuthor} (${entry.year}${locator ? `, ${locator}` : ''})`;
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
  if (authors.length === 1) return getAuthorLastName(authors[0]);
  if (authors.length === 2) {
    return `${getAuthorLastName(authors[0])} & ${getAuthorLastName(authors[1])}`;
  }
  return `${getAuthorLastName(authors[0])} et al.`;
}

export function formatReferenceEntry(entry: BibEntry): string {
  const authorText =
    entry.authors.length > 0 ? entry.authors.join(', ') : 'Anonymous';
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
