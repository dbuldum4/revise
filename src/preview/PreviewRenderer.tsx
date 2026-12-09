import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BibEntry, LocalAsset } from '../types/document';
import {
  formatInlineCitation,
  formatReferenceEntry,
  type BlockNode,
  type InlineNode,
  type ParsedDocument,
} from '../core/parser';
import { renderKatex } from '../core/utils/katex';
import { resolveFigureWidthCss } from '../core/utils/figureWidth';

interface PreviewRendererProps {
  parsed: ParsedDocument;
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
  assets: Map<string, LocalAsset>;
}

export const PreviewAssets = React.createContext<ReadonlyMap<string, LocalAsset> | undefined>(undefined);

function resolvePreviewImage(src: string, assets?: ReadonlyMap<string, LocalAsset>) {
  const url = assets?.get(src)?.dataUrl ?? src;
  return /^data:image\/[a-z0-9.+-]+[;,]/i.test(url) || url.startsWith('blob:') ? url : undefined;
}

export const PreviewRenderer: React.FC<PreviewRendererProps> = ({
  parsed,
  bibMap,
  bibliographyStyle,
  assets,
}) => {
  return (
    <PreviewAssets.Provider value={assets}>
      {parsed.blocks.map((block, idx) => {
        if (block.type === 'heading' && block.isTitle) return null;
        return (
          <BlockView
            key={`${block.type}-${block.line}-${idx}`}
            block={block}
            parsed={parsed}
            bibMap={bibMap}
            bibliographyStyle={bibliographyStyle}
            assets={assets}
          />
        );
      })}
    </PreviewAssets.Provider>
  );
};

interface BlockViewProps {
  block: BlockNode;
  parsed: ParsedDocument;
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
  assets: Map<string, LocalAsset>;
}

