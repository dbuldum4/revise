import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowLeft, Download, Printer, SunMedium } from 'lucide-react';
import type { BibEntry, LocalAsset, PaperDocument } from '../types/document';
import {
  formatReferenceEntry,
  parseAcademicMarkdown,
  parseInlines,
} from '../core/parser';
import { InlineList, PreviewAssets, PreviewRenderer } from './PreviewRenderer';

interface PaperPreviewProps {
  document: PaperDocument;
  bibEntries: BibEntry[];
  assets: LocalAsset[];
  columns: 1 | 2;
  onChangeColumns: (cols: 1 | 2) => void;
  resolvedDark: boolean;
  alwaysLightPaper: boolean;
  onToggleAlwaysLightPaper: () => void;
  onBackToWrite: () => void;
  onOpenExport: (trigger: HTMLButtonElement) => void;
  onPrintPdf: () => void;
}

export function fitPrintEquations(sheet: HTMLElement) {
  for (const formula of sheet.querySelectorAll<HTMLElement>('.pv-math-formula')) {
    const html = formula.querySelector('.katex-display > .katex > .katex-html');
    if (!html?.parentElement) continue;
    const fontSize = parseFloat(getComputedStyle(html.parentElement).fontSize);
    if (!(fontSize > 0)) continue;

    let left = Infinity;
    let right = -Infinity;
    let tagWidth = 0;
    for (const part of html.children) {
      const bounds = part.getBoundingClientRect();
      if (part.classList.contains('katex-tag') || part.classList.contains('tag')) tagWidth = bounds.width;
      else {
        left = Math.min(left, bounds.left);
        right = Math.max(right, bounds.right);
      }
    }
    // Reserve space on both sides for KaTeX tags without moving the centered equation.
    const widthInEm = (right - left + 2 * tagWidth) / fontSize;
    if (widthInEm > 0) formula.style.setProperty('--math-print-width', String(widthInEm + 0.1));
  }
}

