import React, { useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { Compartment, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  placeholder,
} from '@codemirror/view';
import {
  cursorDocEnd,
  cursorDocStart,
  cursorLineBoundaryLeft,
  cursorLineBoundaryRight,
  defaultKeymap,
  deleteCharForward,
  deleteGroupBackward,
  deleteGroupForward,
  deleteLine,
  deleteLineBoundaryBackward,
  deleteLineBoundaryForward,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  redo,
  selectAll,
  selectDocEnd,
  selectDocStart,
  selectLineBoundaryLeft,
  selectLineBoundaryRight,
  undo,
} from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search';
import type { BibEntry, LocalAsset } from '../types/document';
import { createAcademicAutocomplete } from './latexAutocomplete';
import { reviseEditorTheme, reviseHighlightStyle } from './editorTheme';
import { createLivePreviewExtension, setLivePreviewContext, type LivePreviewContext } from './livePreviewPlugin';

export interface ReviseEditorHandle {
  focus: () => void;
  insertSnippet: (snippet: string, cursorOffset?: number) => void;
  wrapSelection: (before: string, after: string, fallbackText?: string) => void;
  undo: () => boolean;
  redo: () => boolean;
  selectAll: () => boolean;
  openSearch: () => boolean;
}

interface ReviseEditorProps {
  documentId: string;
  body: string;
  bibliographyStyle: 'authoryear' | 'numeric';
  bibEntries: BibEntry[];
  assets: LocalAsset[];
  fontSizePx: number;
  rawMode: boolean;
  onChangeBody: (nextBody: string) => void;
  onDropImageFile: (file: File) => Promise<string | null>;
}

function countRunLeft(state: EditorState, pos: number, char: string): number {
  let count = 0;
  while (pos - count > 0 && state.sliceDoc(pos - count - 1, pos - count) === char) count++;
  return count;
}

function countRunRight(state: EditorState, pos: number, char: string): number {
  const len = state.doc.length;
  let count = 0;
  while (pos + count < len && state.sliceDoc(pos + count, pos + count + 1) === char) count++;
  return count;
}

function isWrappedOutside(state: EditorState, from: number, to: number, before: string, after: string): boolean {
  if (from < before.length || to + after.length > state.doc.length) return false;
  if (state.sliceDoc(from - before.length, from) !== before || state.sliceDoc(to, to + after.length) !== after) {
    return false;
  }
  if (before === '*' && after === '*') {
    return countRunLeft(state, from, '*') % 2 === 1 && countRunRight(state, to, '*') % 2 === 1;
  }
  if (before === '$' && after === '$') {
    return countRunLeft(state, from, '$') === 1 && countRunRight(state, to, '$') === 1;
  }
  return true;
}

function isWrappedInside(selected: string, before: string, after: string): boolean {
  if (selected.length < before.length + after.length) return false;
  if (!selected.startsWith(before) || !selected.endsWith(after)) return false;
  if (before === '*' && after === '*') {
    const left = selected.match(/^\*+/)![0].length;
    const right = selected.match(/\*+$/)![0].length;
    return left % 2 === 1 && right % 2 === 1;
  }
  if (before === '$' && after === '$') {
    const left = selected.match(/^\$+/)![0].length;
    const right = selected.match(/\$+$/)![0].length;
    return left === 1 && right === 1;
  }
  return true;
}

function toggleWrapSelection(view: EditorView, before: string, after: string, fallbackText = ''): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);

  if (isWrappedOutside(state, from, to, before, after)) {
    view.dispatch({
      changes: [
        { from: from - before.length, to: from, insert: '' },
        { from: to, to: to + after.length, insert: '' },
      ],
      selection: {
        anchor: from - before.length,
        head: to - before.length,
      },
      scrollIntoView: true,
      userEvent: 'input',
    });
    view.focus();
    return true;
  }

  if (selected && isWrappedInside(selected, before, after)) {
    const inner = selected.slice(before.length, selected.length - after.length);
    view.dispatch({
      changes: { from, to, insert: inner },
      selection: { anchor: from, head: from + inner.length },
      scrollIntoView: true,
      userEvent: 'input',
    });
    view.focus();
    return true;
  }

  const content = selected || fallbackText;
  const insert = `${before}${content}${after}`;
  view.dispatch({
    changes: { from, to, insert },
    selection: {
      anchor: from + before.length,
      head: from + before.length + content.length,
    },
    scrollIntoView: true,
    userEvent: 'input',
  });
  view.focus();
  return true;
}

