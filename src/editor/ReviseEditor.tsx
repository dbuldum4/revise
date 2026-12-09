import React, { useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  placeholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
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
    const mountRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const bibRef = useRef<BibEntry[]>(bibEntries);
    const onChangeBodyRef = useRef(onChangeBody);
    const onDropImageRef = useRef(onDropImageFile);
    const isExternalSyncRef = useRef(false);

    bibRef.current = bibEntries;
    onChangeBodyRef.current = onChangeBody;
    onDropImageRef.current = onDropImageFile;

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

    useEffect(() => {
      if (!mountRef.current) return;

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

      const state = EditorState.create({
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
          createAcademicAutocomplete(() => bibRef.current),
          createLivePreviewExtension({
            bibMap,
            bibliographyStyle,
            assets: assetMap,
            rawMode,
          }),
          formatKeymap,
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
          placeholder('# Title\n\nStart writing with $math$, $$equations$$, and [@citations]…'),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !isExternalSyncRef.current) {
              onChangeBodyRef.current(update.state.doc.toString());
            }
          }),
          EditorView.domEventHandlers({
            paste: (event) => {
              const items = event.clipboardData?.items;
              if (!items) return false;
              for (const item of Array.from(items)) {
                if (item.type.startsWith('image/')) {
                  const file = item.getAsFile();
                  if (file) {
                    event.preventDefault();
                    void onDropImageRef.current(file).then((filename) => {
                      if (filename) {
                        const slug = filename
                          .replace(/^figures\//, '')
                          .replace(/\.[^.]+$/, '')
                          .replace(/[^a-z0-9-]/gi, '-');
                        insertSnippetCmd(`\n![Figure caption](${filename}){#fig:${slug} width=85%}\n`);
                      }
                    });
                    return true;
                  }
                }
              }
              return false;
            },
            drop: (event) => {
              const files = event.dataTransfer?.files;
              if (!files || files.length === 0) return false;
              const imgFile = Array.from(files).find((f) => f.type.startsWith('image/'));
              if (!imgFile) return false;
              event.preventDefault();
              void onDropImageRef.current(imgFile).then((filename) => {
                if (filename) {
                  const slug = filename
                    .replace(/^figures\//, '')
                    .replace(/\.[^.]+$/, '')
                    .replace(/[^a-z0-9-]/gi, '-');
                  insertSnippetCmd(`\n![Figure caption](${filename}){#fig:${slug} width=85%}\n`);
                }
              });
              return true;
            },
          }),
        ],
      });

      const view = new EditorView({
        state,
        parent: mountRef.current,
      });
      viewRef.current = view;

      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [documentId]);

    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const current = view.state.doc.toString();
      if (current !== body) {
        isExternalSyncRef.current = true;
        view.dispatch({
          changes: { from: 0, to: current.length, insert: body },
        });
        isExternalSyncRef.current = false;
      }
    }, [body]);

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
