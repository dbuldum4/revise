import { describe, expect, it } from 'vitest';
import {
  formatInlineCitation,
  parseAcademicMarkdown,
  parseBibtex,
  parseFrontmatterDocument,
  serializeFrontmatterDocument,
} from '../src/core/parser';
import { createStarterDocuments } from '../src/core/samples/starterPapers';

describe('Frontmatter parser & serializer', () => {
  it('round-trips metadata and markdown body cleanly', () => {
    const [paper] = createStarterDocuments();
    const serialized = serializeFrontmatterDocument(paper.metadata, paper.body);
    expect(serialized.startsWith('---\n')).toBe(true);

    const reparsed = parseFrontmatterDocument(serialized);
    expect(reparsed.metadata.title).toBe(paper.metadata.title);
    expect(reparsed.metadata.authors).toHaveLength(2);
    expect(reparsed.metadata.authors[0].equalContribution).toBe(true);
    expect(reparsed.body).toContain('## Routing Formulation {#sec:method}');
  });
});

describe('BibTeX parser & citation formatting', () => {
  it('parses BibTeX entries, nested braces, accents, and multiple authors', () => {
    const [paper] = createStarterDocuments();
    const entries = parseBibtex(paper.bibtex);
    expect(entries).toHaveLength(5);

    const dao = entries.find((e) => e.key === 'dao2022flashattention');
    expect(dao).toBeDefined();
    expect(dao?.year).toBe('2022');
    expect(dao?.authors[0]).toBe('Tri Dao');
    expect(dao?.title).toContain('FlashAttention');

    const map = new Map(entries.map((e) => [e.key, e]));
    const order = new Map(entries.map((e, i) => [e.key, i + 1]));

    expect(formatInlineCitation(['vaswani2017attention'], map, order, 'authoryear', 'citep')).toBe(
      '(Vaswani et al., 2017)',
    );
    expect(formatInlineCitation(['vaswani2017attention'], map, order, 'authoryear', 'citet')).toBe(
      'Vaswani et al. (2017)',
    );
    expect(
      formatInlineCitation(['vaswani2017attention', 'dao2022flashattention'], map, order, 'numeric'),
    ).toBe('[1, 2]');
  });
});

describe('Academic Markdown AST parser', () => {
  it('detects H1 document title and auto-numbers sections, appendices, equations, theorems, and tables', () => {
    const sample = `# Conservation Laws in Dynamics

We cite [@vaswani2017attention] and prove [@thm:main] using [@eq:energy].

## Introduction {#sec:intro}

### Background {#sec:bg}

$$
E = mc^2 \\label{eq:energy}
$$

$$*
x + y = z
$$

::: theorem {#thm:main "Conservation"}
Total energy $E$ is conserved.
:::

::: proof
Immediate from [@eq:energy].
:::

| Method | Score |
| :--- | ---: |
| Ours | **99.1** |
Table: Main results. {#tab:res}

## Appendix {#sec:app}

### Extra Proofs {#sec:extra}

See [@tab:res] and footnote.[^f1]

[^f1]: An important technical remark.
`;

    const parsed = parseAcademicMarkdown(sample);

    expect(parsed.documentTitle).toBe('Conservation Laws in Dynamics');
    expect(parsed.outline.map((o) => `${o.number} ${o.title}`)).toEqual([
      '1 Introduction',
      '1.1 Background',
      'A Appendix',
      'A.1 Extra Proofs',
    ]);

    expect(parsed.hasAppendix).toBe(true);
    expect(parsed.labels.get('eq:energy')?.number).toBe('1');
    expect(parsed.labels.get('thm:main')?.number).toBe('1');
    expect(parsed.labels.get('thm:main')?.prefix).toBe('Theorem');
    expect(parsed.labels.get('tab:res')?.number).toBe('1');
    expect(parsed.labels.get('sec:extra')?.prefix).toBe('Appendix');
    expect(parsed.citedKeys).toEqual(['vaswani2017attention']);
    expect(parsed.footnotes.get('f1')?.number).toBe(1);

    const mathBlocks = parsed.blocks.filter((b) => b.type === 'mathBlock');
    expect(mathBlocks).toHaveLength(2);
    expect(mathBlocks[0].type === 'mathBlock' && mathBlocks[0].number).toBe(1);
    expect(mathBlocks[1].type === 'mathBlock' && mathBlocks[1].unnumbered).toBe(true);
  });
});
