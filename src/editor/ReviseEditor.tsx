import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { Compartment, EditorSelection, EditorState, Transaction } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  placeholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import type { BibEntry, LocalAsset } from '../types/document';
import { createAcademicAutocomplete } from './latexAutocomplete';
import { reviseEditorTheme, reviseHighlightStyle } from './editorTheme';
import { createLivePreviewExtension, setLivePreviewContext } from './livePreviewPlugin';

export interface ReviseEditorHandle {
  focus: () => void;
  insertSnippet: (snippet: string, cursorOffset?: number) => void;
  wrapSelection: (before: string, after: string, fallbackText?: string) => void;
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

const mountedExtensions = new Compartment();
const editorCache = new Map<string, {
  state: EditorState;
  scrollTop: number;
  editorScrollTop: number;
}>();
const MAX_CACHED_EDITORS = 12;

function syncExternalBody(state: EditorState, body: string) {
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
  const clamp = (position: number) => Math.min(position, nextDoc.length);
  return state.update({
    changes: { from, to, insert: nextDoc.slice(from, end) },
    selection: EditorSelection.create(
      state.selection.ranges.map(({ anchor, head }) => EditorSelection.range(clamp(anchor), clamp(head))),
      state.selection.mainIndex,
    ),
    annotations: [Transaction.addToHistory.of(false), isolateHistory.of('full')],
  });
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

    const wrapSelectionCmd = (before: string, after: string, fallbackText = '') => {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      const selected = view.state.sliceDoc(from, to) || fallbackText;
      const insert = `${before}${selected}${after}`;
      view.dispatch({
        changes: { from, to, insert },
        selection: {
          anchor: from + before.length,
          head: from + before.length + selected.length,
        },
      });
      view.focus();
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
      });
      view.focus();
    };

    useImperativeHandle(ref, () => ({
      focus: () => viewRef.current?.focus(),
      insertSnippet: insertSnippetCmd,
      wrapSelection: wrapSelectionCmd,
    }));

    useLayoutEffect(() => {
      const parent = mountRef.current;
      const canvas = canvasRef.current;
      if (!parent || !canvas) return;
      const pendingImages = new Set<{ from: number; to: number }>();

      async function insertImage(
        file: File, view: EditorView, source: 'paste' | 'drop', from: number, to = from,
      ) {
        const target = { from, to };
        const startedInDocument = mountedDocumentRef.current;
        pendingImages.add(target);
        try {
          const filename = await onDropImageRef.current(file);
          if (!filename || viewRef.current !== view || mountedDocumentRef.current !== startedInDocument) {
            return;
          }
          pendingImages.delete(target);
          const slug = filename
            .replace(/^figures\//, '')
            .replace(/\.[^.]+$/, '')
            .replace(/[^a-z0-9-]/gi, '-');
          const insert = `\n![Figure caption](${filename}){#fig:${slug} width=85%}\n`;
          const selection = view.state.selection.main;
          const stillSelected = selection.from === target.from && selection.to === target.to;
          view.dispatch({
            changes: { ...target, insert },
            selection: stillSelected ? { anchor: target.from + insert.length } : undefined,
            userEvent: `input.${source}`,
          });
        } catch {
          // An attachment that failed to save has no filename to insert.
        } finally {
          pendingImages.delete(target);
        }
      }

      const formatKeymap = keymap.of([
        {
          key: 'Mod-b',
          run: () => {
            wrapSelectionCmd('**', '**', 'bold');
            return true;
          },
        },
        {
          key: 'Mod-i',
          run: () => {
            wrapSelectionCmd('*', '*', 'emphasis');
            return true;
          },
        },
        {
          key: 'Mod-m',
          run: () => {
            wrapSelectionCmd('$', '$', 'x');
            return true;
          },
        },
        {
          key: 'Mod-Shift-m',
          run: () => {
            insertSnippetCmd('\n$$\n\n$$\n', 4);
            return true;
          },
        },
      ]);

      const extensions = [
        createAcademicAutocomplete(() => bibRef.current),
        formatKeymap,
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          for (const target of pendingImages) {
            const from = update.changes.mapPos(target.from, 1);
            const to = update.changes.mapPos(target.to, -1);
            target.from = from;
            target.to = Math.max(from, to);
          }
          if (!isExternalSyncRef.current) {
            onChangeBodyRef.current(update.state.doc.toString());
          }
        }),
        EditorView.domEventHandlers({
          paste: (event, view) => {
            for (const item of Array.from(event.clipboardData?.items ?? [])) {
              if (!item.type.startsWith('image/')) continue;
              const file = item.getAsFile();
              if (!file) continue;
              const { from, to } = view.state.selection.main;
              void insertImage(file, view, 'paste', from, to);
              return true;
            }
            return false;
          },
          drop: (event, view) => {
            const file = Array.from(event.dataTransfer?.files ?? []).find((f) => f.type.startsWith('image/'));
            if (!file) return false;
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
            void insertImage(file, view, 'drop', position ?? view.state.selection.main.head);
            return true;
          },
        }),
      ];

      const context = { bibMap, bibliographyStyle, assets: assetMap, rawMode };
      const cached = editorCache.get(documentId);
      editorCache.delete(documentId);
      let state: EditorState;
      if (cached) {
        state = (syncExternalBody(cached.state, body)?.state ?? cached.state).update({
          effects: [mountedExtensions.reconfigure(extensions), setLivePreviewContext.of(context)],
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
            createLivePreviewExtension(context),
            mountedExtensions.of(extensions),
            keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
            placeholder('# Title\n\nStart writing with $math$, $$equations$$, and [@citations]…'),
          ],
        });
      }

      const view = new EditorView({ state, parent });
      viewRef.current = view;
      mountedDocumentRef.current = documentId;
      canvas.scrollTop = cached?.scrollTop ?? 0;
      view.scrollDOM.scrollTop = cached?.editorScrollTop ?? 0;

      return () => {
        viewRef.current = null;
        mountedDocumentRef.current = null;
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
      const transaction = syncExternalBody(view.state, body);
      if (!transaction) return;
      isExternalSyncRef.current = true;
      try {
        view.dispatch(transaction);
      } finally {
        isExternalSyncRef.current = false;
      }
    }, [body, documentId]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: setLivePreviewContext.of({
          bibMap,
          bibliographyStyle,
          assets: assetMap,
          rawMode,
        }),
      });
    }, [bibMap, bibliographyStyle, assetMap, rawMode]);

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
