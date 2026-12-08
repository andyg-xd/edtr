import { useEffect, useRef } from 'react';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, type Command } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import { history, undo, redo } from 'prosemirror-history';
import { baseKeymap } from 'prosemirror-commands';
import { liveSchema } from './liveSchema';
import { dirtyTrackingPlugin, getDirtyBlockIds } from './dirtyTracking';
import { toggleStrong, toggleEm } from '../commands/markdownInlineCommands';
import { blockIdentityPlugin } from './blockIdentity';
import { splitCommand, softBreakCommand } from '../commands/markdownStructureCommands';
import { goToNextCell, arrowVertical } from '../commands/markdownTableCommands';
import { writeImageIntoAssets, resolveImageDisplaySrc } from '../files/imageAssets';
import { insertImage, canInsertImage } from '../commands/markdownInlineCommands';
import { findDecorationsPlugin } from '../find/pmSurface';
import { focusDimPlugin } from '../writingmodes/pmFocus';
import { linkClickPlugin, type LinkHandlers } from '../links/linkClickPlugin';
import { pmHistoryEdgePlugin } from '../undo/pmHistoryEdge';
import { codeWrapPlugin } from '../codewrap/codeWrapPlugin';
import { codeBlockView } from '../codewrap/codeBlockView';
import { taskItemView } from './taskItemView';
import { toggleTaskAtCaret } from '../commands/markdownTaskCommands';
import type { HistoryEdge } from '../undo/historyEdge';

interface LiveViewProps {
  doc: PMNode;
  /**
   * Whether the editor is editable. Mount-only — changing this prop after mount
   * has no effect. To toggle editability, remount via a new React `key`.
   */
  editable?: boolean;
  onEdit?: (doc: PMNode, dirtyIds: Set<string>) => void;
  /** Reports the EditorView on mount, and null on unmount. */
  onViewReady?: (view: EditorView | null) => void;
  /** Fires on every transaction (incl. selection-only) so a ribbon can re-render. */
  onStateChange?: (view: EditorView) => void;
  /** Called by ⌘K so the consumer can open the link popover. */
  onLinkShortcut?: () => void;
  /** ⌘-click on a link, with its address as written in the document. */
  onLinkOpen?: (href: string) => void;
  /** The link under the pointer, or null once it leaves every link. */
  onLinkHover?: (href: string | null) => void;
  /** Whether a ⌘-click would really open `href`, so the hand shows only then. */
  canOpenLink?: (href: string) => boolean;
  /** Asked when the editor's own undo history is used up — see `HistoryEdge`. */
  onHistoryEdge?: HistoryEdge;
  /** Absolute path of the document being edited; enables pasted-image insertion into <doc>.assets/. */
  docPath?: string | null;
  /** Surface a non-destructive error to the consumer (e.g. a pasted-image write failure). */
  onError?: (msg: string) => void;
  /**
   * Carry on from an earlier editor's state instead of building one from `doc`
   * (which is then ignored): its undo history and dirty marks come with it, its
   * plugins are replaced by this mount's. Mount-only, like `doc`.
   */
  resumeFrom?: EditorState;
  /** Hands over the editor's final state as it is torn down, so it can be resumed. */
  onLeave?: (state: EditorState) => void;
  /** Document-only zoom (1 = actual size); the stylesheet zooms `.ProseMirror` by it. */
  zoom?: number;
}

