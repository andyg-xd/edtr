import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { baseKeymap } from 'prosemirror-commands';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';
import { parseMarkdownAst } from '../../doc/parse';
import { patchQuote } from './patchQuote';

function docFor(src: string): PMNode {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc;
}

function posOfText(doc: PMNode, needle: string): number {
  let pos = -1;
  doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text?.includes(needle)) pos = p + node.text.indexOf(needle);
  });
  if (pos === -1) throw new Error(`text not found: ${needle}`);
  return pos;
}

// Apply `edit` to a plugged-in state built from `src`, then write back.
function afterEdit(src: string, edit: (state: EditorState) => Transaction): string {
  const base = docFor(src);
  const state = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  const next = state.apply(edit(state));
  return writeBack(next.doc, src, getDirtyBlockIds(next), detectFlavor(src, 'markdown'), base);
}

const replaceText = (needle: string, text: string) => (state: EditorState) => {
  const pos = posOfText(state.doc, needle);
  return state.tr.insertText(text, pos, pos + needle.length);
};

const deleteParagraph = (needle: string) => (state: EditorState) => {
  const $pos = state.doc.resolve(posOfText(state.doc, needle));
  return state.tr.delete($pos.before(), $pos.after());
};

// The caret at the start of `needle`, then the app's own Backspace pressed `times` times, as one edit.
const backspaceAt = (needle: string, times: number) => (state: EditorState) => {
  const tr = state.tr.setSelection(TextSelection.create(state.doc, posOfText(state.doc, needle)));
  let at = state.apply(tr);
  for (let k = 0; k < times; k++) {
    baseKeymap.Backspace(at, (t) => {
      t.steps.forEach((step) => tr.step(step));
      at = at.apply(t);
    });
  }
  return tr;
};

const paragraph = (text: string) => liveSchema.nodes.paragraph.create(null, liveSchema.text(text));

