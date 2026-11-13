import { describe, it, expect } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { liveSchema } from './liveSchema';
import { buildLiveDoc } from './liveModel';
import { diffTicks, rewriteTicks, ticksOnlyText } from './taskTicks';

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

  it('returns null at once for a block with no task items', () => {
    const { block } = firstBlock('just a paragraph\n');
    expect(diffTicks(block, block)).toBeNull();
    const { block: plainList } = firstBlock('- a\n- b\n');
    expect(diffTicks(plainList, plainList)).toBeNull();
  });

  it('walks nested items in pre-order', () => {
    const { base, next } = withChecked('- [ ] p\n  - [ ] c\n- [ ] q\n', 1, true);
    expect(diffTicks(base, next)).toEqual([false, true, false]);
  });
});

function mapDoc(base: PMNode, fn: (n: PMNode) => PMNode | null): PMNode {
  const walk = (n: PMNode): PMNode => {
    const replaced = fn(n);
    if (replaced) return replaced;
    if (n.isLeaf) return n;
    const kids: PMNode[] = [];
    n.forEach((c) => kids.push(walk(c)));
    return n.type.create(n.attrs, kids, n.marks);
  };
  return walk(base);
}

describe('diffTicks (not tick-only)', () => {
  const imageMarked = () => {
    const { block: base } = firstBlock('- [ ] see ![a](x.png)\n');
    const next = mapDoc(base, (n) =>
      n.type.name === 'image' ? n.mark([liveSchema.marks.link.create({ href: 'https://e.com' })]) : null,
    );
    return { base, next };
  };

  it('returns null when a mark is added to an image inside a task item', () => {
    const { base, next } = imageMarked();
    expect(base.eq(next)).toBe(false);
    expect(diffTicks(base, next)).toBeNull();
  });

  it('returns null when a non-checked attr changes', () => {
    const { block: base } = firstBlock('3. [ ] a\n');
    const next = mapDoc(base, (n) =>
      n.type.name === 'orderedList' ? n.type.create({ ...n.attrs, start: 4 }, n.content) : null,
    );
    expect(diffTicks(base, next)).toBeNull();
  });

  it('returns null when the child count changes', () => {
    const { block: base } = firstBlock('- [ ] a\n- [ ] b\n');
    const next = base.type.create(base.attrs, base.content.cut(0, base.child(0).nodeSize));
    expect(diffTicks(base, next)).toBeNull();
  });
});

describe('ticksOnlyText', () => {
  it('swaps the bracket for a tick-only change and returns null for an image mark change', () => {
    const src = '- [ ] see ![a](x.png)\n';
    const { base, next } = withChecked(src, 0, true);
    expect(ticksOnlyText(next, base, src)).toBe('- [x] see ![a](x.png)\n');
    const marked = mapDoc(base, (n) =>
      n.type.name === 'image' ? n.mark([liveSchema.marks.link.create({ href: 'https://e.com' })]) : null,
    );
    expect(ticksOnlyText(marked, base, src)).toBeNull();
  });
});

describe('ticksOnlyText (source and editor disagree)', () => {
  it('returns null when the source has an item ticked that the editor started unticked', () => {
    const { base, next } = withChecked('- [ ] a\n', 0, true);
    expect(ticksOnlyText(next, base, '- [x] a\n')).toBeNull();
  });
});

describe('rewriteTicks', () => {
  it('swaps only the marker bracket, not a bracket in the text', () => {
    expect(rewriteTicks('- [ ] check that [x] renders\n', [false], [true])).toBe('- [x] check that [x] renders\n');
  });

  it('unticks an uppercase X to a space', () => {
    expect(rewriteTicks('+ [X] done\n', [true], [false])).toBe('+ [ ] done\n');
  });

  it('leaves a still-checked X as X', () => {
    expect(rewriteTicks('- [X] a\n- [ ] b\n', [true, false], [true, true])).toBe('- [X] a\n- [x] b\n');
  });

  it('ignores task-like lines inside a fenced code block', () => {
    const src = '- [ ] has code\n\n  ```\n  - [ ] not a task\n  ```\n';
    expect(rewriteTicks(src, [false], [true])).toBe(src.replace('- [ ] has', '- [x] has'));
  });

  it('handles a task list inside a blockquote', () => {
    expect(rewriteTicks('> - [ ] quoted\n', [false], [true])).toBe('> - [x] quoted\n');
  });

  it('returns null when an item in the source does not start with the value the editor started with', () => {
    expect(rewriteTicks('- [ ] a\n- [x] b\n', [true, true], [true, false])).toBeNull();
  });

  it('returns null when the count of task items does not match', () => {
    expect(rewriteTicks('- [ ] a\n', [false, false], [true, false])).toBeNull();
  });
});