const BlockView: React.FC<BlockViewProps> = ({
  block,
  parsed,
  bibMap,
  bibliographyStyle,
  assets,
}) => {
  switch (block.type) {
    case 'heading': {
      const Tag =
        block.level === 1
          ? 'h2'
          : block.level === 2
            ? 'h3'
            : block.level === 3
              ? 'h4'
              : 'h5';
      return (
        <Tag id={`preview-${block.label}`} className={`pv-heading pv-h${block.level}`}>
          {block.number && <span className="pv-sec-num">{block.number}</span>}
          <InlineList
            nodes={block.children}
            parsed={parsed}
            bibMap={bibMap}
            bibliographyStyle={bibliographyStyle}
          />
        </Tag>
      );
    }

    case 'paragraph':
      return (
        <p className="pv-paragraph">
          <InlineList
            nodes={block.children}
            parsed={parsed}
            bibMap={bibMap}
            bibliographyStyle={bibliographyStyle}
          />
        </p>
      );

    case 'mathBlock': {
      const { html } = renderKatex(block.tex, true);
      const hasNumber = !block.unnumbered && block.number !== undefined;
      return (
        <div
          id={block.label ? `preview-${block.label}` : undefined}
          className={`pv-math-block${hasNumber ? ' has-eq-number' : ''}`}
        >
          <div className="pv-math-formula" dangerouslySetInnerHTML={{ __html: html }} />
          {hasNumber && <span className="pv-math-number">({block.number})</span>}
        </div>
      );
    }

    case 'directive': {
      const isItalicBody = ['theorem', 'lemma', 'proposition', 'corollary'].includes(block.kind);
      return (
        <div
          id={block.label ? `preview-${block.label}` : undefined}
          className={`pv-directive pv-dir-${block.kind}${isItalicBody ? ' is-italic-env' : ''}`}
        >
          <div className="pv-directive-head">
            <strong className="pv-directive-label">{block.displayLabel}</strong>
            {block.title && <span className="pv-directive-title"> ({block.title})</span>}
            {!['epistemic', 'note', 'callout', 'warning'].includes(block.kind) && '.'}
          </div>
          <div className="pv-directive-body">
            {block.blocks.map((inner, idx) => (
              <BlockView
                key={`${inner.type}-${idx}`}
                block={inner}
                parsed={parsed}
                bibMap={bibMap}
                bibliographyStyle={bibliographyStyle}
                assets={assets}
              />
            ))}
          </div>
          {block.kind === 'proof' && <div className="pv-qed">□</div>}
        </div>
      );
    }

    case 'figure': {
      const url = resolvePreviewImage(block.src, assets);
      const cssWidth = resolveFigureWidthCss(block.width);
      return (
        <figure id={block.label ? `preview-${block.label}` : undefined} className="pv-figure">
          {url ? (
            <img
              src={url}
              alt={block.alt}
              style={cssWidth ? { width: cssWidth } : undefined}
            />
          ) : (
            <div className="pv-figure-missing">
              Local figure: <code>{block.src}</code>
            </div>
          )}
          <figcaption>
            <strong>Figure {block.number}:</strong>{' '}
            <InlineList
              nodes={block.caption}
              parsed={parsed}
              bibMap={bibMap}
              bibliographyStyle={bibliographyStyle}
            />
          </figcaption>
        </figure>
      );
    }

    case 'table': {
      const isWideTable = block.headers.length >= 5;
      return (
        <div
          id={block.label ? `preview-${block.label}` : undefined}
          className={`pv-table-wrap${isWideTable ? ' is-wide-table' : ''}`}
        >
          {block.caption && (
            <div className="pv-table-caption">
              <strong>Table {block.number}:</strong>{' '}
              <InlineList
                nodes={block.caption}
                parsed={parsed}
                bibMap={bibMap}
                bibliographyStyle={bibliographyStyle}
              />
            </div>
          )}
          <div className="pv-table-scroll">
            <table className="pv-booktabs">
              <thead>
                <tr>
                  {block.headers.map((cell, idx) => (
                    <th key={idx} style={{ textAlign: block.alignments[idx] || 'left' }}>
                      <InlineList
                        nodes={cell}
                        parsed={parsed}
                        bibMap={bibMap}
                        bibliographyStyle={bibliographyStyle}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} style={{ textAlign: block.alignments[cIdx] || 'left' }}>
                        <InlineList
                          nodes={cell}
                          parsed={parsed}
                          bibMap={bibMap}
                          bibliographyStyle={bibliographyStyle}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }

    case 'codeBlock':
      return (
        <pre className="pv-code-block">
          <code>{block.code}</code>
        </pre>
      );

    case 'blockquote':
      return (
        <blockquote className="pv-blockquote">
          {block.blocks.map((inner, idx) => (
            <BlockView
              key={`${inner.type}-${idx}`}
              block={inner}
              parsed={parsed}
              bibMap={bibMap}
              bibliographyStyle={bibliographyStyle}
              assets={assets}
            />
          ))}
        </blockquote>
      );

    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul';
      const start = block.ordered && 'start' in block && typeof block.start === 'number'
        ? block.start
        : undefined;
      return (
        <ListTag className="pv-list" start={start}>
          {block.items.map((item, idx) => (
            <li key={idx}>
              <InlineList
                nodes={item.children}
                parsed={parsed}
                bibMap={bibMap}
                bibliographyStyle={bibliographyStyle}
              />
              {item.subBlocks?.map((inner, index) => (
                <BlockView
                  key={`${inner.type}-${index}`}
                  block={inner}
                  parsed={parsed}
                  bibMap={bibMap}
                  bibliographyStyle={bibliographyStyle}
                  assets={assets}
                />
              ))}
            </li>
          ))}
        </ListTag>
      );
    }

    case 'hr':
      return <hr className="pv-hr" />;
  }
};

interface InlineListProps {
  nodes: InlineNode[];
  parsed: ParsedDocument;
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
}

// Accept the inline image shape emitted by newer parser versions as well.
type PreviewInlineNode = InlineNode | { type: 'image'; alt: string; src: string };

const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

function safeLinkHref(url: string): string | undefined {
  const href = url.trim();
  if (!href || href.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(href)) return;

  const scheme = href.match(/^[a-z][a-z\d+.-]*:/i)?.[0];
  if (scheme) return LINK_PROTOCOLS.has(scheme.toLowerCase()) ? href : undefined;

  // Relative links can contain colons after a path separator, query, or fragment.
  if (href.split(/[/?#]/, 1)[0].includes(':')) return;
  return href;
}

export const InlineList: React.FC<InlineListProps> = ({
  nodes,
  parsed,
  bibMap,
  bibliographyStyle,
}) => {
  const assets = useContext(PreviewAssets);
  return (
    <>
      {nodes.map((node: PreviewInlineNode, idx) => {
        switch (node.type) {
          case 'text':
            return <React.Fragment key={idx}>{node.value}</React.Fragment>;
          case 'strong':
            return (
              <strong key={idx}>
                <InlineList
                  nodes={node.children}
                  parsed={parsed}
                  bibMap={bibMap}
                  bibliographyStyle={bibliographyStyle}
                />
              </strong>
            );
          case 'emphasis':
            return (
              <em key={idx}>
                <InlineList
                  nodes={node.children}
                  parsed={parsed}
                  bibMap={bibMap}
                  bibliographyStyle={bibliographyStyle}
                />
              </em>
            );
          case 'strikethrough':
            return (
              <del key={idx}>
                <InlineList
                  nodes={node.children}
                  parsed={parsed}
                  bibMap={bibMap}
                  bibliographyStyle={bibliographyStyle}
                />
              </del>
            );
          case 'code':
            return (
              <code key={idx} className="pv-inline-code">
                {node.value}
              </code>
            );
          case 'mathInline': {
            const { html } = renderKatex(node.tex, false);
            return (
              <span
                key={idx}
                className="pv-math-inline"
                dangerouslySetInnerHTML={{ __html: html }}
              />
            );
          }
          case 'image': {
            const src = resolvePreviewImage(node.src, assets);
            return src
              ? <img key={idx} className="pv-inline-image" src={src} alt={node.alt} />
              : <React.Fragment key={idx}>{node.alt}</React.Fragment>;
          }
          case 'link': {
            const href = safeLinkHref(node.url);
            const label = (
              <InlineList
                nodes={node.text}
                parsed={parsed}
                bibMap={bibMap}
                bibliographyStyle={bibliographyStyle}
              />
            );
            if (!href) return <span key={idx}>{label}</span>;
            return (
              <a
                key={idx}
                href={href}
                className="pv-link"
                target={href.startsWith('#') ? undefined : '_blank'}
                rel="noopener noreferrer"
              >
                {label}
              </a>
            );
          }
          case 'citation': {
            const text = formatInlineCitation(
              node.keys,
              bibMap,
              parsed.citationOrder,
              bibliographyStyle,
              node.command,
              node.locator,
            );
            const tooltip = node.keys
              .map((k) => {
                const entry = bibMap.get(k);
                return entry ? formatReferenceEntry(entry) : `Missing BibTeX: @${k}`;
              })
              .join('\n');
            const prenote = 'prenote' in node && typeof node.prenote === 'string' ? node.prenote.trim() : '';
            const textual = bibliographyStyle === 'authoryear' && node.command === 'citet';
            const citation = !prenote ? text : textual
              ? `${prenote} ${text}`
              : `${text[0]}${prenote} ${text.slice(1)}`;
            return (
              <span key={idx} className="pv-citation" title={tooltip}>
                {citation}
              </span>
            );
          }
          case 'ref': {
            const target = parsed.labels.get(node.label);
            let label = `[?${node.label}]`;
            if (target) {
              label = target.prefix;
              if (target.number) {
                label = node.isEqRef || target.kind === 'equation'
                  ? `Eq. (${target.number})`
                  : `${target.prefix} ${target.number}`;
              }
            }
            return (
              <a key={idx} href={`#preview-${node.label}`} className="pv-ref">
                {label}
              </a>
            );
          }
          case 'footnoteRef': {
            const fn = parsed.footnotes.get(node.id);
            return (
              <FootnoteInlineMarker
                key={idx}
                number={fn?.number}
                rawId={node.id}
                childrenNodes={fn?.children}
                parsed={parsed}
                bibMap={bibMap}
                bibliographyStyle={bibliographyStyle}
              />
            );
          }
        }
      })}
    </>
  );
};

const FootnoteInlineMarker: React.FC<{
  number?: number;
  rawId: string;
  childrenNodes?: InlineNode[];
  parsed: ParsedDocument;
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
}> = ({ number, rawId, childrenNodes, parsed, bibMap, bibliographyStyle }) => {
  const [open, setOpen] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLSpanElement | null>(null);
  const popoverId = useId();

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) {
      setPopoverStyle(null);
      return;
    }

    const margin = 12;
    const gap = 8;
    const viewportW = window.innerWidth || 800;
    const viewportH = window.innerHeight || 600;
    const maxW = Math.min(280, Math.max(160, viewportW - margin * 2));
    const rect = buttonRef.current.getBoundingClientRect();
    const measuredW = popoverRef.current?.offsetWidth || maxW;
    const measuredH = popoverRef.current?.offsetHeight || 0;
    const width = Math.min(measuredW, maxW);

    const centeredLeft = rect.left + rect.width / 2 - width / 2;
    const left = Math.min(
      Math.max(margin, centeredLeft),
      Math.max(margin, viewportW - width - margin),
    );

    const capMaxH = Math.max(80, Math.min(280, Math.floor(viewportH * 0.45)));
    const spaceAbove = Math.max(0, rect.top - margin - gap);
    const spaceBelow = Math.max(0, viewportH - rect.bottom - margin - gap);
    const neededH = measuredH > 0 ? Math.min(measuredH, capMaxH) : capMaxH;

    let placeAbove: boolean;
    if (spaceAbove >= neededH) {
      placeAbove = true;
    } else if (spaceBelow >= neededH) {
      placeAbove = false;
    } else {
      placeAbove = spaceAbove >= spaceBelow;
    }

    const availableSpace = placeAbove ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(64, Math.min(capMaxH, Math.floor(availableSpace)));

    if (placeAbove) {
      setPopoverStyle({
        position: 'fixed',
        left: `${left}px`,
        bottom: `${Math.max(margin, viewportH - rect.top + gap)}px`,
        width: `${maxW}px`,
        maxHeight: `${maxHeight}px`,
      });
    } else {
      setPopoverStyle({
        position: 'fixed',
        left: `${left}px`,
        top: `${Math.max(margin, rect.bottom + gap)}px`,
        width: `${maxW}px`,
        maxHeight: `${maxHeight}px`,
      });
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const close = () => setOpen(false);
    const onScroll = (e: Event) => {
      const target = e.target;
      if (target instanceof Node && popoverRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (buttonRef.current?.contains(target) ||
          popoverRef.current?.contains(target) ||
          (target instanceof Element && target.closest('.pv-footnote-popover')))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('[aria-modal="true"]'))) {
        e.stopPropagation();
        e.stopImmediatePropagation();
        const active = document.activeElement;
        const focusInside =
          active instanceof Node &&
          Boolean(popoverRef.current?.contains(active) || buttonRef.current?.contains(active));
        setOpen(false);
        if (focusInside) {
          buttonRef.current?.focus();
        }
      }
    };

    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const labelText = `Footnote ${number ?? rawId}`;

  const popoverNode =
    open && childrenNodes ? (
      <span
        id={popoverId}
        ref={popoverRef}
        className="pv-footnote-popover no-print"
        role="dialog"
        aria-label={labelText}
        style={popoverStyle ?? undefined}
      >
        <span className="pv-footnote-popover-num">{number}.</span>{' '}
        <InlineList
          nodes={childrenNodes}
          parsed={parsed}
          bibMap={bibMap}
          bibliographyStyle={bibliographyStyle}
        />
      </span>
    ) : null;

  return (
    <span className="pv-footnote-anchor">
      <button
        ref={buttonRef}
        type="button"
        className="pv-footnote-sup"
        onClick={() => setOpen((v) => !v)}
        aria-label={labelText}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
      >
        {number ?? '?'}
      </button>
      {popoverNode && typeof document !== 'undefined'
        ? createPortal(popoverNode, document.body)
        : popoverNode}
    </span>
  );
};