export function LiveView({
  doc,
  editable = true,
  onEdit,
  onViewReady,
  onStateChange,
  onLinkShortcut,
  onLinkOpen,
  onLinkHover,
  canOpenLink,
  onHistoryEdge,
  docPath = null,
  onError,
  resumeFrom,
  onLeave,
  zoom = 1,
}: LiveViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  const onViewReadyRef = useRef(onViewReady);
  onViewReadyRef.current = onViewReady;
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;
  const onLinkShortcutRef = useRef(onLinkShortcut);
  onLinkShortcutRef.current = onLinkShortcut;
  const linkHandlers = useRef<LinkHandlers>({ onOpen: () => {}, onHover: () => {} });
  linkHandlers.current = { onOpen: (h) => onLinkOpen?.(h), onHover: (h) => onLinkHover?.(h), canOpen: canOpenLink };
  const historyEdgeRef = useRef(onHistoryEdge);
  historyEdgeRef.current = onHistoryEdge;

  useEffect(() => {
    if (!host.current) return;
    const linkShortcut: Command = () => { onLinkShortcutRef.current?.(); return true; };
    const plugins = editable
      ? [
          // Ahead of history() and the ⌘Z keymap, so it sees ⌘Z first.
          pmHistoryEdgePlugin(() => historyEdgeRef.current),
          history(),
          keymap({ Enter: splitCommand, 'Shift-Enter': softBreakCommand }),
          keymap({ Tab: goToNextCell(1), 'Shift-Tab': goToNextCell(-1) }),
          keymap({ ArrowUp: arrowVertical('up'), ArrowDown: arrowVertical('down') }),
          keymap({
            'Mod-b': toggleStrong,
            'Mod-i': toggleEm,
            'Mod-k': linkShortcut,
            'Mod-Enter': toggleTaskAtCaret,
            'Mod-z': undo,
            'Mod-y': redo,
            'Shift-Mod-z': redo,
          }),
          keymap(baseKeymap),
          blockIdentityPlugin(),
          dirtyTrackingPlugin(),
          // Find highlighting. Decoration only — it cannot change the document.
          findDecorationsPlugin(),
          // Focus-mode dimming. Also decoration only (6c-ii).
          focusDimPlugin(),
          // ⌘-click follows a link. Changes nothing in the document.
          linkClickPlugin(() => linkHandlers.current),
          // Per-block code wrapping. Display only — never a document step.
          codeWrapPlugin(),
        ]
      // Find, focus mode, links and code wrapping must work in a read-only
      // view too, so their plugins are present here as well: an empty list
      // means no decorations and no link following at all.
      : [findDecorationsPlugin(), focusDimPlugin(), linkClickPlugin(() => linkHandlers.current), codeWrapPlugin()];
    const view = new EditorView(host.current, {
      // `reconfigure` keeps every plugin field whose key both configurations
      // share, which is how history and the dirty marks survive.
      state: resumeFrom ? resumeFrom.reconfigure({ plugins }) : EditorState.create({ doc, schema: liveSchema, plugins }),
      editable: () => editable,
      nodeViews: { codeBlock: codeBlockView, listItem: taskItemView },
      handlePaste: (view, event) => {
        if (!docPath) return false;
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            if (!canInsertImage(view.state)) {
              onError?.("Can't insert an image here. Put the cursor in regular text, not in a code block.");
              return true; // consume: we handled it by rejecting; don't paste binary as text
            }
            const ext = (item.type.split('/')[1] || 'png').split('+')[0]; // image/svg+xml -> svg
            file.arrayBuffer()
              .then((buf) => writeImageIntoAssets(docPath, Array.from(new Uint8Array(buf)), ext))
              .then((rel) => {
                if (view.isDestroyed) return; // Live view was torn down mid-write — don't touch a destroyed view
                const display = resolveImageDisplaySrc(rel, docPath);
                insertImage(rel, null, null, display)(view.state, view.dispatch);
              })
              .catch((err) => {
                onError?.(`Edtr couldn't paste that image. ${String(err)}`);
              });
            return true; // consume the paste (image handled asynchronously)
          }
        }
        return false; // not an image → default paste
      },
      dispatchTransaction(tr) {
        const next = view.state.apply(tr);
        view.updateState(next);
        if (tr.docChanged && onEditRef.current) {
          onEditRef.current(next.doc, getDirtyBlockIds(next));
        }
        onStateChangeRef.current?.(view);
      },
    });
    onViewReadyRef.current?.(view);
    return () => {
      onLeave?.(view.state);
      onViewReadyRef.current?.(null);
      view.destroy();
    };
    // Mount once per doc; the parent supplies a fresh key when the doc changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div ref={host} className="live-view" style={{ ['--edtr-doc-zoom' as string]: String(zoom) }} />;
}
