import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { splitListItem } from 'prosemirror-schema-list';
import { baseKeymap } from 'prosemirror-commands';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';
import { parseMarkdownAst } from '../../doc/parse';
import { patchContainer } from './patchContainer';
import { patchList } from './patchList';

type Edit = (state: EditorState) => Transaction;

function docFor(src: string): PMNode {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc;
}

// A text node that is exactly `needle` wins over one that merely contains it (`a` is also in `lead`).
function posOfText(doc: PMNode, needle: string): number {
  let pos = -1;
  doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text === needle) pos = p;
  });
  doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text?.includes(needle)) pos = p + node.text.indexOf(needle);
  });
  if (pos === -1) throw new Error(`text not found: ${needle}`);
  return pos;
}

function edited(src: string, edits: Edit[]): { base: PMNode; next: EditorState } {
  const base = docFor(src);
  let next = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  for (const edit of edits) next = next.apply(edit(next));
  return { base, next };
}

// Apply `edits` in turn to a plugged-in state built from `src`, then write back.
function afterEdit(src: string, ...edits: Edit[]): string {
  const { base, next } = edited(src, edits);
  return writeBack(next.doc, src, getDirtyBlockIds(next), detectFlavor(src, 'markdown'), base);
}

// The container patcher's own output for top-level block `index`, so a result today's rewrite also gives is proven ours.
function patched(src: string, index: number, ...edits: Edit[]): string | null {
  const { base, next } = edited(src, edits);
  const baseBlock = base.child(index);
  const ctx = {
    baseline: src,
    from: baseBlock.attrs.srcFrom as number,
    to: baseBlock.attrs.srcTo as number,
    flavor: detectFlavor(src, 'markdown'),
    docPath: null,
    ast: () => parseMarkdownAst(src),
  };
  return patchContainer(next.doc.child(index), baseBlock, ctx);
}

const replaceText = (needle: string, text: string): Edit => (state) => {
  const pos = posOfText(state.doc, needle);
  return state.tr.insertText(text, pos, pos + needle.length);
};

const itemDepth = (state: EditorState, needle: string) => {
  const $pos = state.doc.resolve(posOfText(state.doc, needle));
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === 'listItem') return { $pos, d };
  throw new Error(`no item holds: ${needle}`);
};

const deleteItem = (needle: string): Edit => (state) => {
  const { $pos, d } = itemDepth(state, needle);
  return state.tr.delete($pos.before(d), $pos.after(d));
};

const newItem = (text: string) =>
  liveSchema.nodes.listItem.create(null, liveSchema.nodes.paragraph.create(null, liveSchema.text(text)));

const insertItemAfter = (needle: string, text: string): Edit => (state) => {
  const { $pos, d } = itemDepth(state, needle);
  return state.tr.insert($pos.after(d), newItem(text));
};

const insertItemBefore = (needle: string, text: string): Edit => (state) => {
  const { $pos, d } = itemDepth(state, needle);
  return state.tr.insert($pos.before(d), newItem(text));
};

// The app's Enter at the end of `needle`, then typing `text` into the new item.
const splitAfter = (needle: string, text: string): Edit => (state) => {
  const at = posOfText(state.doc, needle) + needle.length;
  let s = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at)));
  splitListItem(liveSchema.nodes.listItem)(s, (tr) => { s = s.apply(tr); });
  const tr = state.tr;
  // Replay as one transaction from `state` so dirty tracking sees it.
  tr.replaceWith(0, state.doc.content.size, s.doc.content);
  return tr.insertText(text, s.selection.from);
};

// A new last paragraph inside the item that holds `needle`.
const appendParagraph = (needle: string, text: string): Edit => (state) => {
  const { $pos, d } = itemDepth(state, needle);
  return state.tr.insert($pos.after(d) - 1, liveSchema.nodes.paragraph.create(null, liveSchema.text(text)));
};

const setImageAlt = (src: string, alt: string): Edit => (state) => {
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (pos === -1 && node.type.name === 'image' && node.attrs.src === src) pos = p;
  });
  return state.tr.setNodeAttribute(pos, 'alt', alt);
};

const deleteItemWithImage = (src: string): Edit => (state) => {
  let found: { from: number; to: number } | null = null;
  state.doc.descendants((node, p) => {
    if (!found && node.type.name === 'listItem' && node.firstChild?.firstChild?.attrs.src === src) found = { from: p, to: p + node.nodeSize };
  });
  return state.tr.delete(found!.from, found!.to);
};

