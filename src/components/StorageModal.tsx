import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Database,
  FolderOpen,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { useModalFocus } from './CommandPalette';
import type { StorageHealth } from '../types/document';

interface StorageModalProps {
  health: StorageHealth;
  onConnectFolder: () => void;
  onReconnectFolder: () => void;
  onDisconnectFolder: () => void;
  onExportVault: () => void;
  onImportVault: (file: File) => Promise<void>;
  onClose: () => void;
}

export const StorageModal: React.FC<StorageModalProps> = ({
  health,
  onConnectFolder,
  onReconnectFolder,
  onDisconnectFolder,
  onExportVault,
  onImportVault,
  onClose,
}) => {
  const importRef = useRef<HTMLInputElement | null>(null);
  const restoreButtonRef = useRef<HTMLButtonElement>(null);
  const cancelRestoreRef = useRef<HTMLButtonElement>(null);
  const [backup, setBackup] = useState<File | null>(null);
  const [restoring, setRestoring] = useState(false);
  const close = () => { if (!restoring) onClose(); };
  const modalFocus = useModalFocus(close);

  useLayoutEffect(() => {
    if (backup) cancelRestoreRef.current?.focus();
  }, [backup]);

  const confirmRestore = async () => {
    if (!backup || restoring) return;
    setRestoring(true);
    try {
      await onImportVault(backup);
    } finally {
      setRestoring(false);
      setBackup(null);
      restoreButtonRef.current?.focus();
    }
  };

  const formatBytes = (b?: number) => {
    if (b === undefined) return '—';
    if (b < 1024) return `${b} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  return (
    <div
      {...modalFocus}
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Local Storage & Privacy"
      onClick={close}
    >
      <div className="modal-panel is-medium" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 className="modal-title">Local Storage &amp; Zero-Cloud Privacy</h2>
            <p className="modal-subtitle">
              Your work is persisted across multiple independent local storage layers — never sent to any server.
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={close} aria-label="Close" aria-disabled={restoring}>
            <X size={16} />
          </button>
        </div>

        <div className="modal-content" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            className="inspector-card"
            style={{
              background: 'var(--status-ok-soft)',
              borderColor: 'var(--status-ok)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, color: 'var(--status-ok)' }}>
              <Lock size={15} />
              <span>Zero Cloud · Zero Telemetry · 100% Local Fonts &amp; Math</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)', lineHeight: 1.48 }}>
              Revise runs completely offline with bundled Latin Modern and KaTeX fonts, strict CSP, and zero external requests.
            </div>
          </div>

          <LayerCard
            icon={<Database size={16} />}
            title="Layer 1 · IndexedDB Structured Vault"
            status={health.indexedDb.status}
            detail={health.indexedDb.detail}
            meta={`${health.totalDocuments} document${health.totalDocuments === 1 ? '' : 's'} · ${health.totalSnapshots} snapshots`}
          />

          <LayerCard
            icon={<HardDrive size={16} />}
            title="Layer 2 · Origin Private File System (OPFS)"
            status={health.opfs.status}
            detail={health.opfs.detail}
            meta="Independent sandboxed .md + .bib + .revise.json mirror"
          />

          <LayerCard
            icon={<ShieldCheck size={16} />}
            title="Layer 3 · Synchronous Crash-Recovery Mirror"
            status={health.recoveryMirror.status}
            detail={health.recoveryMirror.detail}
            meta="Instant write-ahead buffer protects against abrupt crashes"
          />

          <div className="inspector-card">
            <div className="card-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
                <FolderOpen size={16} />
                <span>Layer 4 · Direct Local Disk Folder (.md + .bib)</span>
              </div>
              <span
                className="meta-badge"
                style={{
                  color: health.diskFolder.connected ? 'var(--status-ok)' : 'var(--ink-muted)',
                  background: health.diskFolder.connected
                    ? 'var(--status-ok-soft)'
                    : 'var(--surface-input)',
                }}
              >
                {health.diskFolder.connected ? 'Connected' : 'Optional'}
              </span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
              {health.diskFolder.detail}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
              {health.diskFolder.available && !health.diskFolder.connected && (
                <>
                  <button type="button" className="btn-accent btn-xs" onClick={onConnectFolder} disabled={restoring}>
                    <FolderOpen size={12} /> Connect Local Folder
                  </button>
                  {health.diskFolder.status === 'degraded' && (
                    <button type="button" className="btn-subtle btn-xs" onClick={onReconnectFolder} disabled={restoring}>
                      <RefreshCw size={12} /> Reconnect &quot;{health.diskFolder.folderName}&quot;
                    </button>
                  )}
                </>
              )}
              {health.diskFolder.connected && (
                <button type="button" className="btn-subtle btn-xs" onClick={onDisconnectFolder} disabled={restoring}>
                  Disconnect Folder
                </button>
              )}
            </div>
          </div>

          <div className="inspector-card">
            <div className="card-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
                <Archive size={16} />
                <span>Layer 5 · Portable Vault Archive (.zip)</span>
              </div>
              {health.estimatedUsageBytes !== undefined && (
                <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  Using {formatBytes(health.estimatedUsageBytes)} / {formatBytes(health.estimatedQuotaBytes)}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
              Export your documents (as plain .md + .bib), figures, and snapshots into one self-contained local archive.
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
              <button type="button" className="btn-subtle btn-xs" onClick={onExportVault} disabled={restoring}>
                <Archive size={12} /> Export Vault (.zip)
              </button>
              <button
                ref={restoreButtonRef}
                type="button"
                className="btn-subtle btn-xs"
                aria-disabled={restoring}
                onClick={() => { if (!restoring) importRef.current?.click(); }}
              >
                <Upload size={12} /> Restore Backup
              </button>
              <input
                ref={importRef}
                type="file"
                accept=".zip,.json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f && !restoring) setBackup(f);
                  e.target.value = '';
                }}
              />
            </div>
            {backup && (
              <div className="notice-banner">
                <p>Restoring {backup.name} replaces local documents that also exist in the backup.</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    ref={cancelRestoreRef}
                    type="button"
                    className="btn-subtle btn-xs"
                    disabled={restoring}
                    onClick={() => {
                      setBackup(null);
                      restoreButtonRef.current?.focus();
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-accent btn-xs"
                    onClick={() => void confirmRestore()}
                    aria-disabled={restoring}
                  >
                    {restoring ? 'Restoring…' : 'Confirm Restore'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            Persistent storage requested automatically from the browser / OS.
          </span>
          <button type="button" className="btn-accent" onClick={close} aria-disabled={restoring}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

const LayerCard: React.FC<{
  icon: React.ReactNode;
  title: string;
  status: string;
  detail: string;
  meta: string;
}> = ({ icon, title, status, detail, meta }) => {
  const isOk = status === 'ok';
  return (
    <div className="inspector-card">
      <div className="card-row">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600, fontSize: 13 }}>
          {icon}
          <span>{title}</span>
        </div>
        <span
          className="meta-badge"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            color: isOk ? 'var(--status-ok)' : 'var(--status-warn)',
            background: isOk ? 'var(--status-ok-soft)' : 'var(--status-warn-soft)',
          }}
        >
          {isOk && <CheckCircle2 size={11} />}
          {status.toUpperCase()}
        </span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>{detail}</div>
      <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{meta}</div>
    </div>
  );
};
