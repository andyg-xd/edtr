import type { Command } from 'prosemirror-state';
import { closeHistory } from 'prosemirror-history';

/** Flip the task item whose node starts at `pos`; false for a plain item. */
export function toggleTaskAt(pos: number): Command {
  return (state, dispatch) => {
    const node = state.doc.nodeAt(pos);
    if (!node || node.type.name !== 'listItem' || node.attrs.checked === null) return false;
    // Its own undo step: history would otherwise merge quick ticks on neighbouring items.
    dispatch?.(closeHistory(state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: !node.attrs.checked })));
    return true;
  };
}

/** Flip the innermost list item around the caret, if it is a task item. */
export const toggleTaskAtCaret: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return false;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'listItem') return toggleTaskAt($from.before(d))(state, dispatch);
  }
  return false;
};
