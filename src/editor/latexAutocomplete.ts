import {
  autocompletion,
  pickedCompletion,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import type { BibEntry } from '../types/document';
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { DIRECTIVE_DISPLAY_NAMES } from '../core/parser';
import { parsedDocumentField } from './livePreviewPlugin';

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
  snippetCompletion('\\norm{${1}}${0}', { label: '\\norm', detail: '‖·‖', type: 'function' }),
  snippetCompletion('\\abs{${1}}${0}', { label: '\\abs', detail: '|·|', type: 'function' }),
  snippetCompletion('\\inner{${1}}{${2}}${0}', { label: '\\inner', detail: '⟨·,·⟩', type: 'function' }),
  { label: '\\Tr', detail: 'Tr (Trace)', type: 'function' },
  // Core LaTeX math constructs
  snippetCompletion('\\frac{${1}}{${2}}${0}', { label: '\\frac', detail: 'a/b', type: 'function' }),
  snippetCompletion('\\sum_{${1:i=1}}^{${2:n}}${0}', { label: '\\sum', detail: '∑', type: 'function' }),
  snippetCompletion('\\prod_{${1:i=1}}^{${2:n}}${0}', { label: '\\prod', detail: '∏', type: 'function' }),
  snippetCompletion('\\int_{${1:a}}^{${2:b}}${0}', { label: '\\int', detail: '∫', type: 'function' }),
  snippetCompletion('\\lim_{${1:n \\to \\infty}}${0}', { label: '\\lim', detail: 'lim', type: 'function' }),
  snippetCompletion('\\sqrt{${1}}${0}', { label: '\\sqrt', detail: '√', type: 'function' }),
  snippetCompletion('\\mathbb{${1}}${0}', { label: '\\mathbb', detail: 'Blackboard bold', type: 'function' }),
  snippetCompletion('\\mathcal{${1}}${0}', { label: '\\mathcal', detail: 'Calligraphic', type: 'function' }),
  snippetCompletion('\\mathbf{${1}}${0}', { label: '\\mathbf', detail: 'Bold math', type: 'function' }),
  snippetCompletion('\\text{${1}}${0}', { label: '\\text', detail: 'Roman text', type: 'function' }),
  snippetCompletion('\\operatorname{${1}}${0}', { label: '\\operatorname', detail: 'Math operator', type: 'function' }),
  snippetCompletion('\\left(${1}\\right)${0}', { label: '\\left(', detail: 'Sized parens', type: 'keyword' }),
  snippetCompletion('\\left[${1}\\right]${0}', { label: '\\left[', detail: 'Sized brackets', type: 'keyword' }),
  snippetCompletion('\\begin{align}\n  ${1}\n\\end{align}${0}', { label: '\\begin{align}', detail: 'Aligned equations', type: 'class' }),
  snippetCompletion('\\begin{cases}\n  ${1} & \\text{if } ${2} \\\\\n  ${3} & \\text{otherwise}\n\\end{cases}${0}', { label: '\\begin{cases}', detail: 'Piecewise', type: 'class' }),
  snippetCompletion('\\begin{bmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{bmatrix}${0}', { label: '\\begin{bmatrix}', detail: 'Matrix', type: 'class' }),
  snippetCompletion('\\label{eq:${1}}${0}', { label: '\\label', detail: 'Equation label', type: 'keyword' }),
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
  snippetCompletion('::: theorem {#thm:main "Theorem Title"}\n${}\n:::', {
    label: '::: theorem',
    detail: 'Numbered Theorem',
    type: 'class',
  }),
  snippetCompletion('::: lemma {#lem:aux "Lemma Title"}\n${}\n:::', {
    label: '::: lemma',
    detail: 'Numbered Lemma',
    type: 'class',
  }),
  snippetCompletion('::: proposition {#prop:main "Proposition"}\n${}\n:::', {
    label: '::: proposition',
    detail: 'Numbered Proposition',
    type: 'class',
  }),
  snippetCompletion('::: definition {#def:main "Definition"}\n${}\n:::', {
    label: '::: definition',
    detail: 'Numbered Definition',
    type: 'class',
  }),
  snippetCompletion('::: proof\n${}\n:::', {
    label: '::: proof',
    detail: 'Proof with QED □',
    type: 'class',
  }),
  snippetCompletion('::: epistemic\n${}\n:::', {
    label: '::: epistemic',
    detail: 'Epistemic Status box',
    type: 'class',
  }),
  snippetCompletion('::: note "Remark"\n${}\n:::', {
    label: '::: note',
    detail: 'Callout / Note box',
    type: 'class',
  }),
  snippetCompletion('::: algorithm {#alg:main "Algorithm Name"}\n${}\n:::', {
    label: '::: algorithm',
    detail: 'Algorithm block',
    type: 'class',
  }),
];

function inCodeNode(state: EditorState, pos: number, side: -1 | 1): boolean {
  let node = syntaxTree(state).resolveInner(pos, side);
  for (;;) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' ||
        (node.name === 'InlineCode' && pos < node.to)) return true;
    const parent = node.parent;
    if (!parent) return false;
    node = parent;
  }
}