// Item `k` of top-level block `index`.
const deleteItemAt = (index: number, k: number): Edit => (state) => {
  let from = 1;
  for (let i = 0; i < index; i++) from += state.doc.child(i).nodeSize;
  const list = state.doc.child(index);
  for (let i = 0; i < k; i++) from += list.child(i).nodeSize;
  return state.tr.delete(from, from + list.child(k).nodeSize);
};

// The caret at the start of `needle`, then the app's own Backspace, as the person presses it.
const caretAt = (needle: string): Edit => (state) => state.tr.setSelection(TextSelection.create(state.doc, posOfText(state.doc, needle)));
const backspace: Edit = (state) => {
  let tr: Transaction | null = null;
  baseKeymap.Backspace(state, (t) => (tr = t));
  if (!tr) throw new Error('Backspace did nothing');
  return tr;
};

// The line of `out` holding `needle`.
const lineWith = (out: string, needle: string) => out.split('\n').find((line) => line.includes(needle))!;

const tick = (needle: string): Edit => (state) => {
  const { $pos, d } = itemDepth(state, needle);
  return state.tr.setNodeAttribute($pos.before(d), 'checked', true);
};

// A `*` fixture after `L` makes the detected bullet `-`, so today's rewrite visibly changes `*`.
const L = '- lead\n\n';

describe('list write-back keeps untouched items as written', () => {
  const MIXED = L + '* one\n*   two wide\n* [X] done\n  continued\n* parent\n    * deep child\n';

  it('edits one item and keeps the others\' style', () => {
    expect(afterEdit(MIXED, replaceText('one', 'uno'))).toBe(MIXED.replace('one', 'uno'));
  });

  it('edits a nested item only', () => {
    expect(afterEdit(MIXED, replaceText('deep child', 'deep kid'))).toBe(MIXED.replace('deep child', 'deep kid'));
  });

  it('inserts an item in its neighbour\'s style', () => {
    expect(afterEdit(MIXED, replaceText('one', 'uno'), splitAfter('uno', 'new'))).toBe(
      L + '* uno\n* new\n*   two wide\n* [X] done\n  continued\n* parent\n    * deep child\n',
    );
  });

  it('deletes one of two identical items', () => {
    expect(afterEdit(L + '* a\n* a\n* b\n', deleteItem('a'))).toBe(L + '* a\n* b\n');
  });

  it('ticks and edits in one save', () => {
    expect(afterEdit(L + '* [ ] a\n* [X] b\n', tick('a'), replaceText('b', 'bee'))).toBe(L + '* [x] a\n* [X] bee\n');
  });

  it('renumbers a sequential list after an insert', () => {
    const src = '1. a\n2. b\n3. c\n';
    expect(afterEdit(src, splitAfter('a', 'new'))).toBe('1. a\n2. new\n3. b\n4. c\n');
    expect(patched(src, 0, splitAfter('a', 'new'))).toBe('1. a\n2. new\n3. b\n4. c');
  });

  it('keeps zero-padded numbers at their width when an item is deleted', () => {
    expect(afterEdit('08. a\n09. b\n10. c\n', deleteItem('a'))).toBe('08. b\n09. c\n');
  });

  it('pads a new item\'s number like its neighbours\'', () => {
    expect(afterEdit('07. a\n08. b\n', splitAfter('a', 'new'))).toBe('07. a\n08. new\n09. b\n');
  });

  it('keeps a constant-number list constant', () => {
    expect(afterEdit('1. a\n1. b\n', splitAfter('a', 'new'))).toBe('1. a\n1. new\n1. b\n');
  });

  it('keeps the start number when the first item is deleted', () => {
    expect(afterEdit('3. a\n7. b\n', deleteItem('a'))).toBe('3. b\n');
    expect(patched('3. a\n7. b\n', 0, deleteItem('a'))).toBe('3. b');
  });

  it('keeps a fenced code block inside an edited item', () => {
    const src = '-  intro\n\n   ```\n     keep   this\n   ```\n';
    expect(afterEdit(src, replaceText('intro', 'start'))).toBe(src.replace('intro', 'start'));
  });

  it('keeps a tab continuation indent', () => {
    expect(afterEdit('- a\n\tmore\n- b\n', replaceText('b', 'c'))).toBe('- a\n\tmore\n- c\n');
  });

  it('patches a list inside a quote', () => {
    expect(afterEdit(L + '> * a\n> * b\n', replaceText('a', 'alpha'))).toBe(L + '> * alpha\n> * b\n');
  });

  it('patches a list at end of file without a trailing newline', () => {
    expect(afterEdit(L + '* a\n* b', replaceText('b', 'c'))).toBe(L + '* a\n* c');
  });
});