describe('blockquote write-back keeps untouched lines as written', () => {
  const QUOTE = '- lead\n\n>  one\n>\n> two\n>\n> * a\n> * b\n';

  it('edits one paragraph in a quote and keeps the rest', () => {
    expect(afterEdit(QUOTE, replaceText('two', 'zwei'))).toBe('- lead\n\n>  one\n>\n> zwei\n>\n> * a\n> * b\n');
  });

  it('edits a quote paragraph that spans two lines', () => {
    expect(afterEdit('>  first\n> second\n', replaceText('second', '2nd'))).toBe('>  first\n> 2nd\n');
  });

  it('deletes a quoted paragraph', () => {
    expect(afterEdit(QUOTE, deleteParagraph('two'))).toBe('- lead\n\n>  one\n>\n> * a\n> * b\n');
  });

  it('deletes the first child and keeps the next child\'s own line prefix', () => {
    expect(afterEdit(QUOTE, deleteParagraph('one'))).toBe('- lead\n\n> two\n>\n> * a\n> * b\n');
  });

  it('deletes the only paragraph before a list and keeps the list\'s own line prefix', () => {
    expect(afterEdit('>  one\n>\n> * a\n> * b', deleteParagraph('one'))).toBe('> * a\n> * b');
  });

  it('keeps the gap after the previous child when a deleted child had a different gap after it', () => {
    expect(afterEdit('> a\n>\n> b\n>\n>\n> c', deleteParagraph('b'))).toBe('> a\n>\n> c');
  });

  it('inserts a paragraph at the start of a quote', () => {
    const edit = (state: EditorState) => state.tr.insert(1, paragraph('z'));
    expect(afterEdit('>  a\n>\n> b\n', edit)).toBe('>  z\n>\n>  a\n>\n> b\n');
  });

  it('appends a paragraph with its previous neighbour\'s line prefix', () => {
    const edit = (state: EditorState) => state.tr.insert(state.doc.child(0).nodeSize - 1, paragraph('c'));
    expect(afterEdit('> a\n>\n>  b\n', edit)).toBe('> a\n>\n>  b\n>\n>  c\n');
  });

  it('gives a child after a deleted one its own line prefix, not the deleted child\'s', () => {
    expect(afterEdit('> a\n>\n>  b\n>\n> c\n', deleteParagraph('b'))).toBe('> a\n>\n> c\n');
  });

  it('gives an inserted child its previous neighbour\'s line prefix and keeps the next child\'s own', () => {
    const edit = (state: EditorState) => state.tr.insert(state.doc.resolve(posOfText(state.doc, 'b')).after(), paragraph('z'));
    expect(afterEdit('> a\n>\n>  b\n>\n> c\n', edit)).toBe('> a\n>\n>  b\n>\n>  z\n>\n> c\n');
  });

  it('edits one paragraph and deletes the last child', () => {
    const edit = (state: EditorState) => {
      const tr = replaceText('one', 'uno')(state);
      const list = tr.doc.child(1).child(2);
      const end = tr.doc.child(0).nodeSize + tr.doc.child(1).nodeSize - 1;
      return tr.delete(end - list.nodeSize, end);
    };
    expect(afterEdit(QUOTE, edit)).toBe('- lead\n\n>  uno\n>\n> two\n');
  });

  it('inserts a paragraph between two children with the gap they use', () => {
    const edit = (state: EditorState) => {
      const $pos = state.doc.resolve(posOfText(state.doc, 'two'));
      return state.tr.insert($pos.after(), paragraph('new'));
    };
    expect(afterEdit(QUOTE, edit)).toBe('- lead\n\n>  one\n>\n> two\n>\n> new\n>\n> * a\n> * b\n');
  });

  it('keeps a lazy line in an untouched paragraph', () => {
    expect(afterEdit('> one\nlazy\n>\n> two\n', replaceText('two', '2'))).toBe('> one\nlazy\n>\n> 2\n');
  });

  it('prefixes every line of an edited paragraph that had a lazy line', () => {
    expect(afterEdit('> one\nlazy\n>\n> two\n', replaceText('lazy', 'idle'))).toBe('> one\n> idle\n>\n> two\n');
  });

  it('edits a quote at end of file without a trailing newline', () => {
    expect(afterEdit('> a\n>\n> b', replaceText('b', 'c'))).toBe('> a\n>\n> c');
  });

  it('keeps the rest of a quote that is the whole file without a trailing newline', () => {
    expect(afterEdit('>  a\n>\n> b', replaceText('b', 'c'))).toBe('>  a\n>\n> c');
  });

  it('patches an edited quote nested in a quote', () => {
    const src = '- lead\n\n> top\n>\n> >  deep\n> >\n> > * a\n> > * b\n';
    expect(afterEdit(src, replaceText('deep', 'deeper'))).toBe('- lead\n\n> top\n>\n> >  deeper\n> >\n> > * a\n> > * b\n');
  });

  it('deletes the first child of a nested quote and keeps the next child\'s line', () => {
    const src = '- lead\n\n> top\n>\n> >  gone\n> >\n> > * x\n> > * y\n';
    expect(afterEdit(src, deleteParagraph('gone'))).toBe('- lead\n\n> top\n>\n> > * x\n> > * y\n');
  });

  it('inserts at the start of a nested quote and keeps the nested quote\'s untouched line', () => {
    const src = '- lead\n\n>  top\n>\n> > aa\n';
    const edit = (state: EditorState) => state.tr.insert(state.doc.resolve(posOfText(state.doc, 'aa')).before(), paragraph('z'));
    expect(afterEdit(src, edit)).toBe('- lead\n\n>  top\n>\n> > z\n> >\n> > aa\n');
  });

  it('deletes the first child of a nested quote and keeps the next child\'s exact line', () => {
    const src = '- lead\n\n>  top\n>\n> > gone\n> >\n>  > * x\n>  > * y\n';
    expect(afterEdit(src, deleteParagraph('gone'))).toBe('- lead\n\n>  top\n>\n>  > * x\n>  > * y\n');
  });

  it('re-serializes a nested quote it cannot patch under the outer quote\'s prefix', () => {
    const src = '- lead\n\n> top\n>\n> > gone\n>>\n>> b\n>>\n>> c\n>\n> * x\n';
    expect(afterEdit(src, deleteParagraph('gone'))).toBe('- lead\n\n> top\n>\n> > b\n> >\n> > c\n>\n> * x\n');
  });

  it('patches an edited nested quote rather than pairing it with a deleted paragraph', () => {
    const edit = (state: EditorState) => {
      const tr = deleteParagraph('p')(state);
      const pos = posOfText(tr.doc, 'deep');
      return tr.insertText('deeper', pos, pos + 4);
    };
    expect(afterEdit('- lead\n\n> p\n>\n> >  deep\n', edit)).toBe('- lead\n\n> >  deeper\n');
  });

  it('keeps an edited paragraph\'s own line, not a similar deleted paragraph\'s', () => {
    const edit = (state: EditorState) => {
      const tr = deleteParagraph('item a')(state);
      const pos = posOfText(tr.doc, 'item b');
      return tr.insertText('item bb', pos, pos + 6);
    };
    expect(afterEdit('> item a\n>\n>   item b\n>\n> tail\n', edit)).toBe('>   item bb\n>\n> tail\n');
  });

  it('writes a retyped paragraph with its kept neighbour\'s line prefix, not a deleted one\'s', () => {
    const edit = (state: EditorState) => {
      const tr = deleteParagraph('ab')(state);
      const pos = posOfText(tr.doc, 'alpha');
      return tr.insertText('gamma', pos, pos + 5);
    };
    expect(afterEdit('> one\n>\n>  ab\n>\n>   alpha\n', edit)).toBe('> one\n>\n> gamma\n');
  });

  it('falls back when the quote cannot be located', () => {
    const src = '> a\n';
    const block = docFor(src).child(0);
    const ctx = {
      baseline: src,
      from: 0,
      to: 3,
      flavor: detectFlavor(src, 'markdown'),
      docPath: null,
      ast: () => parseMarkdownAst(src),
    };
    const para = ctx.ast().children[0].children[0];
    expect(para.type).toBe('paragraph');
    expect(patchQuote(block, block, para, ctx, '')).toBeNull();
  });
});

describe('blockquote write-back keeps the first paragraph\'s line when Backspace joins two', () => {
  it('keeps the first paragraph\'s spacing after the marker', () => {
    const src = '- lead\n\n>  Short\n>\n> a much longer second paragraph\n';
    expect(afterEdit(src, backspaceAt('a much longer second paragraph', 1))).toBe('- lead\n\n>  Shorta much longer second paragraph\n');
  });

  it('joins a short second paragraph onto a longer first one as before', () => {
    const src = '- lead\n\n>  a much longer first paragraph\n>\n> Short\n';
    expect(afterEdit(src, backspaceAt('Short', 1))).toBe('- lead\n\n>  a much longer first paragraphShort\n');
  });
});
