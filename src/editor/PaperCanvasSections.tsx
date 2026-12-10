import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { Author, BibEntry, LocalAsset, PaperMetadata } from '../types/document';
import {
  formatReferenceEntry,
  type InlineNode,
  type ParsedDocument,
} from '../core/parser';
import { InlineList, PreviewAssets } from '../preview/PreviewRenderer';

interface PaperFrontmatterProps {
  documentId: string;
  metadata: PaperMetadata;
  showTitle: boolean;
  parsed: ParsedDocument;
  abstractInlineNodes: InlineNode[];
  bibMap: Map<string, BibEntry>;
  bibliographyStyle: 'authoryear' | 'numeric';
  assets: Map<string, LocalAsset>;
  onChangeMetadata?: (patch: Partial<PaperMetadata>) => void;
  onFocusBody?: () => void;
}

function hasAuthorContent(author: Author): boolean {
  return Boolean(author.name.trim() || author.affiliation.trim() || author.email?.trim());
}

function autosizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = 'auto';
  if (el.scrollHeight > 0) {
    el.style.height = `${el.scrollHeight}px`;
  }
}

export const PaperFrontmatter: React.FC<PaperFrontmatterProps> = ({
  documentId,
  metadata,
  showTitle,
  parsed,
  abstractInlineNodes,
  bibMap,
  bibliographyStyle,
  assets,
  onChangeMetadata,
  onFocusBody,
}) => {
  const [editingAuthorIdx, setEditingAuthorIdx] = useState<number | null>(null);
  const [editingDate, setEditingDate] = useState(false);
  const [editingAbstract, setEditingAbstract] = useState(false);

  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const authorEditorRef = useRef<HTMLDivElement | null>(null);
  const authorNameRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const abstractRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setEditingAuthorIdx(null);
    setEditingDate(false);
    setEditingAbstract(false);
  }, [documentId]);

  useEffect(() => {
    if (editingAuthorIdx !== null && editingAuthorIdx >= metadata.authors.length) {
      setEditingAuthorIdx(null);
    }
  }, [editingAuthorIdx, metadata.authors.length]);

  useLayoutEffect(() => {
    if (showTitle) autosizeTextarea(titleRef.current);
  }, [showTitle, metadata.title]);

  useLayoutEffect(() => {
    if (editingAbstract) {
      autosizeTextarea(abstractRef.current);
    }
  }, [editingAbstract, metadata.abstract]);

  useEffect(() => {
    if (editingAbstract) {
      abstractRef.current?.focus();
    }
  }, [editingAbstract]);

  const authorsRef = useRef(metadata.authors);
  const onChangeMetadataRef = useRef(onChangeMetadata);
  useLayoutEffect(() => {
    authorsRef.current = metadata.authors;
    onChangeMetadataRef.current = onChangeMetadata;
  }, [metadata.authors, onChangeMetadata]);

  useEffect(() => {
    if (editingAuthorIdx !== null) {
      authorNameRef.current?.focus();
    }
  }, [editingAuthorIdx]);

  useEffect(() => {
    if (editingAuthorIdx === null) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && authorEditorRef.current?.contains(target)) return;
      const currentAuthors = authorsRef.current;
      const author = currentAuthors[editingAuthorIdx];
      if (author && !hasAuthorContent(author) && onChangeMetadataRef.current) {
        onChangeMetadataRef.current({
          authors: currentAuthors.filter((_, i) => i !== editingAuthorIdx),
        });
      }
      setEditingAuthorIdx(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [editingAuthorIdx]);

  useEffect(() => {
    if (editingDate) {
      dateRef.current?.focus();
    }
  }, [editingDate]);

  const displayedAuthors = metadata.authors
    .map((author, index) => ({ author, index }))
    .filter(({ author, index }) => hasAuthorContent(author) || index === editingAuthorIdx);

  const updateAuthor = (index: number, patch: Partial<Author>) => {
    if (!onChangeMetadata) return;
    const next = metadata.authors.map((a, i) => (i === index ? { ...a, ...patch } : a));
    onChangeMetadata({ authors: next });
  };

  const removeAuthor = (index: number) => {
    if (!onChangeMetadata) return;
    onChangeMetadata({ authors: metadata.authors.filter((_, i) => i !== index) });
    setEditingAuthorIdx(null);
  };

  const closeAuthorEditor = (index: number) => {
    const author = metadata.authors[index];
    if (author && !hasAuthorContent(author) && onChangeMetadata) {
      onChangeMetadata({ authors: metadata.authors.filter((_, i) => i !== index) });
    }
    setEditingAuthorIdx(null);
  };

  const handleAddAuthor = () => {
    if (!onChangeMetadata) return;
    const nextIndex = metadata.authors.length;
    onChangeMetadata({
      authors: [...metadata.authors, { name: '', affiliation: '', email: '' }],
    });
    setEditingAuthorIdx(nextIndex);
  };

  const showDateRow = Boolean(metadata.date.trim()) || editingDate;
  const showAbstractSection = Boolean(metadata.abstract.trim()) || editingAbstract;
  const canEdit = Boolean(onChangeMetadata);

  return (
    <div
      className={`zen-frontmatter${showTitle ? ' has-standalone-title' : ''}`}
      onClick={(e) => e.stopPropagation()}
    >
      {showTitle && (
        <header className="zen-title-block">
          <div className="title-rule-thick" />
          <textarea
            ref={titleRef}
            className="zen-title-input"
            aria-label="Paper title"
            rows={1}
            value={metadata.title}
            placeholder="Untitled"
            readOnly={!canEdit}
            onChange={(e) =>
              onChangeMetadata?.({ title: e.target.value.replace(/\r?\n/g, ' ') })
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                onFocusBody?.();
              }
            }}
          />
          <div className="title-rule-thin" />
        </header>
      )}

      {displayedAuthors.length > 0 && (
        <div className="sheet-authors zen-authors">
          {displayedAuthors.map(({ author, index }) => {
            if (editingAuthorIdx === index && canEdit) {
              return (
                <div
                  key={index}
                  ref={authorEditorRef}
                  className="zen-author-editor"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      closeAuthorEditor(index);
                    }
                  }}
                >
                  <input
                    ref={authorNameRef}
                    type="text"
                    className="field-input"
                    aria-label="Author name"
                    placeholder="Full name"
                    value={author.name}
                    onChange={(e) => updateAuthor(index, { name: e.target.value })}
                  />
                  <input
                    type="text"
                    className="field-input"
                    aria-label="Author affiliation"
                    placeholder="Affiliation"
                    value={author.affiliation}
                    onChange={(e) => updateAuthor(index, { affiliation: e.target.value })}
                  />
                  <input
                    type="text"
                    className="field-input"
                    aria-label="Author email"
                    placeholder="Email (optional)"
                    value={author.email || ''}
                    onChange={(e) => updateAuthor(index, { email: e.target.value })}
                  />
                  <div className="zen-author-flags">
                    <label className="zen-author-flag">
                      <input
                        type="checkbox"
                        checked={Boolean(author.equalContribution)}
                        onChange={(e) =>
                          updateAuthor(index, { equalContribution: e.target.checked })
                        }
                      />
                      <span>* Equal</span>
                    </label>
                    <label className="zen-author-flag">
                      <input
                        type="checkbox"
                        checked={Boolean(author.corresponding)}
                        onChange={(e) =>
                          updateAuthor(index, { corresponding: e.target.checked })
                        }
                      />
                      <span>† Corresponding</span>
                    </label>
                  </div>
                  <div className="zen-author-editor-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => removeAuthor(index)}
                      title="Remove author"
                      aria-label="Remove author"
                    >
                      <Trash2 size={13} />
                    </button>
                    <button
                      type="button"
                      className="btn-subtle btn-xs"
                      onClick={() => closeAuthorEditor(index)}
                    >
                      Done
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <button
                key={index}
                type="button"
                className={`sheet-author-card zen-author-card${canEdit ? ' is-editable' : ''}`}
                disabled={!canEdit}
                onClick={() => setEditingAuthorIdx(index)}
                title={canEdit ? 'Click to edit author' : undefined}
              >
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
              </button>
            );
          })}
        </div>
      )}

      {showDateRow && (
        <div className="sheet-date zen-date-row">
          <input
            ref={dateRef}
            type="text"
            className="zen-date-input"
            aria-label="Paper date"
            value={metadata.date}
            placeholder="Date"
            size={Math.max(metadata.date.length + 1, 10)}
            readOnly={!canEdit}
            onFocus={() => setEditingDate(true)}
            onBlur={() => setEditingDate(false)}
            onChange={(e) => onChangeMetadata?.({ date: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                e.currentTarget.blur();
              } else if (e.key === 'Enter') {
                e.preventDefault();
                onFocusBody?.();
              }
            }}
          />
        </div>
      )}

      {canEdit && (
        <div className="zen-meta-actions no-print">
          <button type="button" className="zen-meta-action" onClick={handleAddAuthor}>
            <Plus size={11} />
            <span>Author</span>
          </button>
          {!showDateRow && (
            <button
              type="button"
              className="zen-meta-action"
              onClick={() => setEditingDate(true)}
            >
              <Plus size={11} />
              <span>Date</span>
            </button>
          )}
          {!showAbstractSection && (
            <button
              type="button"
              className="zen-meta-action"
              onClick={() => setEditingAbstract(true)}
            >
              <Plus size={11} />
              <span>Abstract</span>
            </button>
          )}
        </div>
      )}

      {showAbstractSection && (
        <section className="sheet-abstract zen-abstract" aria-label="Abstract">
          <h2 className="sheet-abstract-heading">Abstract</h2>
          {editingAbstract && canEdit ? (
            <textarea
              ref={abstractRef}
              className="zen-abstract-input"
              aria-label="Paper abstract"
              rows={3}
              placeholder="Write an abstract supporting $math$ and [@citations]…"
              value={metadata.abstract}
              onChange={(e) => {
                onChangeMetadata?.({ abstract: e.target.value });
                autosizeTextarea(e.currentTarget);
              }}
              onBlur={() => setEditingAbstract(false)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setEditingAbstract(false);
                }
              }}
            />
          ) : (
            <p
              className={`zen-abstract-rendered${canEdit ? ' is-editable' : ''}`}
              onClick={(e) => {
                if (!canEdit) return;
                const target = e.target as HTMLElement;
                if (target.closest('a, button')) return;
                setEditingAbstract(true);
              }}
              title={canEdit ? 'Click to edit abstract' : undefined}
            >
              <PreviewAssets.Provider value={assets}>
                <InlineList
                  nodes={abstractInlineNodes}
                  parsed={parsed}
                  bibMap={bibMap}
                  bibliographyStyle={bibliographyStyle}
                />
              </PreviewAssets.Provider>
            </p>
          )}
        </section>
      )}
    </div>
  );
};

interface PaperReferencesFooterProps {
  citedEntries: Array<{ entry: BibEntry; number: number }>;
  bibliographyStyle: 'authoryear' | 'numeric';
  onOpenBibtex?: () => void;
}

export const PaperReferencesFooter: React.FC<PaperReferencesFooterProps> = ({
  citedEntries,
  bibliographyStyle,
  onOpenBibtex,
}) => {
  if (citedEntries.length === 0) return null;

  return (
    <section
      className="pv-references zen-references"
      aria-label="References"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="zen-references-head">
        <h2 className="pv-references-heading">References</h2>
        {onOpenBibtex && (
          <button
            type="button"
            className="zen-meta-action no-print"
            onClick={onOpenBibtex}
          >
            Edit BibTeX
          </button>
        )}
      </div>
      <ol className={`pv-ref-list${bibliographyStyle === 'numeric' ? ' is-numeric' : ''}`}>
        {citedEntries.map(({ entry, number }) => (
          <li key={entry.key} value={number}>
            {bibliographyStyle === 'numeric' && (
              <span className="pv-ref-bracket">[{number}] </span>
            )}
            {formatReferenceEntry(entry)}
          </li>
        ))}
      </ol>
    </section>
  );
};