export const PaperPreview: React.FC<PaperPreviewProps> = ({
  document: doc,
  bibEntries,
  assets,
  columns,
  onChangeColumns,
  resolvedDark,
  alwaysLightPaper,
  onToggleAlwaysLightPaper,
  onBackToWrite,
  onOpenExport,
  onPrintPdf,
}) => {
  const sheetRef = useRef<HTMLElement>(null);
  const { parsed, abstractInlineNodes } = useMemo(() => {
    const body = parseAcademicMarkdown(doc.body);
    const abstract = {
      titleModeH1: false,
      secCounters: [0, 0, 0],
      appendixMode: false,
      appendixCounter: 0,
      eqCounter: 0,
      figCounter: 0,
      tabCounter: 0,
      directiveCounters: new Map(),
      labels: body.labels,
      footnotesRaw: new Map(),
      footnotes: body.footnotes,
      footnoteOrder: [...body.footnoteOrder],
      citedKeys: [] as string[],
      citationOrder: new Map<string, number>(),
      outline: [],
      usedDirectives: new Set(),
      hasMath: false,
      hasTables: false,
      hasFigures: false,
      hasCodeBlocks: false,
      hasAppendix: false,
    } satisfies Parameters<typeof parseInlines>[1];
    const abstractInlineNodes = parseInlines(doc.metadata.abstract || '', abstract);
    const citedKeys = [...new Set([...abstract.citedKeys, ...body.citedKeys])];
    return {
      abstractInlineNodes,
      parsed: {
        ...body,
        citedKeys,
        citationOrder: new Map(citedKeys.map((key, index) => [key, index + 1])),
      },
    };
  }, [doc.body, doc.metadata.abstract]);
  const bibMap = useMemo(() => new Map(bibEntries.map((b) => [b.key, b])), [bibEntries]);
  const assetMap = useMemo(
    () => new Map(assets.filter((a) => a.documentId === doc.id).map((a) => [a.filename, a])),
    [assets, doc.id],
  );

  const bibStyle = doc.metadata.bibliographyStyle || 'authoryear';
  const effectiveTitle = parsed.documentTitle || doc.metadata.title;
  const visibleAuthors = doc.metadata.authors.filter(
    (author) => author.name.trim() || author.affiliation.trim() || author.email?.trim(),
  );

  useEffect(() => {
    const preparePrint = () => {
      if (sheetRef.current) fitPrintEquations(sheetRef.current);
    };
    window.addEventListener('beforeprint', preparePrint);
    return () => window.removeEventListener('beforeprint', preparePrint);
  }, []);

  const citedEntries = useMemo(() => {
    const entries: Array<{ entry: BibEntry; number: number }> = [];
    parsed.citedKeys.forEach((key, idx) => {
      const e = bibMap.get(key);
      if (e) entries.push({ entry: e, number: idx + 1 });
    });
    return entries;
  }, [parsed.citedKeys, bibMap]);

  return (
    <div className="paper-preview-shell">
      <div className="preview-floating-bar no-print">
        <button type="button" className="ghost-btn" onClick={onBackToWrite}>
          <ArrowLeft size={14} />
          <span>Write</span>
        </button>

        <div className="preview-floating-actions">
          <div className="ghost-segmented" role="tablist" aria-label="Columns">
            <button
              type="button"
              role="tab"
              aria-selected={columns === 1}
              className={`ghost-seg-btn${columns === 1 ? ' is-active' : ''}`}
              onClick={() => onChangeColumns(1)}
            >
              1-Col
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={columns === 2}
              className={`ghost-seg-btn${columns === 2 ? ' is-active' : ''}`}
              onClick={() => onChangeColumns(2)}
            >
              2-Col
            </button>
          </div>

          {resolvedDark && (
            <button
              type="button"
              className="ghost-btn"
              onClick={onToggleAlwaysLightPaper}
              title="Toggle white paper sheet"
            >
              <SunMedium size={14} />
              <span>{alwaysLightPaper ? 'Dark Paper' : 'White Paper'}</span>
            </button>
          )}

          <button type="button" className="ghost-btn" onClick={onPrintPdf}>
            <Printer size={14} />
            <span>PDF</span>
          </button>

          <button
            type="button"
            className="ghost-btn is-primary"
            onClick={(event) => onOpenExport(event.currentTarget)}
          >
            <Download size={14} />
            <span>Export</span>
          </button>
        </div>
      </div>

      <div className={`preview-stage${alwaysLightPaper ? ' force-light-paper' : ''}`}>
        <article ref={sheetRef} className={`academic-paper-sheet${columns === 2 ? ' is-two-col' : ''}`}>
          <header className="sheet-title-block">
            <div className="title-rule-thick" />
            <h1 className="sheet-title">{effectiveTitle}</h1>
            <div className="title-rule-thin" />

            {visibleAuthors.length > 0 && (
              <div className="sheet-authors">
                {visibleAuthors.map((author, idx) => (
                  <div key={`${author.name}-${idx}`} className="sheet-author-card">
                    {(author.name.trim() || author.equalContribution || author.corresponding) && (
                      <div className="sheet-author-name">
                        {author.name}
                        {author.equalContribution && <sup>*</sup>}
                        {author.corresponding && <sup>†</sup>}
                      </div>
                    )}
                    {author.affiliation && (
                      <div className="sheet-author-aff">{author.affiliation}</div>
                    )}
                    {author.email && <div className="sheet-author-email">{author.email}</div>}
                  </div>
                ))}
              </div>
            )}

            {doc.metadata.date && <div className="sheet-date">{doc.metadata.date}</div>}
          </header>

          <div className={`sheet-body${columns === 2 ? ' sheet-two-columns' : ''}`}>
            <PreviewAssets.Provider value={assetMap}>
              {doc.metadata.abstract && (
                <section className="sheet-abstract">
                  <h2 className="sheet-abstract-heading">Abstract</h2>
                  <p>
                    <InlineList
                      nodes={abstractInlineNodes}
                      parsed={parsed}
                      bibMap={bibMap}
                      bibliographyStyle={bibStyle}
                    />
                  </p>
                </section>
              )}

              <PreviewRenderer
                parsed={parsed}
                bibMap={bibMap}
                bibliographyStyle={bibStyle}
                assets={assetMap}
              />

              {parsed.footnoteOrder.length > 0 && (
                <section className="pv-footnotes-section">
                  <div className="pv-footnote-rule" />
                  <ol className="pv-footnote-list">
                    {parsed.footnoteOrder.map((id) => {
                      const fn = parsed.footnotes.get(id);
                      if (!fn) return null;
                      return (
                        <li key={id} value={fn.number}>
                          <InlineList
                            nodes={fn.children}
                            parsed={parsed}
                            bibMap={bibMap}
                            bibliographyStyle={bibStyle}
                          />
                        </li>
                      );
                    })}
                  </ol>
                </section>
              )}
            </PreviewAssets.Provider>
            {citedEntries.length > 0 && (
              <section id="preview-references" className="pv-references">
                <h2 className="pv-references-heading">References</h2>
                <ol className={`pv-ref-list${bibStyle === 'numeric' ? ' is-numeric' : ''}`}>
                  {citedEntries.map(({ entry, number }) => (
                    <li key={entry.key} value={number}>
                      {bibStyle === 'numeric' && (
                        <span className="pv-ref-bracket">[{number}] </span>
                      )}
                      {formatReferenceEntry(entry)}
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        </article>
      </div>
    </div>
  );
};
