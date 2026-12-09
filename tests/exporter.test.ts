import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  buildLatexZipBundle,
  escapeLatex,
  exportToLatex,
  exportToPortableMarkdown,
} from '../src/core/latex';
import type { PaperDocument } from '../src/types/document';

const samplePaper: PaperDocument = {
  id: 'doc-export-fixture',
  slug: 'adaptive-block-sparse-attention',
  metadata: {
    title: 'Adaptive Block-Sparse Attention for Long-Context Reasoning',
    shortTitle: 'Adaptive Block-Sparse Attention',
    authors: [
      {
        name: 'Author One',
        affiliation: 'Department A',
        email: 'one@example.test',
        equalContribution: true,
        corresponding: true,
      },
    ],
    date: '2025-05-15',
    abstract: 'Sample abstract with $O(\\epsilon)$ bound.',
    keywords: ['Sparse Attention'],
    bibliographyStyle: 'authoryear',
  },
  body: `# Adaptive Block-Sparse Attention for Long-Context Reasoning

Let $Q \\in \\R^{N \\times d}$ and cite [@dao2022flashattention].

$$
y = x \\label{eq:absa}
$$

$$
\\mathcal{L} = \\KL(p \\| q) \\label{eq:route-loss}
$$

::: definition {#def:decay "Polynomial Decay"}
Decay definition.
:::

::: theorem {#thm:spectral "Spectral Approximation of ABSA"}
See [@def:decay] and [@eq:absa].
:::

| Model | Score |
| :--- | ---: |
| Ours | 1.0 |
Table: Benchmark summary. {#tab:benchmarks}
`,
  bibtex: `@article{dao2022flashattention,
  title   = {FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness},
  author  = {Dao, Tri and Fu, Daniel Y. and Ermon, Stefano and Rudra, Atri and R\\'e, Christopher},
  journal = {CoRR},
  year    = {2022}
}`,
  createdAt: 1_000,
  updatedAt: 2_000,
};

