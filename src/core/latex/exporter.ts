import JSZip from 'jszip';
import type { Author, LocalAsset, PaperDocument } from '../../types/document';
import {
  DIRECTIVE_DISPLAY_NAMES,
  NUMBERED_DIRECTIVES,
  parseAcademicMarkdown,
  parseBibtex,
  parseInlines,
  serializeFrontmatterDocument,
  type BlockNode,
  type DirectiveKind,
  type InlineNode,
  type ParsedDocument,
} from '../parser';
import { ML_PREAMBLE_MACRO_DEFS } from '../utils/katex';

export interface LatexExportOptions {
  columns: 1 | 2;
  fontSizePt: 10 | 11 | 12;
  bibliographyStyle: 'authoryear' | 'numeric';
}

export interface LatexExportResult {
  tex: string;
  bib: string;
  filename: string;
  warnings: string[];
}

export function escapeLatex(text: string): string {
  let out = text
    .replace(/(^|[\s([{-])"(\S)/g, "$1``$2")
    .replace(/"/g, "''");

  out = out
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');

  out = out.replace(/—/g, '---').replace(/–/g, '--');
  return out;
}

export function escapeLatexUrl(url: string): string {
  return url.replace(/%/g, '\\%').replace(/#/g, '\\#');
}

function detectUsedMathMacros(source: string): string[] {
  const defs: string[] = [];
  for (const macro of ML_PREAMBLE_MACRO_DEFS) {
    const escaped = macro.command.replace('\\', '\\\\');
    const regex = new RegExp(`${escaped}(?![a-zA-Z])`);
    if (regex.test(source)) {
      defs.push(macro.latexDef);
    }
  }
  return defs;
}

function formatAuthors(authors: Author[]): string {
  return authors
    .map((a) => {
      const marks: string[] = [];
      if (a.equalContribution) marks.push('*');
      if (a.corresponding) marks.push('\\dagger');
      const sup = marks.length > 0 ? `$^{${marks.join(',')}}$` : '';
      const lines = [`\\textbf{${escapeLatex(a.name)}}${sup}`];
      if (a.affiliation) lines.push(escapeLatex(a.affiliation));
      if (a.email) lines.push(`\\texttt{${escapeLatex(a.email)}}`);
      return lines.join(' \\\\\n  ');
    })
    .join('\n  \\and\n  ');
}

function buildTheoremPreamble(usedDirectives: Set<DirectiveKind>): string {
  const needed = Array.from(usedDirectives).filter(
    (d) => NUMBERED_DIRECTIVES.has(d) && d !== 'algorithm',
  );
  if (needed.length === 0) return '';

  const plainKinds = needed.filter((d) =>
    ['theorem', 'lemma', 'proposition', 'corollary'].includes(d),
  );
  const defKinds = needed.filter((d) => ['definition', 'assumption', 'example'].includes(d));
  const remarkKinds = needed.filter((d) => d === 'remark');

  const lines: string[] = [];
  if (plainKinds.length > 0) {
    lines.push('\\theoremstyle{plain}');
    for (const k of plainKinds) {
      lines.push(`\\newtheorem{${k}}{${DIRECTIVE_DISPLAY_NAMES[k]}}`);
    }
  }
  if (defKinds.length > 0) {
    lines.push('\\theoremstyle{definition}');
    for (const k of defKinds) {
      lines.push(`\\newtheorem{${k}}{${DIRECTIVE_DISPLAY_NAMES[k]}}`);
    }
  }
  if (remarkKinds.length > 0) {
    lines.push('\\theoremstyle{remark}');
    for (const k of remarkKinds) {
      lines.push(`\\newtheorem{${k}}{${DIRECTIVE_DISPLAY_NAMES[k]}}`);
    }
  }
  return lines.join('\n');
}

function renderInlinesToLatex(nodes: InlineNode[], parsed: ParsedDocument): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return escapeLatex(node.value);
        case 'strong':
          return `\\textbf{${renderInlinesToLatex(node.children, parsed)}}`;
        case 'emphasis':
          return `\\emph{${renderInlinesToLatex(node.children, parsed)}}`;
        case 'strikethrough':
          return `\\sout{${renderInlinesToLatex(node.children, parsed)}}`;
        case 'code':
          return `\\texttt{${escapeLatex(node.value)}}`;
        case 'mathInline':
          return `$${node.tex}$`;
        case 'link': {
          const text = renderInlinesToLatex(node.text, parsed);
          return `\\href{${escapeLatexUrl(node.url)}}{${text}}`;
        }
        case 'citation': {
          const cmd =
            node.command === 'citet'
              ? '\\citet'
              : node.command === 'citep'
                ? '\\citep'
                : '\\cite';
          const opt = node.locator ? `[${escapeLatex(node.locator)}]` : '';
          return `${cmd}${opt}{${node.keys.join(', ')}}`;
        }
        case 'ref': {
          const target = parsed.labels.get(node.label);
          if (node.isEqRef || node.label.startsWith('eq:')) {
            return `Eq.~\\eqref{${node.label}}`;
          }
          const prefix = target?.prefix ? `${target.prefix}~` : '';
          return `${prefix}\\ref{${node.label}}`;
        }
        case 'footnoteRef': {
          const fn = parsed.footnotes.get(node.id);
          if (!fn) return '';
          return `\\footnote{${renderInlinesToLatex(fn.children, parsed)}}`;
        }
      }
    })
    .join('')
    .replace(/ (\\cite[pt]?|\\ref|\\eqref)/g, '~$1');
}

function widthToLatex(width?: string): string {
  if (!width) return '0.85\\linewidth';
  const pct = width.match(/^([0-9.]+)%$/);
  if (pct) {
    const frac = Math.min(1, Math.max(0.1, Number(pct[1]) / 100));
    return `${frac.toFixed(2)}\\linewidth`;
  }
  return width.startsWith('\\') || width.includes('\\') ? width : `${width}\\linewidth`;
}

function renderBlocksToLatex(
  blocks: BlockNode[],
  parsed: ParsedDocument,
  state: { emittedAppendix: boolean },
): string {
  const parts: string[] = [];

  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        if (block.isTitle) break;
        let prefix = '';
        if (block.isAppendix && !state.emittedAppendix) {
          state.emittedAppendix = true;
          prefix = '\\appendix\n\n';
        }
        const cmd =
          block.level === 1
            ? 'section'
            : block.level === 2
              ? 'subsection'
              : block.level === 3
                ? 'subsubsection'
                : 'paragraph';
        const titleTex = renderInlinesToLatex(block.children, parsed);
        const labelLine = block.label ? `\n\\label{${block.label}}` : '';
        parts.push(`${prefix}\\${cmd}{${titleTex}}${labelLine}`);
        break;
      }

      case 'paragraph':
        parts.push(renderInlinesToLatex(block.children, parsed));
        break;

      case 'mathBlock': {
        const trimmed = block.tex.trim();
        const hasEnv = /^\\begin\{(align\*?|equation\*?|gather\*?|multline\*?)\}/.test(trimmed);
        if (hasEnv) {
          if (block.label && !trimmed.includes('\\label{')) {
            parts.push(
              trimmed.replace(/(\\end\{[a-zA-Z*]+\})\s*$/, `\\label{${block.label}}\n$1`),
            );
          } else {
            parts.push(trimmed);
          }
        } else if (block.unnumbered) {
          parts.push(`\\[\n  ${trimmed}\n\\]`);
        } else {
          const labelStr = block.label ? `\\label{${block.label}}\n  ` : '';
          parts.push(`\\begin{equation}\n  ${labelStr}${trimmed}\n\\end{equation}`);
        }
        break;
      }

      case 'directive': {
        const inner = renderBlocksToLatex(block.blocks, parsed, state);
        if (
          block.kind === 'epistemic' ||
          block.kind === 'callout' ||
          block.kind === 'note' ||
          block.kind === 'warning'
        ) {
          const heading = block.title || DIRECTIVE_DISPLAY_NAMES[block.kind];
          parts.push(`\\begin{quote}\n\\textbf{${escapeLatex(heading)}.} ${inner}\n\\end{quote}`);
        } else if (block.kind === 'abstract') {
          parts.push(`\\begin{abstract}\n${inner}\n\\end{abstract}`);
        } else if (block.kind === 'algorithm') {
          const title = block.title ? escapeLatex(block.title) : `Algorithm ${block.number ?? ''}`;
          const label = block.label ? `\n  \\label{${block.label}}` : '';
          parts.push(
            `\\begin{figure}[t]\n  \\centering\n  \\fbox{\\begin{minipage}{0.94\\linewidth}\n  \\textbf{${title}}\\\\[4pt]\n  ${inner}\n  \\end{minipage}}\n  \\caption{${title}}${label}\n\\end{figure}`,
          );
        } else {
          const optTitle = block.title ? `[${escapeLatex(block.title)}]` : '';
          const label = block.label ? `\\label{${block.label}}\n` : '';
          parts.push(`\\begin{${block.kind}}${optTitle}\n${label}${inner}\n\\end{${block.kind}}`);
        }
        break;
      }

      case 'figure': {
        const captionTex = renderInlinesToLatex(block.caption, parsed);
        const label = block.label ? `\n  \\label{${block.label}}` : '';
        const width = widthToLatex(block.width);
        parts.push(
          `\\begin{figure}[t]
  \\centering
  \\includegraphics[width=${width}]{${block.src}}
  \\caption{${captionTex}}${label}
\\end{figure}`,
        );
        break;
      }

      case 'table': {
        const colSpec = block.alignments
          .map((a) => (a === 'center' ? 'c' : a === 'right' ? 'r' : 'l'))
          .join('');
        const headerRow = block.headers
          .map((cell) => `\\textbf{${renderInlinesToLatex(cell, parsed)}}`)
          .join(' & ');
        const bodyRows = block.rows
          .map((row) => row.map((cell) => renderInlinesToLatex(cell, parsed)).join(' & ') + ' \\\\')
          .join('\n    ');
        const cap = block.caption
          ? `  \\caption{${renderInlinesToLatex(block.caption, parsed)}}\n`
          : '';
        const label = block.label ? `  \\label{${block.label}}\n` : '';
        parts.push(
          `\\begin{table}[t]
  \\centering
${cap}${label}  \\begin{tabular}{${colSpec}}
    \\toprule
    ${headerRow} \\\\
    \\midrule
    ${bodyRows}
    \\bottomrule
  \\end{tabular}
\\end{table}`,
        );
        break;
      }

      case 'codeBlock': {
        const lang = block.language ? `[language=${block.language}]` : '';
        parts.push(`\\begin{lstlisting}${lang}\n${block.code}\n\\end{lstlisting}`);
        break;
      }

      case 'blockquote': {
        const inner = renderBlocksToLatex(block.blocks, parsed, state);
        parts.push(`\\begin{quote}\n${inner}\n\\end{quote}`);
        break;
      }

      case 'list': {
        const env = block.ordered ? 'enumerate' : 'itemize';
        const items = block.items
          .map((it) => `  \\item ${renderInlinesToLatex(it.children, parsed)}`)
          .join('\n');
        parts.push(`\\begin{${env}}\n${items}\n\\end{${env}}`);
        break;
      }

      case 'hr':
        parts.push('\\medskip\\noindent\\rule{\\linewidth}{0.4pt}\\medskip');
        break;
    }
  }

  return parts.join('\n\n');
}

