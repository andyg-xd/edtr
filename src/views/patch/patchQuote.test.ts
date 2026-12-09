import { describe, it, expect } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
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
      return state.tr.insert($pos.after(), liveSchema.nodes.paragraph.create(null, liveSchema.text('new')));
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
    const paragraph = ctx.ast().children[0].children[0];
    expect(paragraph.type).toBe('paragraph');
    expect(patchQuote(block, block, paragraph, ctx)).toBeNull();
  });
});
