import { describe, expect, it } from 'vitest';
import {
  formatLabelTarget,
  formatInlineCitation,
  parseAcademicMarkdown,
  parseBibtex,
  parseFrontmatterDocument,
  serializeFrontmatterDocument,
} from '../src/core/parser';
import { renderKatex } from '../src/core/utils/katex';
import { computeDocumentStats } from '../src/core/utils/textStats';
import type { PaperMetadata } from '../src/types/document';

const SAMPLE_METADATA: PaperMetadata = {
  title: 'Adaptive Routing Notes',
  shortTitle: 'Adaptive Routing',
  authors: [
    {
      name: 'Author One',
      affiliation: 'Department A',
      email: 'one@example.test',
      equalContribution: true,
      corresponding: true,
    },
    {
      name: 'Author Two',
      affiliation: 'Department B',
      equalContribution: true,
    },
  ],
  date: '2025-05-15',
  abstract: 'Sample abstract with $O(\\epsilon)$ bound.',
  keywords: ['Attention', 'Long Context'],
  bibliographyStyle: 'authoryear',
};

const SAMPLE_BIBTEX = `@article{vaswani2017attention,
  title   = {Attention Is All You Need},
  author  = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},
  journal = {CoRR},
  year    = {2017}
}

@article{dao2022flashattention,
  title   = {FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness},
  author  = {Dao, Tri and Fu, Daniel Y. and Ermon, Stefano and Rudra, Atri and R\\'e, Christopher},
  journal = {CoRR},
  year    = {2022}
}

@article{hoffmann2022chinchilla,
  title   = {Training Compute-Optimal Large Language Models},
  author  = {Hoffmann, Jordan and Borgeaud, Sebastian and Mensch, Arthur and others},
  journal = {CoRR},
  year    = {2022}
}

@article{kaplan2020scaling,
  title   = {Scaling Laws for Neural Language Models},
  author  = {Kaplan, Jared and McCandlish, Sam and Henighan, Tom and others},
  journal = {CoRR},
  year    = {2020}
}

@article{beltagy2020longformer,
  title   = {Longformer: The Long-Document Transformer},
  author  = {Beltagy, Iz and Peters, Matthew E. and Cohan, Arman},
  journal = {CoRR},
  year    = {2020}
}`;

describe('Frontmatter parser & serializer', () => {
  it('round-trips metadata and markdown body cleanly', () => {
    const body = '# Adaptive Routing Notes\n\n## Routing Formulation {#sec:method}\n\nBody paragraph.\n';
    const serialized = serializeFrontmatterDocument(SAMPLE_METADATA, body);
    expect(serialized.startsWith('---\n')).toBe(true);

    const reparsed = parseFrontmatterDocument(serialized);
    expect(reparsed.metadata.title).toBe(SAMPLE_METADATA.title);
    expect(reparsed.metadata.authors).toHaveLength(2);
    expect(reparsed.metadata.authors[0].equalContribution).toBe(true);
    expect(reparsed.body).toContain('## Routing Formulation {#sec:method}');
  });

  it('defaults to no pre-filled authors when importing Markdown without frontmatter or authors', () => {
    const plain = parseFrontmatterDocument('# Plain Notes\n\nHello.\n');
    expect(plain.metadata.title).toBe('Plain Notes');
    expect(plain.metadata.authors).toEqual([]);

    const withoutAuthors = parseFrontmatterDocument('---\ntitle: Only Title\n---\n\nBody.\n');
    expect(withoutAuthors.metadata.title).toBe('Only Title');
    expect(withoutAuthors.metadata.authors).toEqual([]);
  });
});

