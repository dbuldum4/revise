import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import type { BibEntry } from '../types/document';
import { parseAcademicMarkdown } from '../core/parser';

const LATEX_COMPLETIONS: Completion[] = [
  // Greek letters
  { label: '\\alpha', detail: 'α', type: 'keyword' },
  { label: '\\beta', detail: 'β', type: 'keyword' },
  { label: '\\gamma', detail: 'γ', type: 'keyword' },
  { label: '\\delta', detail: 'δ', type: 'keyword' },
  { label: '\\epsilon', detail: 'ϵ', type: 'keyword' },
  { label: '\\varepsilon', detail: 'ε', type: 'keyword' },
  { label: '\\theta', detail: 'θ', type: 'keyword' },
  { label: '\\lambda', detail: 'λ', type: 'keyword' },
  { label: '\\mu', detail: 'μ', type: 'keyword' },
  { label: '\\pi', detail: 'π', type: 'keyword' },
  { label: '\\sigma', detail: 'σ', type: 'keyword' },
  { label: '\\tau', detail: 'τ', type: 'keyword' },
  { label: '\\phi', detail: 'φ', type: 'keyword' },
  { label: '\\omega', detail: 'ω', type: 'keyword' },
  { label: '\\Sigma', detail: 'Σ', type: 'keyword' },
  { label: '\\Omega', detail: 'Ω', type: 'keyword' },
  { label: '\\Delta', detail: 'Δ', type: 'keyword' },
  { label: '\\Gamma', detail: 'Γ', type: 'keyword' },
  { label: '\\Theta', detail: 'Θ', type: 'keyword' },
  // ML & Math convenience macros
  { label: '\\R', detail: 'ℝ (Reals)', type: 'constant' },
  { label: '\\N', detail: 'ℕ (Naturals)', type: 'constant' },
  { label: '\\E', detail: '𝔼 (Expectation)', type: 'constant' },
  { label: '\\Prob', detail: 'ℙ (Probability)', type: 'constant' },
  { label: '\\Var', detail: 'Var (Variance)', type: 'function' },
  { label: '\\KL', detail: 'D_KL (KL divergence)', type: 'function' },
  { label: '\\argmax', detail: 'arg max', type: 'function' },
  { label: '\\argmin', detail: 'arg min', type: 'function' },
  { label: '\\softmax', detail: 'softmax', type: 'function' },
  { label: '\\norm', apply: '\\norm{}', detail: '‖·‖', type: 'function' },
  { label: '\\abs', apply: '\\abs{}', detail: '|·|', type: 'function' },
  { label: '\\inner', apply: '\\inner{}{}', detail: '⟨·,·⟩', type: 'function' },
  { label: '\\Tr', detail: 'Tr (Trace)', type: 'function' },
  // Core LaTeX math constructs
  { label: '\\frac', apply: '\\frac{}{}', detail: 'a/b', type: 'function' },
  { label: '\\sum', apply: '\\sum_{i=1}^{n}', detail: '∑', type: 'function' },
  { label: '\\prod', apply: '\\prod_{i=1}^{n}', detail: '∏', type: 'function' },
  { label: '\\int', apply: '\\int_{a}^{b}', detail: '∫', type: 'function' },
  { label: '\\lim', apply: '\\lim_{n \\to \\infty}', detail: 'lim', type: 'function' },
  { label: '\\sqrt', apply: '\\sqrt{}', detail: '√', type: 'function' },
  { label: '\\mathbb', apply: '\\mathbb{}', detail: 'Blackboard bold', type: 'function' },
  { label: '\\mathcal', apply: '\\mathcal{}', detail: 'Calligraphic', type: 'function' },
  { label: '\\mathbf', apply: '\\mathbf{}', detail: 'Bold math', type: 'function' },
  { label: '\\text', apply: '\\text{}', detail: 'Roman text', type: 'function' },
  { label: '\\operatorname', apply: '\\operatorname{}', detail: 'Math operator', type: 'function' },
  { label: '\\left(', apply: '\\left(  \\right)', detail: 'Sized parens', type: 'keyword' },
  { label: '\\left[', apply: '\\left[  \\right]', detail: 'Sized brackets', type: 'keyword' },
  { label: '\\begin{align}', apply: '\\begin{align}\n  \n\\end{align}', detail: 'Aligned equations', type: 'class' },
  { label: '\\begin{cases}', apply: '\\begin{cases}\n   & \\text{if } \\\\\n   & \\text{otherwise}\n\\end{cases}', detail: 'Piecewise', type: 'class' },
  { label: '\\begin{bmatrix}', apply: '\\begin{bmatrix}\n  a & b \\\\\n  c & d\n\\end{bmatrix}', detail: 'Matrix', type: 'class' },
  { label: '\\label', apply: '\\label{eq:}', detail: 'Equation label', type: 'keyword' },
  { label: '\\approx', detail: '≈', type: 'operator' },
  { label: '\\le', detail: '≤', type: 'operator' },
  { label: '\\ge', detail: '≥', type: 'operator' },
  { label: '\\neq', detail: '≠', type: 'operator' },
  { label: '\\in', detail: '∈', type: 'operator' },
  { label: '\\subset', detail: '⊂', type: 'operator' },
  { label: '\\to', detail: '→', type: 'operator' },
  { label: '\\mapsto', detail: '↦', type: 'operator' },
  { label: '\\implies', detail: '⟹', type: 'operator' },
  { label: '\\forall', detail: '∀', type: 'operator' },
  { label: '\\exists', detail: '∃', type: 'operator' },
  { label: '\\nabla', detail: '∇', type: 'operator' },
  { label: '\\partial', detail: '∂', type: 'operator' },
  { label: '\\infty', detail: '∞', type: 'constant' },
  { label: '\\cdot', detail: '·', type: 'operator' },
  { label: '\\times', detail: '×', type: 'operator' },
  { label: '\\top', detail: '⊤ (Transpose)', type: 'operator' },
];

