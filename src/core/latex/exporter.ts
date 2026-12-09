import JSZip from 'jszip';
import type { Author, LocalAsset, PaperDocument } from '../../types/document';
import {
  DIRECTIVE_DISPLAY_NAMES,
  NUMBERED_DIRECTIVES,
  formatLabelTarget,
  parseAcademicMarkdown,
  parseBibtex,
  parseInlines,
  serializeFrontmatterDocument,
  type BlockNode,
  type DirectiveKind,
  type InlineNode,
  type ParsedDocument,
} from '../parser';
import { getDisplayMathEnvironment, ML_PREAMBLE_MACRO_DEFS } from '../utils/katex';
import { resolveFigureWidthLatex } from '../utils/figureWidth';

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
  return escapeLatexCharacters(text
    .replace(/(^|[\s([{-])"(\S)/g, "$1``$2")
    .replace(/"/g, "''")
    .replace(/—/g, '---')
    .replace(/–/g, '--'));
}

function escapeLatexCharacters(text: string): string {
  return text.replace(/[\\&%$#_{}~^]/g, (character) => {
    switch (character) {
      case '\\': return '\\textbackslash{}';
      case '~': return '\\textasciitilde{}';
      case '^': return '\\textasciicircum{}';
      default: return '\\' + character;
    }
  });
}

function escapeLatexCode(text: string): string {
  return escapeLatexCharacters(text).replace(/"/g, '\\textquotedbl{}')
    .replace(/`/g, '\\textasciigrave{}');
}

export function escapeLatexUrl(url: string): string {
  return url.replace(/[{}\\]/g, (character) => encodeURIComponent(character))
    .replace(/[%#]/g, '\\$&')
    .replace(/\$/g, () => '\\string$');
}

function escapeOptionalArgument(text: string): string {
  return escapeLatex(text).replace(/[\[\]]/g, '{$&}');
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
    .filter((a) => a.name.trim() || a.affiliation.trim() || a.email?.trim())
    .map((a) => {
      const marks: string[] = [];
      if (a.equalContribution) marks.push('*');
      if (a.corresponding) marks.push('\\dagger');
      const sup = marks.length > 0 ? `$^{${marks.join(',')}}$` : '';
      const lines: string[] = [];
      if (a.name.trim() || sup) lines.push(`\\textbf{${escapeLatex(a.name)}}${sup}`);
      if (a.affiliation.trim()) lines.push(escapeLatex(a.affiliation));
      if (a.email?.trim()) lines.push(`\\texttt{${escapeLatex(a.email)}}`);
      return lines.join(' \\\\\n  ');
    })
    .join('\n  \\and\n  ');
}

function buildTheoremPreamble(usedDirectives: Set<DirectiveKind>): string {
  const needed = Array.from(usedDirectives).filter(
    (d) => NUMBERED_DIRECTIVES.has(d),
  );
  if (needed.length === 0) return '';

  const plainKinds = needed.filter((d) =>
    ['theorem', 'lemma', 'proposition', 'corollary'].includes(d),
  );
  const defKinds = needed.filter((d) => ['definition', 'assumption', 'example', 'algorithm'].includes(d));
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

interface RenderState {
  parsed: ParsedDocument;
  warnings: Set<string>;
  footnotesInProgress: Set<string>;
  emittedAppendix: boolean;
  columns: 1 | 2;
  protectedListing: string;
  needsProtectedListing: boolean;
  needsSpecialGraphicPath: boolean;
  needsListStart: boolean;
}

// Use only languages shipped with listings. Other fences still render as plain listings.
const LISTINGS_LANGUAGES = new Map(Object.entries({
  c: 'C', cpp: 'C++', 'c++': 'C++', 'c#': '{[Sharp]C}', csharp: '{[Sharp]C}', cs: '{[Sharp]C}',
  python: 'Python', py: 'Python', bash: 'bash', sh: 'sh', shell: 'sh',
  java: 'Java', ruby: 'Ruby', rb: 'Ruby', lua: '{[5.3]Lua}', perl: 'Perl', matlab: 'Matlab',
  html: 'HTML', xml: 'XML', sql: 'SQL', tex: 'TeX', latex: '{[LaTeX]TeX}',
}));

function renderGraphic(src: string, state: RenderState, width?: string): string {
  if (/\.svg(?:[?#].*)?$/i.test(src)) {
    state.warnings.add(`Figure "${src}" uses SVG, which pdfLaTeX cannot include directly. Convert it to PDF or PNG.`);
    return `\\fbox{\\texttt{${escapeLatex(src)}}}`;
  }
  if (/[\\{}%#$~^"]/.test(src)) {
    state.needsSpecialGraphicPath = true;
    const path = src.replace(/[\\{}%#$~^"]/g, '\\RevisePathChar{\\$&}');
    return `\\ReviseIncludeGraphics{${width ?? ''}}{${path}}`;
  }
  const options = width ? `[width=${width}]` : '';
  return `\\includegraphics${options}{${src}}`;
}

function renderInlinesToLatex(nodes: InlineNode[], state: RenderState): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return escapeLatex(node.value);
        case 'strong':
          return `\\textbf{${renderInlinesToLatex(node.children, state)}}`;
        case 'emphasis':
          return `\\emph{${renderInlinesToLatex(node.children, state)}}`;
        case 'strikethrough':
          return `\\sout{${renderInlinesToLatex(node.children, state)}}`;
        case 'code':
          return `\\texttt{${escapeLatexCode(node.value)}}`;
        case 'mathInline':
          return node.tex.trim() ? `$${node.tex}$` : '';
        case 'link': {
          const text = renderInlinesToLatex(node.text, state);
          // Strip URL controls for scheme detection, matching how readers normalize URLs.
          const scheme = node.url.replace(/[\u0000-\u0020]/g, '');
          if (/^(?:javascript|data|vbscript):/i.test(scheme)) {
            state.warnings.add('An unsupported link scheme was omitted from the LaTeX export.');
            return text;
          }
          return `\\href{${escapeLatexUrl(node.url)}}{${text}}`;
        }
        case 'image':
          return renderGraphic(node.src, state);
        case 'citation': {
          const cmd =
            node.command === 'citet'
              ? '\\citet'
              : node.command === 'citep'
                ? '\\citep'
                : '\\cite';
          const opt = node.prenote !== undefined
            ? `[${escapeOptionalArgument(node.prenote)}][${escapeOptionalArgument(node.locator ?? '')}]`
            : node.locator ? `[${escapeOptionalArgument(node.locator)}]` : '';
          return `${cmd}${opt}{${node.keys.join(',')}}`;
        }
        case 'ref': {
          const target = state.parsed.labels.get(node.label);
          if (!target) state.warnings.add(`Reference "${node.label}" has no matching label.`);
          if (target?.number === '') {
            return target.kind === 'equation'
              ? `\\hyperref[${node.label}]{${escapeLatex(formatLabelTarget(target))}}`
              : `\\hyperlink{${node.label}}{${escapeLatex(formatLabelTarget(target))}}`;
          }
          if (node.isEqRef || target?.kind === 'equation' || node.label.startsWith('eq:')) {
            return `Eq.~\\eqref{${node.label}}`;
          }
          const prefix = target?.prefix ? `${target.prefix}~` : '';
          return `${prefix}\\ref{${node.label}}`;
        }
        case 'footnoteRef': {
          const fn = state.parsed.footnotes.get(node.id);
          if (!fn) {
            state.warnings.add(`Footnote "${node.id}" is referenced but has no definition.`);
            return escapeLatex(`[^${node.id}]`);
          }
          if (state.footnotesInProgress.has(node.id)) {
            state.warnings.add(`Footnote "${node.id}" has a circular reference.`);
            return escapeLatex(`[^${node.id}]`);
          }
          if (state.footnotesInProgress.size >= 32) {
            state.warnings.add(`Footnote "${node.id}" exceeds the supported nesting depth.`);
            return escapeLatex(`[^${node.id}]`);
          }
          state.footnotesInProgress.add(node.id);
          const text = renderInlinesToLatex(fn.children, state);
          state.footnotesInProgress.delete(node.id);
          return `\\footnote{${text}}`;
        }
      }
    })
    .join('')
    .replace(/ (\\cite[pt]?|\\ref|\\eqref)/g, '~$1');
}

function widthToLatex(width: string | undefined, columns: 1 | 2): string {
  return resolveFigureWidthLatex(width, columns);
}

function renderBlocksToLatex(blocks: BlockNode[], state: RenderState): string {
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
        const titleTex = renderInlinesToLatex(block.children, state);
        const labelLine = block.label ? `\n\\label{${block.label}}` : '';
        parts.push(`${prefix}\\${cmd}{${titleTex}}${labelLine}`);
        break;
      }

      case 'paragraph': {
        const text = renderInlinesToLatex(block.children, state);
        parts.push(block.label ? `\\hypertarget{${block.label}}{${text}}` : text);
        break;
      }

      case 'mathBlock': {
        const tex = block.tex.trim() || '\\;';
        if (getDisplayMathEnvironment(tex)) {
          parts.push(tex);
        } else {
          if (block.unnumbered && !block.label) {
            parts.push('\\[\n  ' + tex + '\n\\]');
          } else {
            const env = block.unnumbered ? 'equation*' : 'equation';
            const tag = block.unnumbered && !/\\tag\*?\s*\{/.test(tex) ? '\\tag*{}' : '';
            const label = block.label ? tag + '\\label{' + block.label + '}\n  ' : '';
            parts.push(`\\begin{${env}}\n  ${label}${tex}\n\\end{${env}}`);
          }
        }
        break;
      }

      case 'directive': {
        const content = renderBlocksToLatex(block.blocks, state);
        const inner = block.label && block.number === undefined
          ? `\\hypertarget{${block.label}}{}${content}`
          : content;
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
        } else {
          const optTitle = block.title ? `[${escapeOptionalArgument(block.title)}]` : '';
          const label = block.label && block.number !== undefined ? `\\label{${block.label}}\n` : '';
          parts.push(`\\begin{${block.kind}}${optTitle}\n${label}${inner}\n\\end{${block.kind}}`);
        }
        break;
      }

      case 'figure': {
        const captionTex = renderInlinesToLatex(block.caption, state);
        const label = block.label ? `\n  \\label{${block.label}}` : '';
        const width = widthToLatex(block.width, state.columns);
        parts.push(
          `\\begin{figure}[t]
  \\centering
  ${renderGraphic(block.src, state, width)}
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
          .map((cell) => `\\textbf{${renderInlinesToLatex(cell, state)}}`)
          .join(' & ');
        const bodyRows = block.rows
          .map((row) => row.map((cell) => renderInlinesToLatex(cell, state)).join(' & ') + ' \\\\')
          .join('\n    ');
        const cap = block.caption
          ? `  \\caption{${renderInlinesToLatex(block.caption, state)}}\n`
          : '  \\refstepcounter{table}\n';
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
        const language = LISTINGS_LANGUAGES.get(block.language.toLowerCase());
        const options = language ? `[language=${language}]` : '';
        // listings terminates on its own environment name, even when it occurs in literal code.
        const protect = /\\end\s*\{\s*lstlisting\s*\}/.test(block.code);
        const env = protect ? state.protectedListing : 'lstlisting';
        state.needsProtectedListing ||= protect;
        parts.push(`\\begin{${env}}${options}\n${block.code}\n\\end{${env}}`);
        break;
      }

      case 'blockquote': {
        const inner = renderBlocksToLatex(block.blocks, state);
        parts.push(`\\begin{quote}\n${inner}\n\\end{quote}`);
        break;
      }

      case 'list': {
        const env = block.ordered ? 'enumerate' : 'itemize';
        const options = block.ordered && block.start !== undefined && block.start !== 1
          ? `[start=${block.start}]` : '';
        state.needsListStart ||= Boolean(options);
        const items = block.items.map((item) => {
          const text = renderInlinesToLatex(item.children, state);
          const nested = item.subBlocks?.length ? '\n' + renderBlocksToLatex(item.subBlocks, state) : '';
          return `  \\item ${text}${nested}`;
        }).join('\n');
        parts.push(`\\begin{${env}}${options}\n${items}\n\\end{${env}}`);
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
  const abstractContext = {
    citedKeys: [] as string[],
    citationOrder: new Map<string, number>(),
    footnotesRaw: new Map<string, string>(),
    footnotes: parsed.footnotes,
    footnoteOrder: [] as string[],
    hasMath: false,
  };
  const abstractNodes = parseInlines(doc.metadata.abstract, abstractContext);
  const citedKeys = new Set([...abstractContext.citedKeys, ...parsed.citedKeys]);
  const bibKeySet = new Set(parseBibtex(doc.bibtex).map((entry) => entry.key));
  const hasBib = bibKeySet.size > 0 && citedKeys.size > 0;
  const warnings = new Set<string>();
  for (const key of citedKeys) {
    if (!bibKeySet.has(key)) {
      warnings.add(`Citation key "${key}" is referenced in text but missing from references.bib.`);
    }
  }

  const allTextForMacroScan = `${doc.metadata.abstract}\n${doc.body}`;
  const usedMacroDefs = detectUsedMathMacros(allTextForMacroScan);
  const theoremPreamble = buildTheoremPreamble(parsed.usedDirectives);
  const listingNames = new Set(Array.from(doc.body.matchAll(/reviseListing\d*/g), ([name]) => name));
  let protectedListing = 'reviseListing';
  for (let i = 2; listingNames.has(protectedListing); i++) protectedListing = 'reviseListing' + i;
  const state: RenderState = {
    parsed,
    warnings,
    footnotesInProgress: new Set(),
    columns: options.columns,
    emittedAppendix: false,
    protectedListing,
    needsProtectedListing: false,
    needsSpecialGraphicPath: false,
    needsListStart: false,
  };
  const titleBlock = parsed.blocks.find((block) => block.type === 'heading' && block.isTitle);
  const titleTex = titleBlock?.type === 'heading'
    ? renderInlinesToLatex(titleBlock.children, state)
    : escapeLatex(doc.metadata.title);
  const formattedAuthors = formatAuthors(doc.metadata.authors);
  const authorsTex = formattedAuthors ? `\n  ${formattedAuthors}\n` : '';
  const abstractTex = renderInlinesToLatex(abstractNodes, state);
  const bodyTex = renderBlocksToLatex(parsed.blocks, state);
  const titleAnchor = titleBlock?.type === 'heading'
    ? `\\hypertarget{${titleBlock.label}}{}`
    : '';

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
          ...(state.needsProtectedListing
            ? [`\\lstnewenvironment{${protectedListing}}[1][]{\\lstset{#1}}{}`]
            : []),
        ]
      : []),
    ...(state.needsListStart ? ['\\usepackage{enumitem}'] : []),
    ...(allTextForMacroScan.includes('~~') ? ['\\usepackage[normalem]{ulem}'] : []),
    // pdfTeX's image primitive accepts filename characters that graphicx filters out.
    ...(state.needsSpecialGraphicPath ? [
      '\\makeatletter',
      '\\newcommand{\\RevisePathChar}[1]{\\expandafter\\@gobble\\string#1}',
      '\\newcommand{\\ReviseIncludeGraphics}[2]{%',
      '  \\ifdefined\\pdfximage',
      '    \\if\\relax\\detokenize{#1}\\relax\\pdfximage{#2}\\else\\pdfximage width #1 {#2}\\fi',
      '    \\pdfrefximage\\pdflastximage',
      '  \\else',
      '    \\if\\relax\\detokenize{#1}\\relax\\includegraphics{#2}\\else\\includegraphics[width=#1]{#2}\\fi',
      '  \\fi}',
      '\\makeatother',
    ] : []),
  ].join('\n');

  const customMacroBlock =
    usedMacroDefs.length > 0
      ? `\n% Convenience math macros\n${usedMacroDefs.join('\n')}\n`
      : '';

  const byPrimary = new Map<string, string[]>();
  for (const target of parsed.labels.values()) {
    if (!target.aliasOf) continue;
    if (!byPrimary.has(target.aliasOf)) byPrimary.set(target.aliasOf, []);
    byPrimary.get(target.aliasOf)!.push(target.label);
  }
  const equationAliases = byPrimary.size ? [
    '\\makeatletter',
    '\\newcommand{\\ReviseLabelAliases}[2]{\\expandafter\\def\\csname reviseAliases:#1\\endcsname{#2}}',
    '\\newcommand{\\ReviseLabelWithAliases}[1]{\\ReviseAlias{#1}\\csname reviseAliases:#1\\endcsname}',
    // amsmath calls its saved label command once the equation's counter and anchor are set.
    '\\AddToHook{begindocument/end}{\\let\\ReviseAlias\\ltx@label\\let\\ltx@label\\ReviseLabelWithAliases}',
    '\\makeatother',
    ...Array.from(byPrimary, ([primary, aliases]) =>
      `\\ReviseLabelAliases{${primary}}{${aliases.map((label) => `\\ReviseAlias{${label}}`).join('')}}`,
    ),
    '',
  ].join('\n') : '';
  const theoremBlock = theoremPreamble ? `\n% Theorem environments\n${theoremPreamble}\n` : '';
  const bibStyle = options.bibliographyStyle === 'numeric' ? 'unsrtnat' : 'plainnat';
  const bibBlock = hasBib ? `\n\\bibliographystyle{${bibStyle}}\n\\bibliography{references}\n` : '';

  const tex = `% Exported from Revise
\\documentclass${docClassOpts}{article}

${packages}
${customMacroBlock}${theoremBlock}${equationAliases}
\\title{\\rule{\\linewidth}{2pt}\\\\[0.55em]\\textbf{${titleTex}}\\\\[0.35em]\\rule{\\linewidth}{0.6pt}}
\\author{${authorsTex}}
\\date{${escapeLatex(doc.metadata.date)}}

\\begin{document}

\\maketitle${titleAnchor}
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
    warnings: [...warnings],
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