export function exportToLatex(
  doc: PaperDocument,
  options: LatexExportOptions = {
    columns: 1,
    fontSizePt: 11,
    bibliographyStyle: doc.metadata.bibliographyStyle || 'authoryear',
  },
): LatexExportResult {
  const parsed = parseAcademicMarkdown(doc.body);
  const warnings: string[] = [];
  const bibEntries = parseBibtex(doc.bibtex);
  const hasBib = bibEntries.length > 0 && parsed.citedKeys.length > 0;

  const bibKeySet = new Set(bibEntries.map((b) => b.key));
  for (const key of parsed.citedKeys) {
    if (!bibKeySet.has(key)) {
      warnings.push(`Citation key "${key}" is referenced in text but missing from references.bib.`);
    }
  }

  const allTextForMacroScan = `${doc.metadata.abstract}\n${doc.body}`;
  const usedMacroDefs = detectUsedMathMacros(allTextForMacroScan);
  const theoremPreamble = buildTheoremPreamble(parsed.usedDirectives);
  const hasStrike = doc.body.includes('~~');

  const abstractNodes = doc.metadata.abstract
    ? parseInlines(doc.metadata.abstract, {
        titleModeH1: false,
        secCounters: [0, 0, 0],
        appendixMode: false,
        appendixCounter: 0,
        eqCounter: 0,
        figCounter: 0,
        tabCounter: 0,
        directiveCounters: new Map(),
        labels: parsed.labels,
        footnotesRaw: new Map(),
        footnotes: parsed.footnotes,
        footnoteOrder: [],
        citedKeys: [],
        citationOrder: parsed.citationOrder,
        outline: [],
        usedDirectives: new Set(),
        hasMath: false,
        hasTables: false,
        hasFigures: false,
        hasCodeBlocks: false,
        hasAppendix: false,
      } as never)
    : [];
  const abstractTex = abstractNodes.length > 0 ? renderInlinesToLatex(abstractNodes, parsed) : '';

  const bodyState = { emittedAppendix: false };
  const bodyTex = renderBlocksToLatex(parsed.blocks, parsed, bodyState);

  const effectiveTitle = parsed.documentTitle || doc.metadata.title;
  const titleTex = escapeLatex(effectiveTitle);
  const docClassOpts =
    options.columns === 2
      ? `[${options.fontSizePt}pt,twocolumn]`
      : `[${options.fontSizePt}pt]`;
  const geometryOpts =
    options.columns === 2
      ? 'letterpaper,margin=0.8in,columnsep=0.25in'
      : 'letterpaper,margin=1.1in';

  const natbibPkg =
    options.bibliographyStyle === 'numeric'
      ? '\\usepackage[numbers,sort&compress]{natbib}'
      : '\\usepackage{natbib}';

  const packages = [
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage[T1]{fontenc}',
    '\\usepackage{lmodern}',
    `\\usepackage[${geometryOpts}]{geometry}`,
    '\\usepackage{microtype}',
    '\\usepackage{amsmath,amssymb,amsthm,amsfonts}',
    '\\usepackage{booktabs}',
    '\\usepackage{graphicx}',
    '\\usepackage{xcolor}',
    '\\usepackage[hidelinks]{hyperref}',
    '\\usepackage{url}',
    natbibPkg,
    ...(parsed.hasCodeBlocks
      ? [
          '\\usepackage{listings}',
          '\\lstset{basicstyle=\\ttfamily\\small,breaklines=true,frame=single,rulecolor=\\color{black!15}}',
        ]
      : []),
    ...(hasStrike ? ['\\usepackage[normalem]{ulem}'] : []),
  ].join('\n');

  const customMacroBlock =
    usedMacroDefs.length > 0
      ? `\n% Convenience math macros\n${usedMacroDefs.join('\n')}\n`
      : '';

  const theoremBlock = theoremPreamble ? `\n% Theorem environments\n${theoremPreamble}\n` : '';
  const bibBlock = hasBib ? `\n\\bibliographystyle{plainnat}\n\\bibliography{references}\n` : '';

  const tex = `% Exported from Revise
\\documentclass${docClassOpts}{article}

${packages}
${customMacroBlock}${theoremBlock}
\\title{\\rule{\\linewidth}{2pt}\\\\[0.55em]\\textbf{${titleTex}}\\\\[0.35em]\\rule{\\linewidth}{0.6pt}}
\\author{
  ${formatAuthors(doc.metadata.authors)}
}
\\date{${escapeLatex(doc.metadata.date)}}

\\begin{document}

\\maketitle
${abstractTex ? `\n\\begin{abstract}\n${abstractTex}\n\\end{abstract}\n` : ''}
${bodyTex}
${bibBlock}
\\end{document}
`;

  const slug = doc.slug || 'document';
  return {
    tex,
    bib: doc.bibtex.trim(),
    filename: `${slug}.tex`,
    warnings,
  };
}

export function exportToPortableMarkdown(doc: PaperDocument): string {
  return serializeFrontmatterDocument(doc.metadata, doc.body);
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function buildLatexZipBundle(
  doc: PaperDocument,
  options: LatexExportOptions,
  assets: LocalAsset[],
): Promise<{ bytes: Uint8Array; filename: string; result: LatexExportResult }> {
  const result = exportToLatex(doc, options);
  const zip = new JSZip();

  zip.file('main.tex', result.tex);
  if (result.bib) {
    zip.file('references.bib', result.bib + '\n');
  }

  for (const asset of assets) {
    if (asset.documentId === doc.id) {
      try {
        zip.file(asset.filename, dataUrlToUint8Array(asset.dataUrl));
      } catch {
        // Skip malformed asset
      }
    }
  }

  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const slug = doc.slug || 'document';
  return {
    bytes,
    filename: `${slug}-latex.zip`,
    result,
  };
}