describe('Standard LaTeX & Markdown exporter', () => {
  const paper = samplePaper;

  it('escapes special LaTeX characters cleanly outside math', () => {
    expect(escapeLatex('100% of A & B_1 #tag "quoted"')).toBe(
      "100\\% of A \\& B\\_1 \\#tag ``quoted''",
    );
    expect(escapeLatex(String.raw`a\b{c}`)).toBe(String.raw`a\textbackslash{}b\{c\}`);
  });

  it('exports clean self-contained Latin Modern LaTeX with math macros, theorems, booktabs, and natbib', () => {
    const res = exportToLatex(paper, {
      columns: 1,
      fontSizePt: 11,
      bibliographyStyle: 'authoryear',
    });

    expect(res.tex).toContain('\\documentclass[11pt]{article}');
    expect(res.tex).toContain('\\usepackage{lmodern}');
    expect(res.tex).toContain('\\newcommand{\\R}{\\mathbb{R}}');
    expect(res.tex).toContain('\\newcommand{\\KL}{D_{\\mathrm{KL}}}');
    expect(res.tex).toContain('\\newtheorem{theorem}{Theorem}');
    expect(res.tex).toContain('\\newtheorem{definition}{Definition}');
    expect(res.tex).toContain('\\begin{theorem}[Spectral Approximation of ABSA]');
    expect(res.tex).toContain('\\toprule');
    expect(res.tex).toContain('\\bottomrule');
    expect(res.tex).toContain('\\bibliography{references}');
    expect(res.tex).toContain('\\bibliographystyle{plainnat}');
    expect(res.tex.match(/\\label\{eq:absa\}/g)).toHaveLength(1);
    expect(res.tex.match(/\\label\{eq:route-loss\}/g)).toHaveLength(1);
    // Title H1 is emitted in \title{...}, not duplicated as \section{...}
    expect(res.tex).not.toContain('\\section{Adaptive Block-Sparse Attention');
  });

  it('supports two-column layout and numeric citations', () => {
    const res = exportToLatex(paper, {
      columns: 2,
      fontSizePt: 10,
      bibliographyStyle: 'numeric',
    });

    expect(res.tex).toContain('\\documentclass[10pt,twocolumn]{article}');
    expect(res.tex).toContain('\\usepackage[numbers,sort&compress]{natbib}');
    expect(res.tex).toContain('\\bibliographystyle{unsrtnat}');
  });

  it('includes abstract-only citations in the bibliography and warns once per missing key', () => {
    const doc = {
      ...paper,
      body: '# **Formatted** *Title*\n\nA paragraph.',
      metadata: {
        ...paper.metadata,
        abstract: String.raw`\citep[see][p. 5]{dao2022flashattention} and [@missing].`,
      },
    };
    const { tex, warnings } = exportToLatex(doc);
    expect(tex).toContain(String.raw`\citep[see][p. 5]{dao2022flashattention}`);
    expect(tex).toContain(String.raw`\bibliography{references}`);
    expect(tex).toContain(String.raw`\textbf{\textbf{Formatted} \emph{Title}}`);
    expect(warnings).toEqual([expect.stringContaining('"missing"')]);

    const withoutBib = exportToLatex({ ...doc, bibtex: '', body: 'Again [@missing].' });
    expect(withoutBib.warnings).toHaveLength(2);
  });

  it('exports a separate algorithm counter, nested lists, safe paths and nested headings', () => {
    const body = [
      '# Title', '![Result](results/plot_1%#{A}.png){#fig:plot}', '',
      '::: algorithm {#alg:fit "Use [a] bracket"}', '## Local', '3. Fit', '   - Nested', ':::', '',
      '> ## Quote heading', '',
      'See [@alg:fit] and [@fig:plot], [site](https://ex.test/a(b){x}?n=%20#section) and ![inline](inline.png).',
      '', '![Vector image](plot.SVG)',
    ].join('\n');
    const { tex, warnings } = exportToLatex({ ...paper, body });
    expect(tex).toContain(String.raw`\newtheorem{algorithm}{Algorithm}`);
    expect(tex).toContain(String.raw`\begin{algorithm}[Use {[}a{]} bracket]`);
    expect(tex).toContain(String.raw`\textbf{Local}`);
    expect(tex).toContain(String.raw`\textbf{Quote heading}`);
    expect(tex).not.toContain(String.raw`\section{Local}`);
    expect(tex).toContain(String.raw`\begin{enumerate}[start=3]`);
    expect(tex).toContain(String.raw`\begin{itemize}`);
    expect(tex).toContain(String.raw`Algorithm~\ref{alg:fit}`);
    expect(tex).toContain(String.raw`\includegraphics{inline.png}`);
    expect(tex).toContain(String.raw`results/plot_1\RevisePathChar{\%}\RevisePathChar{\#}\RevisePathChar{\{}A\RevisePathChar{\}}.png`);
    expect(tex).toContain(String.raw`\href{https://ex.test/a(b)\%7Bx\%7D?n=\%20\#section}{site}`);
    expect(warnings).toContainEqual(expect.stringMatching(/plot\.SVG.*pdfLaTeX/));
  });

  it('does not interpolate code fence language names into listings and keeps literal end markers inside', () => {
    const body = [
      '```cpp', 'int x;', '```', '```c#', 'class A {}', '```',
      '```.js', String.raw`\end{lstlisting}`, 'still literal', '```',
      '```typescript', 'let x = 1;', '```', '```rust', 'fn main() {}', '```',
      '```py', 'print(1)', '```', '```sh', 'pwd', '```', '```lua', 'print(1)', '```',
    ].join('\n');
    const { tex } = exportToLatex({ ...paper, body });
    expect(tex).toContain(String.raw`\begin{lstlisting}[language=C++]`);
    expect(tex).toContain(String.raw`\begin{lstlisting}[language={[Sharp]C}]`);
    expect(tex).toContain(String.raw`\begin{lstlisting}[language=Python]`);
    expect(tex).toContain(String.raw`\begin{lstlisting}[language=sh]`);
    expect(tex).toContain(String.raw`\begin{lstlisting}[language={[5.3]Lua}]`);
    expect(tex).not.toMatch(/language=(?:\.js|typescript|rust)/i);
    expect(tex).toMatch(/\\begin\{(reviseListing\w*)\}\n\\end\{lstlisting\}\nstill literal\n\\end\{\1\}/);
  });

  it('exports eligible row labels and keeps explicit unnumbered equation references', () => {
    const body = String.raw`$$
\begin{align}
  a=1\label{eq:a}\\
  b=2\nonumber\label{eq:b}\\
  c=3\label{eq:c}
\end{align}
$$
$$* d=4 $$ {#eq:d}

See [@eq:d].
`;
    const { tex } = exportToLatex({ ...paper, body });
    expect(tex).toContain(String.raw`\label{eq:a}`);
    expect(tex).toContain(String.raw`\label{eq:c}`);
    expect(tex).not.toContain(String.raw`\label{eq:b}`);
    expect(tex).toContain(String.raw`\tag*{}\label{eq:d}`);
    expect(tex).toContain(String.raw`\hyperref[eq:d]{Equation}`);
  });

  it('writes all equation aliases and keeps malformed identifiers out of LaTeX commands', () => {
    const body = String.raw`$$ x\label{eq:primary}\label{eq:alias}\label{bad{group}}\label{bad%label} $$ {#eq:attribute}
$$ y\label{eq:primary} $$
$$
\begin{align}
a=1
\label{eq:row}
\\
b=2\nonumber
\end{align}
$$ {#eq:row-alias}

See [@eq:primary; @eq:alias; @eq:attribute; @eq:primary-2].

Invalid \cite{two words}, \ref{bad%label} and inline $\label{bad%label}$. Missing [@eq:missing].
`;
    const { tex, warnings } = exportToLatex({ ...paper, body });
    expect(tex).toContain(String.raw`\ReviseLabelAliases{eq:primary}{\ReviseAlias{eq:alias}\ReviseAlias{eq:attribute}}`);
    expect(tex.match(/\\label\{eq:primary\}/g)).toHaveLength(1);
    expect(tex).toContain(String.raw`\label{eq:primary-2}`);
    expect(tex).toContain(String.raw`\ReviseLabelAliases{eq:row}{\ReviseAlias{eq:row-alias}}`);
    const align = tex.match(/\\begin\{align\}([\s\S]*?)\\end\{align\}/)?.[1];
    expect(align).not.toMatch(/\n[ \t]*\n/);
    expect(tex).toContain(String.raw`\eqref{eq:alias}`);
    expect(tex).not.toMatch(/\\(?:label|ref|cite)\{(?:bad|two words)/);
    expect(tex).not.toContain('$$');
    expect(warnings).toEqual([expect.stringContaining('eq:missing')]);
  });

  it('exports links to unnumbered targets and keeps inline code and URL punctuation literal', () => {
    const body = [
      '::: note {#note:anchor "A note"}', '## Local {#sec:anchor}', ':::', '',
      'See [@note:anchor; @sec:anchor], `"a–b"`, [safe](https://example.test/?q=$5), and [plain](data:text/plain,hello).',
    ].join('\n');
    const { tex, warnings } = exportToLatex({ ...paper, body });
    expect(tex).toContain(String.raw`\hypertarget{note:anchor}{}`);
    expect(tex).toContain(String.raw`\hypertarget{sec:anchor}{\textbf{Local}}`);
    expect(tex).toContain(String.raw`\hyperlink{note:anchor}{A note}; \hyperlink{sec:anchor}{Local}`);
    expect(tex).toContain(String.raw`\texttt{\textquotedbl{}a–b\textquotedbl{}}`);
    expect(tex).toContain(String.raw`\href{https://example.test/?q=\string$5}{safe}`);
    expect(tex).not.toContain('data:text');
    expect(warnings).toEqual([expect.stringContaining('unsupported link scheme')]);
  });

  it('exports an empty or blank author list without an empty paragraph in the author command', () => {
    const { tex } = exportToLatex({ ...paper, metadata: { ...paper.metadata, authors: [] } });
    expect(tex).toContain(String.raw`\author{}`);

    const withBlank = exportToLatex({
      ...paper,
      metadata: { ...paper.metadata, authors: [{ name: '  ', affiliation: '', email: '' }] },
    });
    expect(withBlank.tex).toContain(String.raw`\author{}`);
  });

  it('warns and terminates on cyclic and undefined footnotes', () => {
    const body = 'An example[^one], and a missing note[^missing].\n\n[^one]: First[^two].\n[^two]: Second[^one].';
    const { tex, warnings } = exportToLatex({ ...paper, body });
    expect(tex).toContain(String.raw`\footnote{First`);
    expect(warnings).toEqual([
      expect.stringMatching(/one.*circular/),
      expect.stringMatching(/missing.*no definition/),
    ]);
  });

  it('exports portable Markdown with YAML frontmatter', () => {
    const md = exportToPortableMarkdown(paper);
    expect(md.startsWith('---\n')).toBe(true);
    expect(md).toContain('# Adaptive Block-Sparse Attention');
  });

  it('packages a complete .zip bundle with main.tex and references.bib', async () => {
    const bundle = await buildLatexZipBundle(
      paper,
      { columns: 1, fontSizePt: 11, bibliographyStyle: 'authoryear' },
      [],
    );

    const zip = await JSZip.loadAsync(bundle.bytes);
    expect(zip.file('main.tex')).not.toBeNull();
    expect(zip.file('references.bib')).not.toBeNull();
  });
});
