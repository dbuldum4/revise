import katex from 'katex';

export const ML_LATEX_MACROS: Record<string, string> = {
  '\\R': '\\mathbb{R}',
  '\\N': '\\mathbb{N}',
  '\\Z': '\\mathbb{Z}',
  '\\C': '\\mathbb{C}',
  '\\E': '\\mathbb{E}',
  '\\Prob': '\\mathbb{P}',
  '\\Var': '\\operatorname{Var}',
  '\\Cov': '\\operatorname{Cov}',
  '\\KL': 'D_{\\mathrm{KL}}',
  '\\argmax': '\\operatorname*{arg\\,max}',
  '\\argmin': '\\operatorname*{arg\\,min}',
  '\\Tr': '\\operatorname{Tr}',
  '\\diag': '\\operatorname{diag}',
  '\\softmax': '\\operatorname{softmax}',
  '\\relu': '\\operatorname{ReLU}',
  '\\ind': '\\mathbb{I}',
  '\\norm': '\\left\\lVert #1 \\right\\rVert',
  '\\abs': '\\left\\lvert #1 \\right\\rvert',
  '\\inner': '\\left\\langle #1, #2 \\right\\rangle',
};

export interface LatexMacroDefinition {
  command: string;
  latexDef: string;
}

export const ML_PREAMBLE_MACRO_DEFS: LatexMacroDefinition[] = [
  { command: '\\R', latexDef: '\\newcommand{\\R}{\\mathbb{R}}' },
  { command: '\\N', latexDef: '\\newcommand{\\N}{\\mathbb{N}}' },
  { command: '\\Z', latexDef: '\\newcommand{\\Z}{\\mathbb{Z}}' },
  { command: '\\C', latexDef: '\\newcommand{\\C}{\\mathbb{C}}' },
  { command: '\\E', latexDef: '\\newcommand{\\E}{\\mathbb{E}}' },
  { command: '\\Prob', latexDef: '\\newcommand{\\Prob}{\\mathbb{P}}' },
  { command: '\\Var', latexDef: '\\DeclareMathOperator{\\Var}{Var}' },
  { command: '\\Cov', latexDef: '\\DeclareMathOperator{\\Cov}{Cov}' },
  { command: '\\KL', latexDef: '\\newcommand{\\KL}{D_{\\mathrm{KL}}}' },
  { command: '\\argmax', latexDef: '\\DeclareMathOperator*{\\argmax}{arg\\,max}' },
  { command: '\\argmin', latexDef: '\\DeclareMathOperator*{\\argmin}{arg\\,min}' },
  { command: '\\Tr', latexDef: '\\DeclareMathOperator{\\Tr}{Tr}' },
  { command: '\\diag', latexDef: '\\DeclareMathOperator{\\diag}{diag}' },
  { command: '\\softmax', latexDef: '\\DeclareMathOperator{\\softmax}{softmax}' },
  { command: '\\relu', latexDef: '\\DeclareMathOperator{\\relu}{ReLU}' },
  { command: '\\ind', latexDef: '\\newcommand{\\ind}{\\mathbb{I}}' },
  { command: '\\norm', latexDef: '\\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}' },
  { command: '\\abs', latexDef: '\\newcommand{\\abs}[1]{\\left\\lvert #1 \\right\\rvert}' },
  { command: '\\inner', latexDef: '\\newcommand{\\inner}[2]{\\left\\langle #1, #2 \\right\\rangle}' },
];

const renderCache = new Map<string, { html: string; error?: string }>();
const MAX_CACHE = 1000;

export function stripMathLabels(tex: string): string {
  return tex
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\tag\*\{\}/g, '')
    .replace(/\\nonumber\b/g, '')
    .replace(/\\notag\b/g, '')
    .trim();
}

export function extractMathLabel(tex: string): string | undefined {
  const m = tex.match(/\\label\{([^}]+)\}/);
  return m ? m[1].trim() : undefined;
}

export function getDisplayMathEnvironment(tex: string): string | undefined {
  return tex.match(/^\\begin\{((?:align|equation|gather|multline)\*?)\}/)?.[1];
}

export function isUnnumberedMath(tex: string): boolean {
  return (
    /\\nonumber\b/.test(tex) ||
    /\\notag\b/.test(tex) ||
    /\\begin\{(align\*|equation\*|gather\*|multline\*)\}/.test(tex)
  );
}

export function renderKatex(
  tex: string,
  displayMode: boolean,
): { html: string; error?: string } {
  const cleaned = stripMathLabels(tex);
  const key = `${displayMode ? 'D' : 'I'}:${cleaned}`;
  const cached = renderCache.get(key);
  if (cached) return cached;

  // KaTeX handles align* / aligned nicely; map top-level \begin{align} to \begin{aligned} for reliable display rendering
  let katexInput = cleaned;
  if (displayMode) {
    katexInput = katexInput
      .replace(/\\begin\{equation\*?\}/g, '')
      .replace(/\\end\{equation\*?\}/g, '')
      .replace(/\\begin\{align\*?\}/g, '\\begin{aligned}')
      .replace(/\\end\{align\*?\}/g, '\\end{aligned}')
      .replace(/\\begin\{(?:gather|multline)\*?\}/g, '\\begin{gathered}')
      .replace(/\\end\{(?:gather|multline)\*?\}/g, '\\end{gathered}')
      .trim();
  }

  let result: { html: string; error?: string };
  try {
    const html = katex.renderToString(katexInput || '\\;', {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      macros: { ...ML_LATEX_MACROS },
    });
    result = { html };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Math syntax error';
    result = {
      html: `<span class="katex-error-fallback">${escapeHtml(cleaned)}</span>`,
      error: msg,
    };
  }

  if (renderCache.size >= MAX_CACHE) {
    const firstKey = renderCache.keys().next().value;
    if (firstKey !== undefined) renderCache.delete(firstKey);
  }
  renderCache.set(key, result);
  return result;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
