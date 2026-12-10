import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { toLive, writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';
import { parseMarkdownAst } from '../../doc/parse';
import { sameContent } from './sameContent';

vi.mock('../../doc/parse', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../doc/parse')>();
  return { ...real, parseMarkdownAst: vi.fn(real.parseMarkdownAst) };
});
vi.mock('./sameContent', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sameContent')>();
  return { ...real, sameContent: vi.fn(real.sameContent) };
});

const parses = vi.mocked(parseMarkdownAst);
const compares = vi.mocked(sameContent);

const replaceText = (needle: string, text: string) => (state: EditorState): Transaction => {
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text === needle) pos = p;
  });
  if (pos === -1) throw new Error(`text not found: ${needle}`);
  return state.tr.insertText(text, pos, pos + needle.length);
};

function liveDoc(src: string, sharedParse: boolean): PMNode {
  const r = sharedParse ? toLive(src) : buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc;
}

// What a save wrote and the work it did, counted from the moment writeBack is called.
// By default the editor's document comes from `toLive`, as it does in the app.
function save(src: string, edits: ((s: EditorState) => Transaction)[], sharedParse = true) {
  const base = liveDoc(src, sharedParse);
  let state = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  for (const edit of edits) state = state.apply(edit(state));
  const flavor = detectFlavor(src, 'markdown');
  parses.mockClear();
  compares.mockClear();
  const started = performance.now();
  const out = writeBack(state.doc, src, getDirtyBlockIds(state), flavor, base);
  return { out, ms: performance.now() - started, parsed: parses.mock.calls.map(([text]) => text), compares: compares.mock.calls.length };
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

const SECTIONS = [0, 100, 300, 500, 700];

function fiveContainerSave(sharedParse = true) {
  const src = longDocument(792);
  const edits = SECTIONS.map((s, k) =>
    k % 2 === 0 ? replaceText(`item one s${s}`, `item uno s${s}`) : replaceText(`quote two s${s}`, `quote zwei s${s}`),
  );
  const result = save(src, edits, sharedParse);
  let expected = src;
  SECTIONS.forEach((s, k) => {
    expected = k % 2 === 0 ? expected.replace(`item one s${s}\n`, `item uno s${s}\n`) : expected.replace(`quote two s${s}\n`, `quote zwei s${s}\n`);
  });
  return { ...result, src, expected };
}

// Work is counted rather than timed, so a busy machine cannot fail these.
describe('the cost of a save', () => {
  beforeEach(() => {
    parses.mockClear();
    compares.mockClear();
  });

  it('parses a 19,000-line document once, however many containers changed', () => {
    const { src, out, expected, parsed } = fiveContainerSave();
    expect(src.split('\n').length).toBeGreaterThan(19_000);
    expect(out).toBe(expected);
    expect(parsed).toEqual([out]);
  });

  it('parses the baseline once more when the editor was not built from its parse', () => {
    const { src, out, expected, parsed } = fiveContainerSave(false);
    expect(out).toBe(expected);
    expect(parsed).toEqual([src, out]);
  });

  it('edits one item of a 2,000-item list with a bounded number of comparisons', () => {
    const src = Array.from({ length: 2000 }, (_, i) => `* item number ${i}`).join('\n') + '\n';
    const { out, compares: n } = save(src, [replaceText('item number 1000', 'edited')]);
    expect(out).toBe(src.replace('item number 1000\n', 'edited\n'));
    // About one per item; comparing every item with every other would be ~4 M.
    expect(n).toBeGreaterThan(1000);
    expect(n).toBeLessThan(6000);
  });

  it('edits one cell of a 1,000-row table with a bounded number of comparisons', () => {
    const src =
      '| a | b | c | d | e | f |\n|---|---|---|---|---|---|\n' +
      Array.from({ length: 1000 }, (_, i) => `| r${i}a | r${i}b | r${i}c | r${i}d | r${i}e | r${i}f |`).join('\n') + '\n';
    const { out, compares: n } = save(src, [replaceText('r500c', 'edited')]);
    expect(out).toBe(src.replace('| r500c |', '| edited |'));
    // One per cell of each unchanged column, and one per row; comparing every row with every other would be ~1 M.
    expect(n).toBeGreaterThan(1000);
    expect(n).toBeLessThan(20_000);
  });

  // Opt-in, for a measurement on a quiet machine: EDTR_PERF=1 npx vitest run saveCost
  it.runIf(process.env.EDTR_PERF === '1')('saves five containers of a 19,000-line document in under three seconds', () => {
    const { out, expected, ms } = fiveContainerSave();
    expect(out).toBe(expected);
    expect(ms).toBeLessThan(3000);
  });
});
