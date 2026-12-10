import { describe, it, expect, vi } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';

vi.mock('./patchContainer', () => ({ patchContainer: () => null }));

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

// With the container patcher switched off, today's whole-block rewrite is all that remains. Each case below is
// the input and edit of a golden test (patchList / patchQuote / patchTable) and its golden value: if the rewrite
// reached that value, the golden test would prove nothing.
describe('the golden expectations are unreachable by the whole-block fallback', () => {
  it('list', () => {
    const src = '- lead\n\n* one\n*   two wide\n* [X] done\n  continued\n* parent\n    * deep child\n';
    const golden = src.replace('one', 'uno');
    expect(afterEdit(src, replaceText('one', 'uno'))).not.toBe(golden);
  });

  it('quote', () => {
    const src = '- lead\n\n>  one\n>\n> two\n>\n> * a\n> * b\n';
    const golden = '- lead\n\n>  one\n>\n> zwei\n>\n> * a\n> * b\n';
    expect(afterEdit(src, replaceText('two', 'zwei'))).not.toBe(golden);
  });

  it('table', () => {
    const src = '| Name   | Qty |\n|:-------|----:|\n| apple  |   3 |\n| pear   |  12 |\n';
    const golden = src.replace('| apple  |   3 |', '| apricot  |   3 |');
    expect(afterEdit(src, replaceText('apple', 'apricot'))).not.toBe(golden);
  });
});
