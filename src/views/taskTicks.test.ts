import { describe, it, expect } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { liveSchema } from './liveSchema';
import { buildLiveDoc } from './liveModel';
import { diffTicks, rewriteTicks } from './taskTicks';

function firstBlock(src: string): { state: EditorState; block: PMNode } {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  const state = EditorState.create({ doc: r.doc, schema: liveSchema });
  return { state, block: r.doc.firstChild! };
}

/** Set `checked` on the nth listItem (pre-order, all list items) and return the new first block. */
function withChecked(src: string, nth: number, checked: boolean | null, text?: [string, string]): { base: PMNode; next: PMNode } {
  const { state, block: base } = firstBlock(src);
  let tr = state.tr;
  let i = 0;
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'listItem') {
      if (i === nth) tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked });
      i++;
    }
  });
  if (text) {
    let at = -1;
    tr.doc.descendants((node, pos) => {
      if (at < 0 && node.isText && node.text === text[0]) at = pos;
    });
    tr = tr.insertText(text[1], at, at + text[0].length);
  }
  return { base, next: tr.doc.firstChild! };
}

describe('diffTicks', () => {
  it('returns the new checked values when only a tick changed', () => {
    const { base, next } = withChecked('- [ ] a\n- [x] b\n', 0, true);
    expect(diffTicks(base, next)).toEqual([true, true]);
  });

  it('returns null when text changed as well', () => {
    const { base, next } = withChecked('- [ ] a\n- [x] b\n', 0, true, ['a', 'ab']);
    expect(diffTicks(base, next)).toBeNull();
  });

  it('returns null when an item changes between plain and task', () => {
    const { base, next } = withChecked('- a\n', 0, false);
    expect(diffTicks(base, next)).toBeNull();
  });

  it('walks nested items in pre-order', () => {
    const { base, next } = withChecked('- [ ] p\n  - [ ] c\n- [ ] q\n', 1, true);
    expect(diffTicks(base, next)).toEqual([false, true, false]);
  });
});

describe('rewriteTicks', () => {
  it('swaps only the marker bracket, not a bracket in the text', () => {
    expect(rewriteTicks('- [ ] check that [x] renders\n', [true])).toBe('- [x] check that [x] renders\n');
  });

  it('unticks an uppercase X to a space', () => {
    expect(rewriteTicks('+ [X] done\n', [false])).toBe('+ [ ] done\n');
  });

  it('leaves a still-checked X as X', () => {
    expect(rewriteTicks('- [X] a\n- [ ] b\n', [true, true])).toBe('- [X] a\n- [x] b\n');
  });

  it('ignores task-like lines inside a fenced code block', () => {
    const src = '- [ ] has code\n\n  ```\n  - [ ] not a task\n  ```\n';
    expect(rewriteTicks(src, [true])).toBe(src.replace('- [ ] has', '- [x] has'));
  });

  it('handles a task list inside a blockquote', () => {
    expect(rewriteTicks('> - [ ] quoted\n', [true])).toBe('> - [x] quoted\n');
  });

  it('returns null when the count of task items does not match', () => {
    expect(rewriteTicks('- [ ] a\n', [true, false])).toBeNull();
  });
});
