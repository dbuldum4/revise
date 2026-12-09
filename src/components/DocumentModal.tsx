import React, { useState } from 'react';
import { Clock, ImagePlus, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useModalFocus } from './CommandPalette';
import type {
  Author,
  BibEntry,
  DocumentSnapshot,
  LocalAsset,
  PaperDocument,
  PaperMetadata,
} from '../types/document';

type DocTab = 'details' | 'bib' | 'figures' | 'history';

interface DocumentModalProps {
  document: PaperDocument;
  bibEntries: BibEntry[];
  assets: LocalAsset[];
  snapshots: DocumentSnapshot[];
  initialTab?: DocTab;
  onChangeMetadata: (patch: Partial<PaperMetadata>) => void;
  onChangeBibtex: (nextBib: string) => void;
  onInsertCitation: (key: string) => void;
  onUploadAsset: (file: File) => void;
  onInsertFigure: (filename: string) => void;
  onDeleteAsset: (id: string) => void;
  onCreateSnapshot: (label: string) => void;
  onRestoreSnapshot: (snap: DocumentSnapshot) => void;
  onDeleteSnapshot: (id: string) => void;
  onClose: () => void;
}

export const DocumentModal: React.FC<DocumentModalProps> = ({
  document: doc,
  bibEntries,
  assets,
  snapshots,
  initialTab = 'details',
  onChangeMetadata,
  onChangeBibtex,
  onInsertCitation,
  onUploadAsset,
  onInsertFigure,
  onDeleteAsset,
  onCreateSnapshot,
  onRestoreSnapshot,
  onDeleteSnapshot,
  onClose,
}) => {
  const modalFocus = useModalFocus(onClose);
  const [tab, setTab] = useState<DocTab>(initialTab);
  const [bibFilter, setBibFilter] = useState('');
  const [snapshotLabel, setSnapshotLabel] = useState('');

  const docAssets = assets.filter((a) => a.documentId === doc.id);
  const filteredBib = bibEntries.filter(
    (b) =>
      !bibFilter.trim() ||
      b.key.toLowerCase().includes(bibFilter.toLowerCase()) ||
      b.title.toLowerCase().includes(bibFilter.toLowerCase()) ||
      b.authors.some((a) => a.toLowerCase().includes(bibFilter.toLowerCase())),
  );

  const updateAuthor = (index: number, patch: Partial<Author>) => {
    const next = doc.metadata.authors.map((a, i) => (i === index ? { ...a, ...patch } : a));
    onChangeMetadata({ authors: next });
  };

  const addAuthor = () => {
    onChangeMetadata({
      authors: [...doc.metadata.authors, { name: 'Co-Author', affiliation: '', email: '' }],
    });
  };

  const removeAuthor = (index: number) => {
    if (doc.metadata.authors.length <= 1) return;
    onChangeMetadata({ authors: doc.metadata.authors.filter((_, i) => i !== index) });
  };

  return (
    <div
      {...modalFocus}
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Document Details"
      onClick={onClose}
    >
      <div className="modal-panel is-medium" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 className="modal-title">Document Details & References</h2>
            <p className="modal-subtitle">
              Metadata, local BibTeX library, figures, and version checkpoints.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-tab-strip" role="tablist">
          {(
            [
              ['details', 'Details'],
              ['bib', `BibTeX (${bibEntries.length})`],
              ['figures', `Figures (${docAssets.length})`],
              ['history', `Snapshots (${snapshots.length})`],
            ] as Array<[DocTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`modal-tab-btn${tab === id ? ' is-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="modal-content" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {tab === 'details' && (
            <>
              <div className="form-grid-2">
                <div className="field-group">
                  <label className="field-label" htmlFor="doc-date">
                    Date
                  </label>
                  <input
                    id="doc-date"
                    data-initial-focus
                    className="field-input"
                    value={doc.metadata.date}
                    onChange={(e) => onChangeMetadata({ date: e.target.value })}
                  />
                </div>
                <div className="field-group">
                  <label className="field-label" htmlFor="doc-bibstyle">
                    Citation Style
                  </label>
                  <select
                    id="doc-bibstyle"
                    className="field-select"
                    value={doc.metadata.bibliographyStyle || 'authoryear'}
                    onChange={(e) =>
                      onChangeMetadata({
                        bibliographyStyle: e.target.value as 'authoryear' | 'numeric',
                      })
                    }
                  >
                    <option value="authoryear">Author–Year</option>
                    <option value="numeric">Numeric [1]</option>
                  </select>
                </div>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="doc-abstract">
                  Abstract (used in LaTeX export & Preview)
                </label>
                <textarea
                  id="doc-abstract"
                  className="field-textarea"
                  rows={4}
                  placeholder="Optional paper abstract supporting $math$…"
                  value={doc.metadata.abstract}
                  onChange={(e) => onChangeMetadata({ abstract: e.target.value })}
                />
              </div>

              <div className="field-group">
                <div className="field-label">
                  <span>Authors ({doc.metadata.authors.length})</span>
                  <button type="button" className="btn-subtle btn-xs" onClick={addAuthor}>
                    <Plus size={11} /> Add
                  </button>
                </div>
                {doc.metadata.authors.map((author, idx) => (
                  <div key={idx} className="inspector-card">
                    <div className="card-row">
                      <input
                        className="field-input"
                        placeholder="Full name"
                        value={author.name}
                        onChange={(e) => updateAuthor(idx, { name: e.target.value })}
                      />
                      {doc.metadata.authors.length > 1 && (
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => removeAuthor(idx)}
                          title="Remove author"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                    <div className="form-grid-2 is-tight">
                      <input
                        className="field-input"
                        placeholder="Affiliation"
                        value={author.affiliation}
                        onChange={(e) => updateAuthor(idx, { affiliation: e.target.value })}
                      />
                      <input
                        className="field-input"
                        placeholder="Email (optional)"
                        value={author.email || ''}
                        onChange={(e) => updateAuthor(idx, { email: e.target.value })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'bib' && (
            <>
              <input
                className="field-input"
                placeholder="Filter entries by key, author, or title…"
                value={bibFilter}
                onChange={(e) => setBibFilter(e.target.value)}
              />
              {filteredBib.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                  {filteredBib.map((entry) => (
                    <div key={entry.key} className="inspector-card">
                      <div className="card-row">
                        <code style={{ fontSize: 11.5, fontWeight: 600 }}>@{entry.key}</code>
                        <button
                          type="button"
                          className="btn-subtle btn-xs"
                          onClick={() => {
                            onInsertCitation(entry.key);
                            onClose();
                          }}
                        >
                          Insert Cite
                        </button>
                      </div>
                      <div style={{ fontSize: 12 }}>{entry.title}</div>
                    </div>
                  ))}
                </div>
              )}
              <div className="field-group">
                <label className="field-label" htmlFor="doc-bib-raw">
                  references.bib
                </label>
                <textarea
                  id="doc-bib-raw"
                  className="field-textarea is-mono"
                  rows={10}
                  placeholder="Paste BibTeX entries here…"
                  value={doc.bibtex}
                  onChange={(e) => onChangeBibtex(e.target.value)}
                />
              </div>
            </>
          )}

          {tab === 'figures' && (
            <>
              <div className="card-row">
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  Drag or paste images straight into the editor, or attach them here.
                </span>
                <label className="btn-subtle btn-xs" style={{ cursor: 'pointer' }}>
                  <ImagePlus size={12} /> Add Image
                  <input
                    type="file"
                    accept="image/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onUploadAsset(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
              {docAssets.map((asset) => (
                <div key={asset.id} className="inspector-card">
                  <div className="card-row">
                    <code style={{ fontSize: 11.5 }}>{asset.filename}</code>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn-subtle btn-xs"
                        onClick={() => {
                          onInsertFigure(asset.filename);
                          onClose();
                        }}
                      >
                        Insert
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => onDeleteAsset(asset.id)}
                        title="Remove figure"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </>
          )}

          {tab === 'history' && (
            <>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  className="field-input"
                  style={{ flex: '1 1 180px', minWidth: 0 }}
                  placeholder="Checkpoint label…"
                  value={snapshotLabel}
                  onChange={(e) => setSnapshotLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && snapshotLabel.trim()) {
                      onCreateSnapshot(snapshotLabel.trim());
                      setSnapshotLabel('');
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-accent btn-xs"
                  onClick={() => {
                    onCreateSnapshot(snapshotLabel.trim() || 'Manual checkpoint');
                    setSnapshotLabel('');
                  }}
                >
                  Save Checkpoint
                </button>
              </div>

              {snapshots.map((snap) => (
                <div key={snap.id} className="inspector-card">
                  <div className="card-row">
                    <strong style={{ fontSize: 12.5 }}>{snap.label}</strong>
                    <span className="meta-badge">{snap.reason}</span>
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: 'var(--ink-muted)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Clock size={11} />
                    <span>{new Date(snap.timestamp).toLocaleString()}</span>
                    <span>· {snap.wordCount} words</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn-subtle btn-xs"
                      onClick={() => {
                        onRestoreSnapshot(snap);
                        onClose();
                      }}
                    >
                      <RotateCcw size={11} /> Restore
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => onDeleteSnapshot(snap.id)}
                      title="Delete snapshot"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>

        <div className="modal-footer">
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            Stored strictly locally on this device.
          </span>
          <button type="button" className="btn-accent" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
