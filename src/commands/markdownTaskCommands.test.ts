import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection, type Command } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../views/liveSchema';
import { buildLiveDoc } from '../views/liveModel';
import { toggleTaskAt, toggleTaskAtCaret } from './markdownTaskCommands';

function stateOf(src: string, withHistory = false): EditorState {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return EditorState.create({
    doc: r.doc, schema: liveSchema, plugins: withHistory ? [history()] : [],
  });
}
function run(s: EditorState, cmd: Command): { ok: boolean; state: EditorState; dispatched: number } {
  let next = s;
  let dispatched = 0;
  const ok = cmd(s, (tr) => { dispatched++; next = s.apply(tr); });
  return { ok, state: next, dispatched };
}
/** Positions before each listItem, in document order. */
function itemPositions(doc: PMNode): number[] {
  const out: number[] = [];
  doc.descendants((n, pos) => { if (n.type.name === 'listItem') out.push(pos); });
  return out;
}
function checkedOf(doc: PMNode): Array<boolean | null> {
  const out: Array<boolean | null> = [];
  doc.descendants((n) => { if (n.type.name === 'listItem') out.push(n.attrs.checked); });
  return out;
}
function caretAfterText(s: EditorState, text: string, offset = 0): EditorState {
  let at = -1;
  s.doc.descendants((n, pos) => {
    if (at < 0 && n.isText && n.text!.includes(text)) at = pos + n.text!.indexOf(text) + offset;
  });
  if (at < 0) throw new Error('text not found: ' + text);
  return s.apply(s.tr.setSelection(TextSelection.create(s.doc, at)));
}

describe('toggleTaskAt', () => {
  it('flips an unticked item to ticked and back', () => {
    const s = stateOf('- [ ] a\n');
    const [pos] = itemPositions(s.doc);
    const first = run(s, toggleTaskAt(pos));
    expect(first.ok).toBe(true);
    expect(checkedOf(first.state.doc)).toEqual([true]);
    const second = run(first.state, toggleTaskAt(pos));
    expect(second.ok).toBe(true);
    expect(checkedOf(second.state.doc)).toEqual([false]);
  });
  it('returns false for a plain list item and dispatches nothing', () => {
    const s = stateOf('- plain\n');
    const [pos] = itemPositions(s.doc);
    const r = run(s, toggleTaskAt(pos));
    expect(r.ok).toBe(false);
    expect(r.dispatched).toBe(0);
  });
  it('leaves the selection where it was', () => {
    const s = caretAfterText(stateOf('- [ ] a\n\nother paragraph\n'), 'other', 3);
    const { from, to } = s.selection;
    const r = run(s, toggleTaskAt(itemPositions(s.doc)[0]));
    expect(r.ok).toBe(true);
    expect(r.state.selection.from).toBe(from);
    expect(r.state.selection.to).toBe(to);
  });
});

describe('toggleTaskAtCaret', () => {
  it('toggles the innermost task item', () => {
    const s = caretAfterText(stateOf('- [ ] parent\n  - [ ] child\n'), 'child', 2);
    const r = run(s, toggleTaskAtCaret);
    expect(r.ok).toBe(true);
    expect(checkedOf(r.state.doc)).toEqual([false, true]);
  });
  it('returns false outside any list item', () => {
    const s = caretAfterText(stateOf('just text\n'), 'just', 1);
    const r = run(s, toggleTaskAtCaret);
    expect(r.ok).toBe(false);
    expect(r.dispatched).toBe(0);
  });
  it('returns false inside a code block within a task item', () => {
    const s = caretAfterText(stateOf('- [ ] a\n\n  ```\n  code\n  ```\n'), 'code', 1);
    expect(s.selection.$from.parent.type.spec.code).toBe(true);
    const r = run(s, toggleTaskAtCaret);
    expect(r.ok).toBe(false);
    expect(r.dispatched).toBe(0);
  });
  it('returns false in a plain list item', () => {
    const s = caretAfterText(stateOf('- plain\n'), 'plain', 1);
    expect(run(s, toggleTaskAtCaret).ok).toBe(false);
  });
});

describe('undo', () => {
  it('one undo restores the previous checked value', () => {
    const s = stateOf('- [ ] a\n', true);
    const r = run(s, toggleTaskAt(itemPositions(s.doc)[0]));
    expect(checkedOf(r.state.doc)).toEqual([true]);
    const u = run(r.state, undo);
    expect(checkedOf(u.state.doc)).toEqual([false]);
    expect(u.state.doc.eq(s.doc)).toBe(true);
  });

  it('quick ticks on neighbouring items are separate undo steps', () => {
    // prosemirror-history groups adjacent changes made within 500 ms.
    let s = stateOf('- [ ] a\n- [ ] b\n- [ ] c\n', true);
    s = run(s, toggleTaskAt(itemPositions(s.doc)[0])).state;
    s = run(s, toggleTaskAt(itemPositions(s.doc)[1])).state;
    expect(checkedOf(s.doc)).toEqual([true, true, false]);
    const u = run(s, undo);
    expect(checkedOf(u.state.doc)).toEqual([true, false, false]);
  });
});