describe('list write-back gives every item its own line', () => {
  it('deletes the first item and keeps the next item\'s indent and spacing', () => {
    expect(afterEdit(L + '* a\n *   b\n* c\n', deleteItem('a'))).toBe(L + ' *   b\n* c\n');
  });

  it('deletes a middle item between neighbours of different spacing', () => {
    expect(afterEdit(L + '*   wide\n * narrow\n*  mid\n', deleteItem('narrow'))).toBe(L + '*   wide\n*  mid\n');
  });

  it('deletes the last item', () => {
    expect(afterEdit(L + '* a\n*   wide\n * narrow', deleteItem('narrow'))).toBe(L + '* a\n*   wide');
  });

  it('inserts an item at the start in the first item\'s style', () => {
    expect(afterEdit(L + ' *  a\n* b\n', insertItemBefore('a', 'new'))).toBe(L + ' *  new\n *  a\n* b\n');
  });

  it('inserts an item in the middle in its previous neighbour\'s style', () => {
    expect(afterEdit(L + '* a\n*   b\n * c\n', insertItemAfter('b', 'new'))).toBe(L + '* a\n*   b\n*   new\n * c\n');
  });

  it('inserts an item at the end in the last item\'s style', () => {
    expect(afterEdit(L + '* a\n *   b', insertItemAfter('b', 'new'))).toBe(L + '* a\n *   b\n *   new');
  });

  it('copies the gap of a loose list for an item inserted at the start', () => {
    expect(afterEdit(L + '* a\n\n* b\n', insertItemBefore('a', 'new'))).toBe(L + '* new\n\n* a\n\n* b\n');
  });

  it('deletes an item from a list in a quote', () => {
    expect(afterEdit(L + '> *  a\n>  * b\n> *   c\n', deleteItem('b'))).toBe(L + '> *  a\n> *   c\n');
  });

  it('deletes the first item of a list in a quote and keeps the next item\'s line', () => {
    expect(afterEdit(L + '> *  a\n>  * b\n> *   c\n', deleteItem('a'))).toBe(L + '>  * b\n> *   c\n');
  });

  it('edits a list nested two levels deep', () => {
    const src = L + '* top\n  *  mid\n     * deep\n     * deeper\n  * mid2\n';
    expect(afterEdit(src, replaceText('deeper', 'deepest'))).toBe(src.replace('deeper', 'deepest'));
  });

  it('ticks a task item and edits its neighbour', () => {
    expect(afterEdit(L + '* [X] done\n*  [ ] todo\n* other\n', tick('todo'), replaceText('other', 'else'))).toBe(
      L + '* [X] done\n*  [x] todo\n* else\n',
    );
  });

  it('edits a list nested on its parent item\'s first line', () => {
    expect(afterEdit(L + '* * a\n  *  b\n', replaceText('a', 'alpha'))).toBe(L + '* * alpha\n  *  b\n');
  });

  it('keeps leading zeros on a number that does not change', () => {
    expect(afterEdit('07. a\n08. b\n', replaceText('b', 'c'))).toBe('07. a\n08. c\n');
  });

  it('falls back when the node is not a list', () => {
    const src = '* a\n';
    const block = docFor(src).child(0);
    const ctx = {
      baseline: src,
      from: 0,
      to: 3,
      flavor: detectFlavor(src, 'markdown'),
      docPath: null,
      ast: () => parseMarkdownAst(src),
    };
    const item = ctx.ast().children[0].children[0];
    expect(item.type).toBe('listItem');
    expect(patchList(block, block, item, ctx, '')).toBeNull();
  });
});

