import { describe, it, expect } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';

function docFor(src: string): PMNode {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc;
}

const replaceText = (needle: string, text: string) => (state: EditorState): Transaction => {
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text === needle) pos = p;
  });
  if (pos === -1) throw new Error(`text not found: ${needle}`);
  return state.tr.insertText(text, pos, pos + needle.length);
};

// The save's own cost, and what it wrote: the editor and its baseline are built before the clock starts.
function save(src: string, ...edits: ((s: EditorState) => Transaction)[]): { ms: number; out: string } {
  const base = docFor(src);
  let state = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  for (const edit of edits) state = state.apply(edit(state));
  const flavor = detectFlavor(src, 'markdown');
  const started = performance.now();
  const out = writeBack(state.doc, src, getDirtyBlockIds(state), flavor, base);
  return { ms: performance.now() - started, out };
}

// About 19,000 lines: headings, paragraphs, lists, quotes, tables and code, in section after section.
function longDocument(sections: number): string {
  let out = '';
  for (let s = 0; s < sections; s++) {
    out += `## Section ${s}\n\nSome paragraph text for section ${s} with *emphasis* and a [link](x${s}.md).\n\n`;
    out += `* item one s${s}\n*   item two s${s}\n* [X] item three s${s}\n  continued\n* parent s${s}\n    - nested s${s}\n\n`;
    out += `> quote one s${s}\n>\n> quote two s${s}\n\n`;
    out += `| Name   | Qty |\n|:-------|----:|\n| apple s${s} |   3 |\n| pear s${s}  |  12 |\n\n`;
    out += '```js\nconst a = 1;\n```\n\n';
  }
  return out;
}

// The bounds are several times what a save takes, so that only a return of the old cost fails them.
describe('the cost of a save', () => {
  it('edits one item of a 2,000-item list in well under half a second', () => {
    const src = Array.from({ length: 2000 }, (_, i) => `* item number ${i}`).join('\n') + '\n';
    const { ms, out } = save(src, replaceText('item number 1000', 'edited'));
    expect(out).toBe(src.replace('item number 1000\n', 'edited\n'));
    expect(ms).toBeLessThan(500);
  });

  it('edits one cell of a 1,000-row table in well under two seconds', () => {
    const src =
      '| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n' +
      Array.from({ length: 1000 }, (_, i) => `| r${i}a | r${i}b | r${i}c | r${i}d | r${i}e | r${i}f |`).join('\n') + '\n';
    const { ms, out } = save(src, replaceText('r500c', 'edited'));
    expect(out).toBe(src.replace('| r500c |', '| edited |'));
    expect(ms).toBeLessThan(2000);
  });

  it('edits five containers of a 19,000-line document in well under three seconds', () => {
    const src = longDocument(792);
    expect(src.split('\n').length).toBeGreaterThan(19_000);
    const sections = [0, 100, 300, 500, 700];
    const edits = sections.map((s, k) =>
      k % 2 === 0 ? replaceText(`item one s${s}`, `item uno s${s}`) : replaceText(`quote two s${s}`, `quote zwei s${s}`),
    );
    const { ms, out } = save(src, ...edits);
    let expected = src;
    sections.forEach((s, k) => {
      expected = k % 2 === 0 ? expected.replace(`item one s${s}\n`, `item uno s${s}\n`) : expected.replace(`quote two s${s}\n`, `quote zwei s${s}\n`);
    });
    expect(out).toBe(expected);
    expect(ms).toBeLessThan(3000);
  });
});
