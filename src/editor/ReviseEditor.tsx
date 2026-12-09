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
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import type { BibEntry, LocalAsset } from '../types/document';
import { createAcademicAutocomplete } from './latexAutocomplete';
import { reviseEditorTheme, reviseHighlightStyle } from './editorTheme';
import { createLivePreviewExtension, setLivePreviewContext, type LivePreviewContext } from './livePreviewPlugin';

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
