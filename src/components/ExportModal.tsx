import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileArchive,
  FileText,
  Printer,
  X,
} from 'lucide-react';
import { useModalFocus } from './CommandPalette';
import type { LocalAsset, PaperDocument } from '../types/document';
import {
  buildLatexZipBundle,
  exportToLatex,
  exportToPortableMarkdown,
} from '../core/latex';
import { saveBytesLocally, saveTextLocally } from '../core/utils/download';

interface ExportModalProps {
  document: PaperDocument;
  assets: LocalAsset[];
  initialColumns?: 1 | 2;
  onClose: () => void;
  onPrintPdf: (columns?: 1 | 2) => void;
  onNotify: (message: string) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  document: doc,
  assets,
  initialColumns = 1,
  onClose,
  onPrintPdf,
  onNotify,
}) => {
  const modalFocus = useModalFocus(onClose);
  const [format, setFormat] = useState<'latex' | 'markdown'>('latex');
  const [columns, setColumns] = useState<1 | 2>(initialColumns);
  const [fontSizePt, setFontSizePt] = useState<10 | 11 | 12>(11);
  const [bibStyle, setBibStyle] = useState<'authoryear' | 'numeric'>(
    doc.metadata.bibliographyStyle || 'authoryear',
  );
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const copyRequest = useRef(0);

  useEffect(() => () => {
    copyRequest.current++;
    window.clearTimeout(copyTimer.current);
  }, []);

  const output = useMemo(() => {
    if (format === 'markdown') {
      return {
        code: exportToPortableMarkdown(doc),
        filename: `${doc.slug || 'document'}.md`,
        warnings: [] as string[],
      };
    }
    const res = exportToLatex(doc, {
      columns,
      fontSizePt,
      bibliographyStyle: bibStyle,
    });
    return {
      code: res.tex,
      filename: res.filename,
      warnings: res.warnings,
    };
  }, [doc, format, columns, fontSizePt, bibStyle]);

  const handleCopy = async () => {
    const request = ++copyRequest.current;
    window.clearTimeout(copyTimer.current);
    setCopied(false);
    try {
      if (!navigator.clipboard?.writeText) {
        onNotify('Clipboard unavailable. Download the export or select and copy the text.');
        return;
      }
      await navigator.clipboard.writeText(output.code);
      if (request !== copyRequest.current) return;
      setCopied(true);
      onNotify('Copied to clipboard');
      copyTimer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      if (request === copyRequest.current) onNotify('Could not copy the export to the clipboard.');
    }
  };

  const handleDownloadSingle = async () => {
    try {
      const saved = await saveTextLocally(output.filename, output.code);
      if (saved) onNotify(`Exported ${output.filename}`);
    } catch {
      onNotify(`Could not download ${output.filename}.`);
    }
  };

  const handleDownloadZip = async () => {
    try {
      const bundle = await buildLatexZipBundle(
        doc,
        { columns, fontSizePt, bibliographyStyle: bibStyle },
        assets,
      );
      const saved = await saveBytesLocally(bundle.filename, bundle.bytes);
      if (saved) onNotify(`Exported ${bundle.filename}`);
    } catch {
      onNotify('Could not export the LaTeX ZIP bundle.');
    }
  };

  return (
    <div
      {...modalFocus}
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Export Document"
      onClick={onClose}
    >
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 className="modal-title">Export LaTeX &amp; Markdown</h2>
            <p className="modal-subtitle">
              Self-contained standard LaTeX compiled locally on your device.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-content">
          <div className="export-grid">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field-group">
                <label className="field-label" htmlFor="exp-format">
                  Format
                </label>
                <select
                  id="exp-format"
                  data-initial-focus
                  className="field-select"
                  value={format}
                  onChange={(e) => setFormat(e.target.value as 'latex' | 'markdown')}
                >
                  <option value="latex">LaTeX (.tex / .zip bundle)</option>
                  <option value="markdown">Portable Markdown (.md)</option>
                </select>
              </div>

              {format === 'latex' && (
                <div className="inspector-card">
                  <div className="field-group">
                    <label className="field-label" htmlFor="exp-cols">
                      Layout
                    </label>
                    <select
                      id="exp-cols"
                      className="field-select"
                      value={columns}
                      onChange={(e) => setColumns(Number(e.target.value) as 1 | 2)}
                    >
                      <option value={1}>Single Column</option>
                      <option value={2}>Two Columns</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <label className="field-label" htmlFor="exp-pt">
                      Base Font Size
                    </label>
                    <select
                      id="exp-pt"
                      className="field-select"
                      value={fontSizePt}
                      onChange={(e) => setFontSizePt(Number(e.target.value) as 10 | 11 | 12)}
                    >
                      <option value={10}>10 pt</option>
                      <option value={11}>11 pt</option>
                      <option value={12}>12 pt</option>
                    </select>
                  </div>

                  <div className="field-group">
                    <label className="field-label" htmlFor="exp-bib">
                      Bibliography
                    </label>
                    <select
                      id="exp-bib"
                      className="field-select"
                      value={bibStyle}
                      onChange={(e) => setBibStyle(e.target.value as 'authoryear' | 'numeric')}
                    >
                      <option value="authoryear">Author–Year (natbib)</option>
                      <option value="numeric">Numeric [1] (natbib)</option>
                    </select>
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <div className="code-preview-box">
                <div className="code-preview-header">
                  <span>{output.filename}</span>
                  <button type="button" className="btn-subtle btn-xs" onClick={handleCopy}>
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className="code-preview-pre">
                  <code>{output.code}</code>
                </pre>
              </div>

              {output.warnings.length > 0 && (
                <div
                  className="notice-banner"
                  style={{
                    borderColor: 'var(--status-warn)',
                    background: 'var(--status-warn-soft)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    <AlertTriangle size={14} />
                    <span>Notes</span>
                  </div>
                  <ul style={{ margin: '5px 0 0', paddingLeft: 18 }}>
                    {output.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn-subtle"
            onClick={() => {
              onClose();
              onPrintPdf(columns);
            }}
          >
            <Printer size={14} />
            <span>Print / Save PDF</span>
          </button>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn-subtle" onClick={handleDownloadSingle}>
              {format === 'latex' ? <FileText size={14} /> : <Download size={14} />}
              <span>Download {format === 'latex' ? '.tex' : '.md'}</span>
            </button>

            {format === 'latex' && (
              <button type="button" className="btn-accent" onClick={handleDownloadZip}>
                <FileArchive size={14} />
                <span>Export .zip Bundle</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