describe('list write-back pairs an edited item with itself, not a deleted neighbour', () => {
  it('keeps an edited item\'s nested list when the item before it is deleted', () => {
    const src = L + '* one\n* two\n* three\n  + keep   x\n  +  y\n';
    expect(afterEdit(src, deleteItem('two'), replaceText('three', 'tres'))).toBe(L + '* one\n* tres\n  + keep   x\n  +  y\n');
  });

  it('keeps an edited item\'s own spacing when the item before it is deleted', () => {
    expect(afterEdit(L + '* one\n*  two\n*   three\n', deleteItem('two'), replaceText('three', 'threes'))).toBe(
      L + '* one\n*   threes\n',
    );
  });

  it('writes a retyped item as new, in its neighbour\'s style, when the item before it is deleted', () => {
    expect(afterEdit(L + '* one\n*  two\n*   three\n', deleteItem('two'), replaceText('three', 'tres'))).toBe(
      L + '* one\n* tres\n',
    );
  });

  it('keeps an edited item\'s own checkbox when the item before it is deleted', () => {
    expect(afterEdit(L + '* [ ] one\n* [ ] two\n* [X] three\n', deleteItem('two'), replaceText('three', 'threes'))).toBe(
      L + '* [ ] one\n* [X] threes\n',
    );
  });

  it('gives the start number to an edited item that becomes first', () => {
    expect(afterEdit('9. one\n10. two\n    more\n', deleteItem('one'), replaceText('two', 'deux'))).toBe('9. deux\n    more\n');
  });

  it('keeps an edited item\'s own number in a list numbered its own way', () => {
    expect(afterEdit('3. one\n7. two\n9. three\n', deleteItem('two'), replaceText('three', 'threes'))).toBe('3. one\n9. threes\n');
  });
});

describe('list write-back builds an item\'s new lines from its own line', () => {
  it('puts a new paragraph at an indented item\'s content column', () => {
    expect(afterEdit(L + '* one\n *   two\n', appendParagraph('two', 'p2'))).toBe(L + '* one\n *   two\n\n     p2\n');
  });

  it('puts a new paragraph at the content column of an item in a quote', () => {
    expect(afterEdit(L + '>  * one\n> * two\n', appendParagraph('two', 'p2'))).toBe(L + '>  * one\n> * two\n>\n>   p2\n');
  });
});

describe('list write-back pairs an edited item with the most similar original', () => {
  it('keeps the edited item\'s own nested list, not a similar deleted item\'s', () => {
    const src = L + '* Step 1\n  + keep   x\n* Step 2\n  - keep   x\n';
    expect(afterEdit(src, deleteItem('Step 1'), replaceText('Step 2', 'Step 2b'))).toBe(L + '* Step 2b\n  - keep   x\n');
  });

  it('keeps the edited item\'s own spacing and checkbox, not a similar deleted item\'s', () => {
    const src = L + '* [ ] Buy the milk\n*   [X] Buy the eggs\n';
    expect(afterEdit(src, deleteItem('Buy the milk'), replaceText('Buy the eggs', 'Buy the eggs!'))).toBe(
      L + '*   [X] Buy the eggs!\n',
    );
  });

  it('keeps the edited item\'s own number, not a similar deleted item\'s', () => {
    const src = '3. Step one\n7. Step two\n9. Step three\n';
    expect(afterEdit(src, deleteItem('Step two'), replaceText('Step three', 'Step three!'))).toBe('3. Step one\n9. Step three!\n');
  });

  it('tells pictures apart by their address, not their empty text', () => {
    const src = L + '* ![](a.png)\n*   ![](b.png)\n';
    expect(afterEdit(src, deleteItemWithImage('a.png'), setImageAlt('b.png', 'B'))).toBe(L + '*   ![B](b.png)\n');
  });
});

