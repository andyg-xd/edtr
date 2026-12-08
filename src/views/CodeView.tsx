import { useEffect, useRef } from 'react';
import { EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  buildCodeViewExtensions, themeCompartment, themeExtensionFor, wrapCompartment, wrapExtensionFor, zoomCompartment, zoomExtensionFor,
} from './codeViewExtensions';
import type { EditorFormat } from '../files/fileTypes';
import type { EffectiveTheme } from '../settings/theme';
import { codeLinkExtension } from '../links/codeLinks';
import type { LinkHandlers } from '../links/linkPointer';
import { codeHistoryEdge } from '../undo/codeHistoryEdge';
import type { HistoryEdge } from '../undo/historyEdge';

interface CodeViewProps {
  initialText: string;
  /**
   * Carry on from an earlier editor's state instead of building one from
   * `initialText` (which is then ignored): its undo history comes with it, its
   * extensions are replaced by this mount's. Mount-only.
   */
  resumeFrom?: EditorState;
  /** Hands over the editor's final state as it is torn down, so it can be resumed. */
  onLeave?: (state: EditorState) => void;
  format: EditorFormat;
  effectiveTheme: EffectiveTheme;
  /** Soft-wrap long lines. Display only; defaults to the app default (on). */
  wrapLines?: boolean;
  /** Document-only zoom: the text size relative to normal (1). Display only. */
  zoom?: number;
  onChange: (text: string) => void;
  /**
   * Fires with the caret's 1-based line/column on mount, and again after every
   * transaction that moves the caret or changes the doc (status bar, 6d-ii).
   */
  onCursorChange?: (line: number, column: number) => void;
  /** Reports the EditorView on mount, and null on unmount — lets the parent drive find. */
  onViewReady?: (view: EditorView | null) => void;
  /** ⌘-click on a link, with its address as written in the text. */
  onLinkOpen?: (href: string) => void;
  /** The link under the pointer, or null once it leaves every link. */
  onLinkHover?: (href: string | null) => void;
  /** Whether a ⌘-click would really open `href`, so the hand shows only then. */
  canOpenLink?: (href: string) => boolean;
  /** Asked when the editor's own undo history is used up — see `HistoryEdge`. */
  onHistoryEdge?: HistoryEdge;
}

/**
 * Mounts a CodeMirror EditorView once. The editor is uncontrolled after mount
 * (CodeMirror owns the buffer); the parent remounts via `key` when the file
 * changes. Edits are pushed up through `onChange`. The theme is swapped in
 * place via themeCompartment.reconfigure when `effectiveTheme` changes — no
 * remount, so cursor/selection/history survive a theme toggle.
 */
export function CodeView({
  initialText, format, effectiveTheme, wrapLines = true, zoom = 1, onChange, onCursorChange, onViewReady, onLinkOpen, onLinkHover, canOpenLink, onHistoryEdge,
  resumeFrom, onLeave,
}: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;
  const onViewReadyRef = useRef(onViewReady);
  onViewReadyRef.current = onViewReady;
  const linkHandlers = useRef<LinkHandlers>({ onOpen: () => {}, onHover: () => {} });
  linkHandlers.current = { onOpen: (h) => onLinkOpen?.(h), onHover: (h) => onLinkHover?.(h), canOpen: canOpenLink };
  const historyEdgeRef = useRef(onHistoryEdge);
  historyEdgeRef.current = onHistoryEdge;
  // Read the latest theme inside the mount-once effect without re-running it.
  const themeRef = useRef(effectiveTheme);
  themeRef.current = effectiveTheme;
  const wrapRef = useRef(wrapLines);
  wrapRef.current = wrapLines;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    if (!host.current) return;
    const reportCursor = (state: EditorState) => {
      if (!onCursorChangeRef.current) return;
      const pos = state.selection.main.head;
      const line = state.doc.lineAt(pos);
      onCursorChangeRef.current(line.number, pos - line.from + 1);
    };
    const extensions = [
      ...buildCodeViewExtensions(format, themeRef.current, wrapRef.current, zoomRef.current),
      // ⌘-click follows a link; everywhere else it still adds a cursor.
      codeLinkExtension(() => linkHandlers.current),
      // ⌘Z past the start of this view steps back across a view switch.
      codeHistoryEdge(() => historyEdgeRef.current),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) onChangeRef.current(u.state.doc.toString());
        if (u.docChanged || u.selectionSet) reportCursor(u.state);
      }),
    ];
    // A root reconfigure keeps state fields (history) but also what the
    // compartments held. The effects below would correct theme and wrap, but
    // only after the first paint; setting them here avoids a stale frame.
    const state = resumeFrom
      ? resumeFrom.update({ effects: [
          StateEffect.reconfigure.of(extensions),
          themeCompartment.reconfigure(themeExtensionFor(themeRef.current)),
          wrapCompartment.reconfigure(wrapExtensionFor(wrapRef.current)),
          zoomCompartment.reconfigure(zoomExtensionFor(zoomRef.current)),
        ] }).state
      : EditorState.create({ doc: initialText, extensions });
    const view = new EditorView({ parent: host.current, state });
    viewRef.current = view;
    reportCursor(view.state); // initial caret position (Ln 1, Col 1 on a fresh doc)
    onViewReadyRef.current?.(view);
    return () => {
      onLeave?.(view.state);
      onViewReadyRef.current?.(null);
      view.destroy();
      viewRef.current = null;
    };
    // Mount once per file; the parent supplies a fresh `key` per opened file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Swap the theme in place when it changes (no remount).
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartment.reconfigure(themeExtensionFor(effectiveTheme)),
    });
  }, [effectiveTheme]);

  // Swap wrapping in place when it changes (no remount).
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: wrapCompartment.reconfigure(wrapExtensionFor(wrapLines)),
    });
  }, [wrapLines]);

  // Swap the zoom in place when it changes (no remount).
  useEffect(() => {
    viewRef.current?.dispatch({ effects: zoomCompartment.reconfigure(zoomExtensionFor(zoom)) });
  }, [zoom]);

  return <div ref={host} className="code-view" />;
}