describe('BibTeX parser & citation formatting', () => {
  it('parses BibTeX entries, nested braces, accents, and multiple authors', () => {
    const entries = parseBibtex(SAMPLE_BIBTEX);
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

describe('Parsing edge cases', () => {
  it('preserves recoverable frontmatter fields and skips headings in code fences', () => {
    expect(parseFrontmatterDocument('\uFEFF---\r\n---\r\n\r\nBody').body).toBe('Body');
    expect(parseFrontmatterDocument('\uFEFF---\nauthors: Jane Doe\n---\n').metadata.authors).toEqual([
      { name: 'Jane Doe', affiliation: '' },
    ]);
    const malformed = [
      '---', 'title: Recovered', 'broken: [unclosed', 'abstract: Useful summary',
      'authors:', '  - name: Jane Doe', '    equalContribution: "false"', '    corresponding: "true"',
      '---', 'Body',
    ].join('\n');
    expect(parseFrontmatterDocument(malformed).metadata).toMatchObject({
      title: 'Recovered',
      abstract: 'Useful summary',
      authors: [{ name: 'Jane Doe', equalContribution: false, corresponding: true }],
    });
    expect(parseFrontmatterDocument([
      '~~~~ python', '# Tilde example', '~~~~', '```` c# meta', '# Example', '```', '# Still fenced', '````', '# Real title',
    ].join('\n')).metadata.title).toBe('Real title');
  });

  it('reads BibTeX delimiters, concatenated strings, accents and truncated author lists', () => {
    const bibliography = String.raw`
% @article{ignored, title={Not an entry}}
@string{conf = "Proceedings"}
@string(venue = CONF # " of " # {ML})
@inproceedings(first,
  title = {A literal " and a parenthesis ) },
  author = {R\'ene M{\"u}ller and others},
  booktitle = venue,
  year = 2025
)
@article{second, title = "Inside {literal "quotes"} again", author = {Jane Doe}, year = "2026"}
`;
    const entries = parseBibtex(bibliography);
    expect(entries.map(({ key }) => key)).toEqual(['first', 'second']);
    expect(entries[0]).toMatchObject({
      title: 'A literal " and a parenthesis )',
      authors: ['Réne Müller', 'et al.'],
      venue: 'Proceedings of ML',
    });
    expect(entries[1].title).toBe('Inside literal "quotes" again');
    const bibMap = new Map(entries.map((entry) => [entry.key, entry]));
    expect(formatInlineCitation(['first', 'second'], bibMap, new Map(), 'authoryear', 'citet', 'p. 5'))
      .toBe('Müller et al. (2025); Doe (2026, p. 5)');
  });

  it('keeps directive, footnote, and heading syntax in fenced content', () => {
    const parsed = parseAcademicMarkdown([
      '# Study', '::: theorem {#thm:one "A } brace"}',
      '```` c# title=sample', ':::', '```', '[^fake]: keep this', '# Code heading', '````',
      '$$', '::: note', ':::', '$$', '# Nested heading',
      ':::', '> # Quote heading', '## Main', '# Appendix',
    ].join('\n'));
    expect(parsed.documentTitle).toBe('Study');
    expect(parsed.outline.map(({ number, title }) => [number, title])).toEqual([
      ['1', 'Main'], ['A', 'Appendix'],
    ]);
    expect(parsed.blocks[1]).toMatchObject({
      type: 'directive', title: 'A } brace', blocks: [
        { type: 'codeBlock', language: 'c#', code: ':::\n```\n[^fake]: keep this\n# Code heading' },
        { type: 'mathBlock', tex: '::: note\n:::' },
        { type: 'paragraph', children: [{ type: 'strong' }] },
      ],
    });
    expect(parsed.footnotes.has('fake')).toBe(false);
  });

  it('numbers each eligible AMS math row and keeps display math suffixes and later blocks', () => {
    const parsed = parseAcademicMarkdown(String.raw`$$ x $$ {#eq:x} trailing text

Still here.
$$
\begin{align}
 a&=b\label{eq:a}\\[2pt]
 c&=d\notag\label{eq:skipped}\\
 e&=\begin{aligned}f\\g\end{aligned}\label{eq:e}
\end{align}
$$
$$ \begin{gather} f\label{eq:f}\\g\label{eq:g}\\ \end{gather} $$
$$*
h
$$ {#eq:star}
$$ \begin{equation*}j\label{eq:env-star}\end{equation*} $$
$$
k
$$ {#eq:last} after multiline
`);
    expect([...parsed.labels].map(([key, target]) => [key, target.number])).toEqual([
      ['eq:x', '1'], ['eq:a', '2'], ['eq:e', '3'], ['eq:f', '4'], ['eq:g', '5'],
      ['eq:star', ''], ['eq:env-star', ''], ['eq:last', '6'],
    ]);
    expect(parsed.blocks).toMatchObject([
      { type: 'mathBlock', tex: 'x' },
      { type: 'paragraph', children: [{ value: 'trailing text' }] },
      { type: 'paragraph', children: [{ value: 'Still here.' }] },
      { type: 'mathBlock', number: 2 },
      { type: 'mathBlock', number: 4 },
      { type: 'mathBlock', unnumbered: true },
      { type: 'mathBlock', unnumbered: true },
      { type: 'mathBlock', tex: 'k', number: 6 },
      { type: 'paragraph', children: [{ value: 'after multiline' }] },
    ]);
  });

  it('assigns unique section labels, parses caption citations and keeps footnote citations in reading order', () => {
    const parsed = parseAcademicMarkdown(String.raw`# Study
## 中文
## 日本語
## Repeat {#sec:é}
## Again {#sec:é}
First [@main/v1.2+build:_x-y], note[^n], then [@last].

![A result [@figure]](plot(1).png){#fig:a}

[^n]: Footnote [@note] then [^inner].
[^inner]: \citep[see][p. 5]{nested}
[^unused]: [@unused]
`);
    expect(parsed.outline.map(({ label }) => label)).toEqual(['sec:section', 'sec:section-2', 'sec:é', 'sec:é-2']);
    expect([...parsed.citationOrder]).toEqual([
      ['main/v1.2+build:_x-y', 1], ['note', 2], ['nested', 3], ['last', 4], ['figure', 5],
    ]);
    expect(parsed.footnotes.get('inner')?.children).toEqual([
      { type: 'citation', keys: ['nested'], command: 'citep', prenote: 'see', locator: 'p. 5' },
    ]);
    expect(parsed.blocks.at(-1)).toMatchObject({
      type: 'figure', src: 'plot(1).png', rawCaption: 'A result [@figure]', label: 'fig:a',
    });
  });

  it('keeps escaped pipes and delimited content in table cells and parses nested lists and inline images', () => {
    const parsed = parseAcademicMarkdown([
      '| Escaped \\| pipe | ``a|`b`` | $|x|$ |', '| --- | --- | --- |',
      '', '3. Parent', '', '   - Child', '     4. Grandchild', '4. Next',
      '', 'Spend $5 and $10 or use $x$. Here is ![a [nested] alt](plot.png), [a link](https://ex.test/a(b)), and ***both***.',
    ].join('\n'));
    expect(parsed.blocks[0]).toMatchObject({
      type: 'table', headers: [
        [{ type: 'text', value: 'Escaped | pipe' }],
        [{ type: 'code', value: 'a|`b' }],
        [{ type: 'mathInline', tex: '|x|' }],
      ],
    });
    expect(parsed.blocks[1]).toMatchObject({
      type: 'list', ordered: true, start: 3, items: [
        { subBlocks: [{ type: 'list', ordered: false, items: [{ subBlocks: [{ type: 'list', start: 4 }] }] }] },
        { children: [{ type: 'text', value: 'Next' }] },
      ],
    });
    expect(parsed.blocks[2]).toMatchObject({
      type: 'paragraph', children: [
        { type: 'text', value: 'Spend $5 and $10 or use ' },
        { type: 'mathInline', tex: 'x' },
        { type: 'text' },
        { type: 'image', alt: 'a [nested] alt', src: 'plot.png' },
        { type: 'text' },
        { type: 'link', url: 'https://ex.test/a(b)' },
        { type: 'text' },
        { type: 'strong', children: [{ type: 'emphasis', children: [{ value: 'both' }] }] },
        { type: 'text', value: '.' },
      ],
    });
  });

  it('bounds block and inline nesting and preserves following content', () => {
    const deeplyNestedLinks = '['.repeat(5000) + 'inner' + '](url)'.repeat(5000);
    const deeplyNestedDirectives = '::: note\n'.repeat(5000) + 'inner\n' + ':::\n'.repeat(5000);
    const parsed = parseAcademicMarkdown(
      deeplyNestedDirectives + '\n' + '>'.repeat(5000) + 'quote\n\n' + deeplyNestedLinks + '\n\nTail',
    );
    expect(parsed.blocks).toHaveLength(4);
    expect(parsed.blocks.at(-1)).toMatchObject({ children: [{ value: 'Tail' }] });
  });

  it.each(['multline', 'multline*'])('renders %s in KaTeX', (env) => {
    const result = renderKatex(`\\begin{${env}} x = y \\\\ z = 1 \\end{${env}}`, true);
    expect(result.error).toBeUndefined();
    expect(result.html).toContain('class="katex"');
    expect(result.html).not.toContain('katex-error');
  });

  it('counts real equations, bibliography citations, figures and tables outside fences', () => {
    const body = [
      '``` c++', '$$ fake $$', '![Fake](fake.png)', '| Fake |', '| --- |',
      '[@fake] \\cite{fake}', '```', '| A |', '| --- |', '',
      '$$ x $$ {#eq:x}', '![Real](real.png)', '[@eq:x] [@real] \\cite[see][p. 5]{other}',
    ].join('\n');
    expect(computeDocumentStats(body, '')).toMatchObject({
      equationCount: 1, citationCount: 2, estimatedPages: 1.1,
    });
  });

  it('retains equation aliases, local anchors, and distinct labels across duplicate definitions', () => {
    const parsed = parseAcademicMarkdown(String.raw`# Title
$$ x\label{eq:x}\label{eq:alternate} $$ {#eq:attribute}
$$
\begin{align}
a=1\label{eq:x}\\
b=2\nonumber
\end{align}
$$ {#eq:row}
$$ * z $$ {#eq:unnumbered}

::: note {#note:local "Read this"}
### Local heading {#sec:local}
:::

::: theorem {#thm:same}
One
:::
::: theorem {#thm:same}
Two
:::

![One](one.png){#fig:shared}
![Two](two.png){#fig:shared}

| A |
| - |
Table: Data {#tab:résumé}

| B |
| - |
Table: More data {#tab:résumé}
`);
    const first = parsed.blocks[1];
    expect(first).toMatchObject({ label: 'eq:x', labels: ['eq:x', 'eq:alternate', 'eq:attribute'] });
    expect(parsed.labels.get('eq:alternate')).toMatchObject({ number: '1', aliasOf: 'eq:x' });
    expect(parsed.labels.get('eq:row')).toMatchObject({ number: '2', aliasOf: 'eq:x-2' });
    expect(parsed.labels.get('eq:x')).toMatchObject({ number: '1' });
    expect(formatLabelTarget(parsed.labels.get('eq:unnumbered')!)).toBe('Equation');
    expect(parsed.labels.get('note:local')).toMatchObject({ number: '', title: 'Read this' });
    expect(parsed.labels.get('sec:local')).toMatchObject({ number: '', title: 'Local heading' });
    for (const key of ['thm:same-2', 'fig:shared-2', 'tab:résumé-2']) {
      expect(parsed.labels.get(key)?.number).toBe('2');
    }
    expect(parsed.outline).toEqual([]);
  });

  it('recognizes grouped references, Unicode citation keys and title headings outside footnotes', () => {
    const parsed = parseAcademicMarkdown(String.raw`# Study

Read [@eq:first; @eq:second; @réf/研究] and \cite{Müller2025}.[^n]
Invalid \cite{two words} and \ref{bad%label}.

[^n]: Note.
  # A heading-shaped continuation
`);
    expect(parsed.documentTitle).toBe('Study');
    expect(parsed.citedKeys).toEqual(['réf/研究', 'Müller2025']);
    const paragraph = parsed.blocks[1];
    expect(paragraph.type === 'paragraph' && paragraph.children.filter((node) => node.type === 'ref'))
      .toEqual([
        { type: 'ref', label: 'eq:first', isEqRef: true },
        { type: 'ref', label: 'eq:second', isEqRef: true },
      ]);
    expect(parsed.footnotes.get('n')?.raw).toContain('# A heading-shaped continuation');
  });

  it('recovers BibTeX entries after malformed fields and recognizes comments between valid fields', () => {
    const entries = parseBibtex(String.raw`@comment{unclosed
@book{broken, title = "Missing { brace"
@article{survives,
  % This would prematurely end an entry: } "
  author = {Müller, Rene and {others}},
  title = {\emph{A 100% test}},
  year = % a comment before the value
  2025
}
@article{following, title = {Still here}}
`);
    expect(entries.map((entry) => entry.key)).toEqual(['survives', 'following']);
    expect(entries[0]).toMatchObject({ title: 'A 100% test', year: '2025', authors: ['Rene Müller', 'et al.'] });
  });

  it('round-trips empty author lists and first-line indentation', () => {
    const input = parseFrontmatterDocument('--- \nauthors: []\n--- \n\n    code\n');
    expect(input.metadata.authors).toEqual([]);
    expect(input.body).toBe('    code\n');
    expect(parseFrontmatterDocument(serializeFrontmatterDocument(input.metadata, input.body)))
      .toEqual(input);
  });

  it('handles long unmatched delimiter sequences and separates link titles', () => {
    const unmatchedTicks = Array.from({ length: 250 }, (_, index) => '`'.repeat(index + 1)).join(' x ');
    const unmatched = 'Text ' + '['.repeat(50_000) + ' ' + '\\\\'.repeat(30_000) + ' ' + unmatchedTicks;
    const parsed = parseAcademicMarkdown(unmatched + '\n\n[Link](https://example.test/a(b) "title")');
    expect(parsed.blocks[0]).toMatchObject({ type: 'paragraph', children: [{ value: expect.stringContaining('['.repeat(50_000)) }] });
    expect(parsed.blocks[1]).toMatchObject({ children: [{ type: 'link', url: 'https://example.test/a(b)' }] });
    const list = parseAcademicMarkdown('- First\n  - Nested\n  \t- Deeper\n    - Same depth');
    expect(list.blocks[0]).toMatchObject({ items: [{
      subBlocks: [{ type: 'list', items: [{
        children: [{ value: 'Nested' }],
        subBlocks: [{ type: 'list', items: [
          { children: [{ value: 'Deeper' }] },
          { children: [{ value: 'Same depth' }] },
        ] }],
      }] }],
    }] });
  });

  it('counts math rows and citations only in referenced footnote definitions', () => {
    const body = String.raw`
$$ \begin{align}a=1\\b=2\notag\\c=3\end{align} $$
First[^used], then repeated[^used].

[^used]: [@keep]
[^unused]: [@ignore]
`;
    expect(computeDocumentStats(body, '')).toMatchObject({ equationCount: 3, citationCount: 1 });
  });
});
