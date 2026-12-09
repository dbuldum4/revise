import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';

const focusableSelector =
  'button, input, select, textarea, a[href], [tabindex], [contenteditable="true"]';

function getTabStops(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled, input[type="hidden"]') &&
      !element.closest('[hidden], [inert]') &&
      getComputedStyle(element).display !== 'none' &&
      getComputedStyle(element).visibility === 'visible',
  );
}

export function useModalFocus(onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    const focusDialog = () => {
      const stops = getTabStops(dialog);
      (stops.find((element) => element.hasAttribute('data-initial-focus')) ?? stops[0] ?? dialog)
        .focus();
    };
    const keepFocusInside = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog.contains(event.target)) focusDialog();
    };
    focusDialog();
    document.addEventListener('focusin', keepFocusInside);
    return () => {
      document.removeEventListener('focusin', keepFocusInside);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // An open native picker owns Escape. Its popup state isn't exposed consistently.
      if (event.defaultPrevented || event.target instanceof HTMLSelectElement) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Tab') {
      const stops = getTabStops(event.currentTarget);
      const index = stops.findIndex((element) => element === document.activeElement);
      if (index === -1 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
        event.preventDefault();
        (stops[event.shiftKey ? stops.length - 1 : 0] ?? event.currentTarget).focus();
      }
    }
  };

  return { ref: dialogRef, tabIndex: -1, onKeyDown };
}

export interface PaletteCommand {
  id: string;
  label: string;
  category: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  commands: PaletteCommand[];
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ commands, onClose }) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const modalFocus = useModalFocus(onClose);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q),
    );
  }, [commands, query]);

  const lastIndex = Math.max(0, filtered.length - 1);
  const selected = Math.min(selectedIdx, lastIndex);

  const moveSelection = (direction: number) => {
    const next = Math.max(0, Math.min(lastIndex, selected + direction));
    setSelectedIdx(next);
    if (filtered.length > 0) {
      listRef.current?.children[next]?.scrollIntoView?.({ block: 'nearest' });
    }
  };

  const execute = (cmd?: PaletteCommand) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return (
    <div
      {...modalFocus}
      className="modal-backdrop is-palette no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Command Palette"
      onClick={onClose}
    >
      <div className="palette-panel" onClick={(e) => e.stopPropagation()}>
        <div className="palette-input-wrap">
          <Search size={16} color="var(--ink-muted)" />
          <input
            data-initial-focus
            className="palette-input"
            aria-label="Search commands"
            placeholder="Type a command…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                moveSelection(1);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                moveSelection(-1);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[selected]);
              }
            }}
          />
        </div>

        <div className="palette-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div style={{ padding: '16px 12px', fontSize: 12.5, color: 'var(--ink-muted)' }}>
              No matching commands.
            </div>
          ) : (
            filtered.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                className={`palette-item${idx === selected ? ' is-selected' : ''}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => execute(cmd)}
              >
                <span>
                  <span style={{ opacity: 0.62, marginRight: 8, fontSize: 11.5 }}>
                    {cmd.category}
                  </span>
                  {cmd.label}
                </span>
                {cmd.shortcut && <span className="palette-item-hint">{cmd.shortcut}</span>}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
