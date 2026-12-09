import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  buildLatexZipBundle,
  escapeLatex,
  exportToLatex,
  exportToPortableMarkdown,
} from '../src/core/latex';
import { createStarterDocuments } from '../src/core/samples/starterPapers';

describe('Standard LaTeX & Markdown exporter', () => {
  const [paper] = createStarterDocuments();

  it('escapes special LaTeX characters cleanly outside math', () => {
    expect(escapeLatex('100% of A & B_1 #tag "quoted"')).toBe(
      "100\\% of A \\& B\\_1 \\#tag ``quoted''",
    );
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
