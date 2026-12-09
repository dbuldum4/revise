import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

export const reviseEditorTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--paper-ink)',
    fontFamily: 'var(--paper-font-body)',
    fontSize: 'var(--editor-font-size, 16px)',
    lineHeight: 'var(--paper-line-height, 1.7)',
    height: '100%',
    width: '100%',
    maxWidth: '100%',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'inherit',
    overflow: 'visible',
    width: '100%',
    maxWidth: '100%',
  },
  '.cm-content': {
    caretColor: 'var(--accent)',
    padding: '0 0 180px 0',
    fontFamily: 'inherit',
    width: '100%',
    minWidth: '0',
    maxWidth: '100%',
  },
  '.cm-line': {
    padding: '1px 0',
    minWidth: '0',
    maxWidth: '100%',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent)',
    borderLeftWidth: '2px',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--selection-bg) !important',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--ink-faint)',
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
    paddingRight: '10px',
  },
  '.cm-activeLine': {
    backgroundColor: 'transparent',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--ink-secondary)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete': {
    backgroundColor: 'var(--surface-popover)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
    border: '1px solid var(--border-strong)',
    borderRadius: '10px',
    boxShadow: 'var(--shadow-popover)',
    padding: '4px',
    fontFamily: 'var(--font-ui)',
    fontSize: '12.5px',
    maxWidth: 'min(420px, calc(100vw - 24px))',
    overflow: 'hidden',
  },
  '.cm-tooltip-autocomplete > ul': {
    fontFamily: 'var(--font-ui)',
    maxHeight: '240px',
  },
  '.cm-tooltip-autocomplete > ul > li': {
    padding: '5px 10px',
    borderRadius: '6px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    color: 'var(--ink-primary)',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent)',
    color: '#ffffff',
  },
  '.cm-completionDetail': {
    fontStyle: 'normal',
    opacity: 0.72,
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
  },
  '.cm-completionInfo': {
    backgroundColor: 'var(--surface-popover)',
    border: '1px solid var(--border-strong)',
    borderRadius: '8px',
    padding: '6px 10px',
    fontSize: '12px',
    color: 'var(--ink-secondary)',
    boxShadow: 'var(--shadow-popover)',
    maxWidth: 'min(320px, calc(100vw - 24px))',
    overflowWrap: 'break-word',
  },
  '.cm-panels': {
    backgroundColor: 'var(--surface-toolbar)',
    color: 'var(--ink-primary)',
    borderBottom: '1px solid var(--border-subtle)',
    fontFamily: 'var(--font-ui)',
    maxWidth: '100%',
  },
  '.cm-panels.cm-panels-top': {
    position: 'sticky',
    top: '0',
    zIndex: 20,
  },
  '.cm-panels.cm-panels-bottom': {
    position: 'sticky',
    bottom: '0',
    zIndex: 20,
    borderBottom: 'none',
    borderTop: '1px solid var(--border-subtle)',
  },
  '.cm-search': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: '6px 12px',
    fontSize: '12.5px',
    maxWidth: '100%',
  },
  '.cm-search input': {
    backgroundColor: 'var(--surface-input)',
    border: '1px solid var(--border-strong)',
    borderRadius: '6px',
    padding: '3px 8px',
    color: 'var(--ink-primary)',
  },
  '.cm-search button': {
    backgroundColor: 'var(--surface-elevated)',
    border: '1px solid var(--border-subtle)',
    borderRadius: '6px',
    padding: '3px 8px',
    color: 'var(--ink-primary)',
    cursor: 'pointer',
  },
});

export const reviseHighlightStyle = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, fontWeight: '700' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.88em' },
    { tag: tags.link, color: 'var(--accent)' },
    { tag: tags.url, color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)', fontSize: '0.86em' },
    { tag: tags.processingInstruction, color: 'var(--ink-faint)' },
    { tag: tags.meta, color: 'var(--ink-faint)' },
  ]),
);