const editorShortcutsKeymap = keymap.of([
  // Deletion shortcuts (macOS Cmd+Delete / Cmd+Fn+Delete / Opt+Delete, plus Shift variants & cross-platform Meta support)
  {
    key: 'Cmd-Backspace',
    run: deleteLineBoundaryBackward,
    shift: deleteLineBoundaryBackward,
    preventDefault: true,
  },
  {
    key: 'Cmd-Delete',
    run: deleteLineBoundaryForward,
    shift: deleteLineBoundaryForward,
    preventDefault: true,
  },
  {
    key: 'Alt-Backspace',
    run: deleteGroupBackward,
    shift: deleteGroupBackward,
    preventDefault: true,
  },
  {
    key: 'Alt-Delete',
    run: deleteGroupForward,
    shift: deleteGroupForward,
    preventDefault: true,
  },
  {
    key: 'Mod-Backspace',
    mac: 'Alt-Backspace',
    run: deleteGroupBackward,
    shift: deleteGroupBackward,
    preventDefault: true,
  },
  {
    key: 'Mod-Delete',
    mac: 'Alt-Delete',
    run: deleteGroupForward,
    shift: deleteGroupForward,
    preventDefault: true,
  },
  {
    key: 'Shift-Delete',
    run: deleteCharForward,
    preventDefault: true,
  },
  // macOS Cmd+Arrow navigation & selection (works on both macOS and Meta-key keyboards)
  {
    key: 'Cmd-ArrowLeft',
    run: cursorLineBoundaryLeft,
    shift: selectLineBoundaryLeft,
    preventDefault: true,
  },
  {
    key: 'Cmd-ArrowRight',
    run: cursorLineBoundaryRight,
    shift: selectLineBoundaryRight,
    preventDefault: true,
  },
  {
    key: 'Cmd-ArrowUp',
    run: cursorDocStart,
    shift: selectDocStart,
    preventDefault: true,
  },
  {
    key: 'Cmd-ArrowDown',
    run: cursorDocEnd,
    shift: selectDocEnd,
    preventDefault: true,
  },
  // Core editing shortcuts with Meta/Cmd on all platforms (plus Ctrl+Shift+Z redo on Windows)
  { key: 'Cmd-a', run: selectAll, preventDefault: true },
  { key: 'Cmd-z', run: undo, preventDefault: true },
  { key: 'Cmd-Shift-z', run: redo, preventDefault: true },
  { key: 'Mod-Shift-z', run: redo, preventDefault: true },
  { key: 'Cmd-f', run: openSearchPanel, preventDefault: true },
  { key: 'Cmd-Shift-k', run: deleteLine, preventDefault: true },
]);

const mountedExtensions = new Compartment();
const editorCache = new Map<string, {
  state: EditorState;
  scrollTop: number;
  editorScrollTop: number;
}>();
const MAX_CACHED_EDITORS = 12;

function syncExternalBody(state: EditorState, body: string): TransactionSpec | null {
  const current = state.doc.toString();
  if (current === body) return null;
  const nextDoc = state.toText(body);
  const next = nextDoc.toString();
  if (current === next) return null;

  // Keep unchanged text out of the transaction so history can map through the edit.
  let from = 0;
  let to = current.length;
  let end = next.length;
  while (from < to && from < end && current[from] === next[from]) from++;
  while (to > from && end > from && current[to - 1] === next[end - 1]) {
    to--;
    end--;
  }
  const changes = state.changes({ from, to, insert: nextDoc.slice(from, end) });
  return {
    changes,
    selection: state.selection.map(changes, 1),
    annotations: [Transaction.addToHistory.of(false), isolateHistory.of('full')],
  };
}