describe('list write-back never gives a retyped item a deleted item\'s style', () => {
  it('declines when every original around a retyped item is deleted', () => {
    const src = L + '* beta\n*   alpha\n';
    expect(patched(src, 1, deleteItem('beta'), replaceText('alpha', 'gamma'))).toBeNull();
    expect(afterEdit(src, deleteItem('beta'), replaceText('alpha', 'gamma'))).not.toContain('* gamma');
  });

  it('writes a retyped item in its kept neighbour\'s style', () => {
    const out = afterEdit(L + '* one\n*  ab\n*   alpha\n', deleteItem('ab'), replaceText('alpha', 'gamma'));
    expect(out).toBe(L + '* one\n* gamma\n');
    expect(lineWith(out, 'gamma').startsWith('*  ')).toBe(false);
  });

  it('declines a retyped task item when its only neighbour is deleted', () => {
    const src = L + '* [X] on\n*  [X] two\n';
    expect(patched(src, 1, deleteItem('on'), replaceText('two', 'zwei'))).toBeNull();
    expect(patched(L + '* [ ] ab\n*  [ ] three\n', 1, deleteItem('ab'), replaceText('three', 'drei'))).toBeNull();
  });

  it('copies the next item\'s style when the first item is deleted', () => {
    const out = afterEdit(L + '* aa\n*  bbbb\n*   cccc\n', deleteItem('aa'), replaceText('bbbb', 'zzzz'));
    expect(out).toBe(L + '*   zzzz\n*   cccc\n');
  });

  it('copies the previous item\'s style when the last item is deleted', () => {
    const out = afterEdit(L + '* aaaa\n*  bbbb\n*   c\n', deleteItem('c'), replaceText('bbbb', 'zzzz'));
    expect(out).toBe(L + '* aaaa\n* zzzz\n');
  });

  it('numbers a retyped item from its kept neighbour, not the deleted item', () => {
    const out = afterEdit('3. one\n7. ab\n9. alpha\n', deleteItem('ab'), replaceText('alpha', 'gamma'));
    expect(out).toBe('3. one\n4. gamma\n');
    expect(out).not.toContain('7.');
  });

  it('never gives a retyped item the deleted item\'s nested list', () => {
    const out = afterEdit(L + '* one\n* ab\n  + k\n* alpha\n  - k\n', deleteItem('ab'), replaceText('alpha', 'gamma'));
    expect(out.startsWith(L + '* one\n* gamma\n')).toBe(true);
    expect(out).not.toContain('+ k');
  });

  it('writes a retyped paragraph in an item at its kept neighbour\'s indent', () => {
    const src = '-   one\n\n      ab\n\n     alpha\n';
    const edit: Edit = (state) => {
      const $pos = state.doc.resolve(posOfText(state.doc, 'ab'));
      const tr = state.tr.delete($pos.before(), $pos.after());
      const at = posOfText(tr.doc, 'alpha');
      return tr.insertText('gamma', at, at + 5);
    };
    expect(afterEdit(src, edit)).toBe('-   one\n\n    gamma\n');
  });

  it('pairs an edited link with its own address, not a deleted twin\'s', () => {
    const relabel: Edit = (state) => {
      const pos = posOfText(state.doc, 'docs');
      const marks = state.doc.nodeAt(pos)!.marks;
      return state.tr.replaceWith(pos, pos + 4, liveSchema.text('Docs', marks));
    };
    const out = afterEdit(L + '* x\n* [docs](a.md)\n*   [docs](b.md)\n', deleteItemAt(1, 2), relabel);
    expect(out).toBe(L + '* x\n* [Docs](a.md)\n');
  });

  it('pairs an edited item with the twin whose checkbox matches', () => {
    const out = afterEdit(L + '* x\n* [ ] Buy milk\n*  [X] Buy milk\n', deleteItemAt(1, 2), replaceText('Buy milk', 'Buy milk!'));
    expect(out).toBe(L + '* x\n* [ ] Buy milk!\n');
  });
});

describe('list write-back keeps the first item\'s style when Backspace joins two items', () => {
  const SHORT_FIRST = L + '*   Short\n* a much longer second item\n';

  it('one Backspace: the second item becomes the first one\'s second paragraph', () => {
    expect(afterEdit(SHORT_FIRST, caretAt('a much longer second item'), backspace)).toBe(
      L + '*   Short\n\n    a much longer second item\n',
    );
  });

  it('two Backspaces: the two items\' text runs together in the first item', () => {
    expect(afterEdit(SHORT_FIRST, caretAt('a much longer second item'), backspace, backspace)).toBe(
      L + '*   Shorta much longer second item\n',
    );
  });

  it('keeps the first item\'s number', () => {
    const src = '3. x\n7.  Short\n12. a much longer third item\n';
    expect(afterEdit(src, caretAt('a much longer third item'), backspace, backspace)).toBe('3. x\n7.  Shorta much longer third item\n');
  });

  it('keeps the first item\'s checkbox as spelled', () => {
    const src = L + '* [X] Short\n* [ ] a much longer second item\n';
    expect(afterEdit(src, caretAt('a much longer second item'), backspace, backspace)).toBe(L + '* [X] Shorta much longer second item\n');
  });

  it('keeps the first item\'s nested list as written', () => {
    const src = L + '*   Top\n    + n1\n    +   n2\n* a much longer second item\n';
    expect(afterEdit(src, caretAt('a much longer second item'), backspace, backspace)).toBe(
      L + '*   Top\n    + n1\n    +   n2\n    +   a much longer second item\n',
    );
  });

  it('joins a short second item onto a longer first one as before', () => {
    const src = L + '* a much longer first item\n*   Short\n';
    expect(afterEdit(src, caretAt('Short'), backspace, backspace)).toBe(L + '* a much longer first itemShort\n');
  });
});