function insideCode(context: CompletionContext): boolean {
  if (inCodeNode(context.state, context.pos, -1)) return true;
  // Markdown has no InlineCode node while its closing backticks are still being typed.
  const line = context.state.doc.lineAt(context.pos);
  const beforeCursor = line.text.slice(0, context.pos - line.from);
  let open = 0;
  for (let i = 0; i < beforeCursor.length; i++) {
    if (!open && beforeCursor[i] === '\\') {
      i++;
    } else if (beforeCursor[i] === '`') {
      const start = i;
      while (beforeCursor[i + 1] === '`') i++;
      const length = i - start + 1;
      if (open === length) open = 0;
      else if (!open) open = length;
    }
  }
  return open > 0;
}

function insideDirective(context: CompletionContext, lineNumber: number): boolean {
  let depth = 0;
  for (let number = 1; number < lineNumber; number++) {
    const line = context.state.doc.line(number);
    const fence = line.text.trim().match(/^:::(?:\s*([a-zA-Z]+)(?:\s+.*)?)?$/);
    if (!fence) continue;
    if (inCodeNode(context.state, line.from + line.text.indexOf(':::'), 1)) continue;
    if (fence[1] && Object.hasOwn(DIRECTIVE_DISPLAY_NAMES, fence[1].toLowerCase())) depth++;
    else if (!fence[1] && depth > 0) depth--;
  }
  return depth > 0;
}

const keySuffix = /^[a-zA-Z0-9./+:_-]*/;

export function createAcademicAutocomplete(getBibEntries: () => BibEntry[]) {
  function completionSource(context: CompletionContext): CompletionResult | null {
    if (insideCode(context)) return null;

    const { state, pos } = context;
    const line = state.doc.lineAt(pos);
    const before = line.text.slice(0, pos - line.from);
    const after = line.text.slice(pos - line.from);
    const directive = before.match(/^([ \t]*):::[ \t]*([a-zA-Z]*)$/);
    if (directive && !after.trim()) {
      if (!directive[2] && insideDirective(context, line.number)) return null;
      return { from: line.from + directive[1].length, options: DIRECTIVE_COMPLETIONS };
    }

    const bracket = before.match(/(?<!\\)\[@(?:[a-zA-Z0-9./+:_-]+(?:,[^;[\]]*)?;\s*@)*([a-zA-Z0-9./+:_-]*)$/);
    const latexCite = before.match(/(?<!\\)\\cite[pt]?(?:\[[^\]]*\]){0,2}\{(?:[a-zA-Z0-9./+:_-]+\s*,\s*)*([a-zA-Z0-9./+:_-]*)$/);
    const latexRef = before.match(/(?<!\\)\\(?:eq|auto)?ref\{([a-zA-Z0-9./+:_-]*)$/);
    const keyMatch = bracket ?? latexCite ?? latexRef;
    if (keyMatch) {
      const apply: Exclude<Completion['apply'], string | undefined> = (view, completion, from, to) => {
        const currentLine = view.state.doc.lineAt(to);
        const remainder = currentLine.text.slice(to - currentLine.from);
        const suffix = remainder.match(keySuffix)![0];
        const alreadyClosed = /^(?:[,;][^[\]]*)?\]/.test(remainder.slice(suffix.length));
        const insert = completion.label + (bracket && !alreadyClosed ? ']' : '');
        view.dispatch({
          changes: { from, to: to + suffix.length, insert },
          selection: { anchor: from + completion.label.length },
          scrollIntoView: true,
          userEvent: 'input.complete',
          annotations: pickedCompletion.of(completion),
        });
      };
      const labels = state.field(parsedDocumentField)?.labels.values() ?? [];
      const refs: Completion[] = latexCite ? [] : Array.from(labels, (target) => ({
        label: target.label,
        apply,
        detail: target.number ? `${target.prefix} ${target.number}` : target.prefix,
        info: target.title || `Line ${target.line}`,
        type: 'property',
      }));
      const citations: Completion[] = latexRef ? [] : getBibEntries().map((entry) => ({
        label: entry.key,
        apply,
        detail: `${entry.authors[0] || 'Author'} (${entry.year})`,
        info: entry.title,
        type: 'variable',
      }));
      return { from: pos - keyMatch[1].length, options: [...refs, ...citations] };
    }

    const macro = before.match(/(?<!\\)\\(?:begin\{[a-zA-Z]*|[a-zA-Z]+)$/);
    const pathPrefix = /(?:^|\s)(?:[A-Za-z]:[\\/]|\\\\|\.{1,2}[\\/]|~[\\/]|\/)[^\s$]*$/;
    if (macro && !pathPrefix.test(before.slice(0, macro.index))) {
      return { from: pos - macro[0].length, options: LATEX_COMPLETIONS };
    }

    return null;
  }

  return [
    parsedDocumentField,
    autocompletion({
      override: [completionSource],
      icons: false,
      maxRenderedOptions: 12,
    }),
  ];
}