export const ReviseEditor = React.forwardRef<ReviseEditorHandle, ReviseEditorProps>(
  function ReviseEditor(
    {
      documentId,
      body,
      bibliographyStyle,
      bibEntries,
      assets,
      fontSizePx,
      rawMode,
      onChangeBody,
      onDropImageFile,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLDivElement | null>(null);
    const mountRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const mountedDocumentRef = useRef<string | null>(null);
    const previewContextRef = useRef<LivePreviewContext | null>(null);
    const bibRef = useRef<BibEntry[]>(bibEntries);
    const onChangeBodyRef = useRef(onChangeBody);
    const onDropImageRef = useRef(onDropImageFile);
    const isExternalSyncRef = useRef(false);

    useLayoutEffect(() => {
      bibRef.current = bibEntries;
      onChangeBodyRef.current = onChangeBody;
      onDropImageRef.current = onDropImageFile;
    }, [bibEntries, onChangeBody, onDropImageFile]);

    const bibMap = useMemo(() => new Map(bibEntries.map((b) => [b.key, b])), [bibEntries]);
    const assetMap = useMemo(
      () => new Map(assets.filter((a) => a.documentId === documentId).map((a) => [a.filename, a])),
      [assets, documentId],
    );
    const previewContext = useMemo(
      () => ({ bibMap, bibliographyStyle, assets: assetMap, rawMode }),
      [bibMap, bibliographyStyle, assetMap, rawMode],
    );

    const wrapSelectionCmd = (before: string, after: string, fallbackText = '') => {
      const view = viewRef.current;
      if (!view) return;
      toggleWrapSelection(view, before, after, fallbackText);
    };

    const insertSnippetCmd = (snippet: string, cursorOffset?: number) => {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const anchor =
        cursorOffset !== undefined ? from + cursorOffset : from + snippet.length;
      view.dispatch({
        changes: { from, to, insert: snippet },
        selection: { anchor },
        scrollIntoView: true,
        userEvent: 'input',
      });
      view.focus();
    };

    useImperativeHandle(ref, () => ({
      focus: () => viewRef.current?.focus(),
      insertSnippet: insertSnippetCmd,
      wrapSelection: wrapSelectionCmd,
      undo: () => {
        const view = viewRef.current;
        if (!view) return false;
        const ok = undo(view);
        view.focus();
        return ok;
      },
      redo: () => {
        const view = viewRef.current;
        if (!view) return false;
        const ok = redo(view);
        view.focus();
        return ok;
      },
      selectAll: () => {
        const view = viewRef.current;
        if (!view) return false;
        const ok = selectAll(view);
        view.focus();
        return ok;
      },
      openSearch: () => {
        const view = viewRef.current;
        if (!view) return false;
        return openSearchPanel(view);
      },
    }));

    useLayoutEffect(() => {
      const parent = mountRef.current;
      const canvas = canvasRef.current;
      if (!parent || !canvas) return;
      const pendingImages = new Set<{ from: number; to: number }>();

      async function insertImages(
        files: File[], view: EditorView, source: 'paste' | 'drop', from: number, to = from,
      ) {
        const target = { from, to };
        const startedInDocument = mountedDocumentRef.current;
        const upload = onDropImageRef.current;
        const isCurrent = () => pendingImages.has(target) && viewRef.current === view &&
          mountedDocumentRef.current === startedInDocument;
        pendingImages.add(target);
        try {
          const snippets: string[] = [];
          for (const file of files) {
            let filename: string | null = null;
            try {
              filename = await upload(file);
            } catch {
              // The other files in the batch can still be inserted.
            }
            if (!isCurrent()) return;
            if (!filename) continue;
            const slug = filename
              .replace(/^figures\//, '')
              .replace(/\.[^.]+$/, '')
              .replace(/[^a-z0-9-]/gi, '-');
            snippets.push(`![Figure caption](${filename}){#fig:${slug} width=85%}`);
          }
          if (!snippets.length) return;
          pendingImages.delete(target);
          const insert = `\n${snippets.join('\n')}\n`;
          const selection = view.state.selection.main;
          const stillSelected = selection.from === target.from && selection.to === target.to;
          view.dispatch({
            changes: { ...target, insert },
            selection: stillSelected ? { anchor: target.from + insert.length } : undefined,
            userEvent: `input.${source}`,
          });
        } finally {
          pendingImages.delete(target);
        }
      }

      const toggleBold = (view: EditorView) => toggleWrapSelection(view, '**', '**', 'bold');
      const toggleItalic = (view: EditorView) => toggleWrapSelection(view, '*', '*', 'emphasis');
      const toggleStrike = (view: EditorView) => toggleWrapSelection(view, '~~', '~~', 'strikethrough');
      const toggleCode = (view: EditorView) => toggleWrapSelection(view, '`', '`', 'code');
      const toggleInlineMath = (view: EditorView) => toggleWrapSelection(view, '$', '$', 'x');
      const insertDisplayMath = () => {
        insertSnippetCmd('\n$$\n\n$$\n', 4);
        return true;
      };

      const formatKeymap = keymap.of([
        { key: 'Mod-b', run: toggleBold, preventDefault: true },
        { key: 'Cmd-b', run: toggleBold, preventDefault: true },
        { key: 'Mod-i', run: toggleItalic, preventDefault: true },
        { key: 'Cmd-i', run: toggleItalic, preventDefault: true },
        { key: 'Mod-Shift-x', run: toggleStrike, preventDefault: true },
        { key: 'Cmd-Shift-x', run: toggleStrike, preventDefault: true },
        { key: 'Mod-Shift-e', run: toggleCode, preventDefault: true },
        { key: 'Cmd-Shift-e', run: toggleCode, preventDefault: true },
        { key: 'Mod-m', run: toggleInlineMath, preventDefault: true },
        { key: 'Cmd-m', run: toggleInlineMath, preventDefault: true },
        { key: 'Mod-Shift-m', run: insertDisplayMath, preventDefault: true },
        { key: 'Cmd-Shift-m', run: insertDisplayMath, preventDefault: true },
      ]);

      const extensions = [
        createAcademicAutocomplete(() => bibRef.current),
        formatKeymap,
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          if (isExternalSyncRef.current) {
            pendingImages.clear();
            return;
          }
          for (const target of pendingImages) {
            const from = update.changes.mapPos(target.from, 1);
            const to = update.changes.mapPos(target.to, -1);
            target.from = from;
            target.to = Math.max(from, to);
          }
          onChangeBodyRef.current(update.state.doc.toString());
        }),
        EditorView.domEventHandlers({
          paste: (event, view) => {
            const files: File[] = [];
            for (const item of Array.from(event.clipboardData?.items ?? [])) {
              if (!item.type.startsWith('image/')) continue;
              const file = item.getAsFile();
              if (file) files.push(file);
            }
            if (!files.length) return false;
            const { from, to } = view.state.selection.main;
            void insertImages(files, view, 'paste', from, to);
            return true;
          },
          drop: (event, view) => {
            const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
            if (!files.length) return false;
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
            void insertImages(files, view, 'drop', position ?? view.state.selection.main.head);
            return true;
          },
        }),
      ];

      const cached = editorCache.get(documentId);
      editorCache.delete(documentId);
      let state: EditorState;
      if (cached) {
        state = cached.state.update({
          ...syncExternalBody(cached.state, body),
          effects: [mountedExtensions.reconfigure(extensions), setLivePreviewContext.of(previewContext)],
        }).state;
      } else {
        state = EditorState.create({
          doc: body,
          extensions: [
            highlightSpecialChars(),
            history(),
            drawSelection(),
            dropCursor(),
            EditorView.lineWrapping,
            highlightSelectionMatches(),
            markdown(),
            reviseEditorTheme,
            reviseHighlightStyle,
            createLivePreviewExtension(previewContext),
            mountedExtensions.of(extensions),
            editorShortcutsKeymap,
            keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
            placeholder('# Title\n\nStart writing with $math$, $$equations$$, and [@citations]…'),
          ],
        });
      }

      const view = new EditorView({ state, parent });
      viewRef.current = view;
      mountedDocumentRef.current = documentId;
      previewContextRef.current = previewContext;
      canvas.scrollTop = cached?.scrollTop ?? 0;
      view.scrollDOM.scrollTop = cached?.editorScrollTop ?? 0;

      return () => {
        viewRef.current = null;
        mountedDocumentRef.current = null;
        previewContextRef.current = null;
        pendingImages.clear();
        editorCache.set(documentId, {
          state: view.state.update({ effects: mountedExtensions.reconfigure([]) }).state,
          scrollTop: canvas.scrollTop,
          editorScrollTop: view.scrollDOM.scrollTop,
        });
        if (editorCache.size > MAX_CACHED_EDITORS) {
          const oldestDocument = editorCache.keys().next().value;
          if (oldestDocument !== undefined) editorCache.delete(oldestDocument);
        }
        view.destroy();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [documentId]);

    useLayoutEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const sync = syncExternalBody(view.state, body);
      const contextChanged = previewContextRef.current !== previewContext;
      if (!sync && !contextChanged) return;
      isExternalSyncRef.current = sync !== null;
      try {
        view.dispatch({
          ...sync,
          effects: contextChanged ? setLivePreviewContext.of(previewContext) : undefined,
        });
        previewContextRef.current = previewContext;
      } finally {
        isExternalSyncRef.current = false;
      }
    }, [body, documentId, previewContext]);

    return (
      <div
        ref={canvasRef}
        className="revise-zen-canvas"
        style={{ ['--editor-font-size' as string]: `${fontSizePx}px` }}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target === e.currentTarget || target.classList.contains('revise-zen-column')) {
            viewRef.current?.focus();
          }
        }}
      >
        <div className="revise-zen-column">
          <div ref={mountRef} className="revise-codemirror-host" />
        </div>
      </div>
    );
  },
);