const DIRECTIVE_COMPLETIONS: Completion[] = [
  {
    label: '::: theorem',
    apply: '::: theorem {#thm:main "Theorem Title"}\n\n:::',
    detail: 'Numbered Theorem',
    type: 'class',
  },
  {
    label: '::: lemma',
    apply: '::: lemma {#lem:aux "Lemma Title"}\n\n:::',
    detail: 'Numbered Lemma',
    type: 'class',
  },
  {
    label: '::: proposition',
    apply: '::: proposition {#prop:main "Proposition"}\n\n:::',
    detail: 'Numbered Proposition',
    type: 'class',
  },
  {
    label: '::: definition',
    apply: '::: definition {#def:main "Definition"}\n\n:::',
    detail: 'Numbered Definition',
    type: 'class',
  },
  {
    label: '::: proof',
    apply: '::: proof\n\n:::',
    detail: 'Proof with QED □',
    type: 'class',
  },
  {
    label: '::: epistemic',
    apply: '::: epistemic\n\n:::',
    detail: 'Epistemic Status box',
    type: 'class',
  },
  {
    label: '::: note',
    apply: '::: note "Remark"\n\n:::',
    detail: 'Callout / Note box',
    type: 'class',
  },
  {
    label: '::: algorithm',
    apply: '::: algorithm {#alg:main "Algorithm Name"}\n\n:::',
    detail: 'Algorithm block',
    type: 'class',
  },
];

export function createAcademicAutocomplete(getBibEntries: () => BibEntry[]) {
  function completionSource(context: CompletionContext): CompletionResult | null {
    // 1. Academic directive completion `:::`
    const dirMatch = context.matchBefore(/^:::\s*[a-zA-Z]*/);
    if (dirMatch) {
      return {
        from: dirMatch.from,
        options: DIRECTIVE_COMPLETIONS,
      };
    }

    // 2. Bracket citation or cross-ref completion `[@...`
    const bracketCite = context.matchBefore(/\[@[a-zA-Z0-9_:-]*/);
    if (bracketCite) {
      const parsed = parseAcademicMarkdown(context.state.doc.toString());
      const bibOptions: Completion[] = getBibEntries().map((b) => ({
        label: `[@${b.key}]`,
        detail: `${b.authors[0] || 'Author'} (${b.year})`,
        info: b.title,
        type: 'variable',
      }));
      const refOptions: Completion[] = Array.from(parsed.labels.values()).map((t) => ({
        label: `[@${t.label}]`,
        detail: `${t.prefix} ${t.number}`,
        info: t.title || `Line ${t.line}`,
        type: 'property',
      }));
      return {
        from: bracketCite.from,
        options: [...refOptions, ...bibOptions],
      };
    }

    // 3. LaTeX \cite{...} completion
    const latexCite = context.matchBefore(/\\cite[pt]?\{[a-zA-Z0-9_,-]*/);
    if (latexCite) {
      const bracePos = latexCite.text.lastIndexOf('{');
      const commaPos = latexCite.text.lastIndexOf(',');
      const tokenStart = latexCite.from + Math.max(bracePos, commaPos) + 1;
      return {
        from: tokenStart,
        options: getBibEntries().map((b) => ({
          label: b.key,
          detail: `${b.year}`,
          info: `${b.authors.join(', ')} — ${b.title}`,
          type: 'variable',
        })),
      };
    }

    // 4. LaTeX \ref{...} or \eqref{...} completion
    const latexRef = context.matchBefore(/\\(?:eq|auto)?ref\{[a-zA-Z0-9:_-]*/);
    if (latexRef) {
      const bracePos = latexRef.text.lastIndexOf('{');
      const parsed = parseAcademicMarkdown(context.state.doc.toString());
      return {
        from: latexRef.from + bracePos + 1,
        options: Array.from(parsed.labels.values()).map((t) => ({
          label: t.label,
          detail: `${t.prefix} ${t.number}`,
          info: t.title || `Line ${t.line}`,
          type: 'property',
        })),
      };
    }

    // 5. LaTeX command completion `\...`
    const macroMatch = context.matchBefore(/\\[a-zA-Z]+/);
    if (macroMatch) {
      return {
        from: macroMatch.from,
        options: LATEX_COMPLETIONS,
      };
    }

    return null;
  }

  return autocompletion({
    override: [completionSource],
    icons: false,
    maxRenderedOptions: 12,
  });
}
