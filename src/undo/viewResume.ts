import type { Node as PMNode } from 'prosemirror-model';
import type { HistoryStep } from '../files/docHistory';

export type ViewKind = 'live' | 'code';

/**
 * What a view leaves behind when a Code <-> Live switch tears it down: its
 * editor state, history included, and the facts needed to tell whether coming
 * straight back can carry on from it instead of starting from scratch.
 */
export interface LeftView<S> {
  kind: ViewKind;
  /** The editor's own state at teardown (ProseMirror or CodeMirror). */
  state: S;
  /** The text this view session started from. */
  startText: string;
  /** The document's text once this view had flushed. */
  endText: string;
  epoch: number;
  restoreGen: number;
  /** The whole-view step that ending this session recorded, if any. */
  step: HistoryStep | null;
  /** Live view's write-back baseline, which its dirty marks are relative to. */
  live?: { baselineText: string; baselineDoc: PMNode | null; dirty: Set<string> };
}

/**
 * Coming back to the view that was left can carry on from it only if nothing
 * happened in between: same text, no reload (epoch), and no whole-view undo
 * or redo (restoreGen), which rewrites the history even when the text comes
 * back the same.
 */
export function canResume<S>(
  left: LeftView<S> | null,
  entering: ViewKind,
  now: { text: string; epoch: number; restoreGen: number },
): left is LeftView<S> {
  return left !== null
    && left.kind === entering
    && left.endText === now.text
    && left.epoch === now.epoch
    && left.restoreGen === now.restoreGen;
}
