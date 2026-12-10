import { describe, it, expect } from 'vitest';
import { EditorState } from 'prosemirror-state';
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

// Every place a character can be typed: each position inside a block of text, including either end.
function textPositions(doc: PMNode): number[] {
  const out: number[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (let k = 0; k <= node.content.size; k++) out.push(pos + 1 + k);
    return false;
  });
  return out;
}

// `src` saved after a `Z` is typed at `at`, then, when `undo` is set, deleted again. The block typed into
// stays marked as changed: once the text is back, the editor would unmark it and never reach the patcher,
// so the patcher is handed a changed block equal to its original, which it must write as it was.
function typed(src: string, at: number, undo: boolean): string {
  const base = docFor(src);
  let state = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  state = state.apply(state.tr.insertText('Z', at));
  const dirty = getDirtyBlockIds(state);
  if (undo) state = state.apply(state.tr.delete(at, at + 1));
  return writeBack(state.doc, src, dirty, detectFlavor(src, 'markdown'), base);
}

const L = '- lead\n\n';

// Irregular on purpose: mixed bullets and spacing, `[X]`, odd and tab continuation indents, `>` with and
// without a space, lazy lines, nesting, padded and unpadded tables, edge pipes and none.
const IRREGULAR = [
  L + '* one\n*   two wide\n* [X] done\n  continued\n* parent\n    * deep child\n',
  '3. a\n7.  b\n12. c\n    more c\n',
  '08. a\n09. b\n10. c\n',
  '- a\n\tmore\n- b\n',
  L + '>  one\n>\n> two\n>\n> * a\n> * b\n',
  '> lazy\nline\n>\n>  > nested\n> > deeper\n',
  '| Name   | Qty |\n|:-------|----:|\n| apple  |   3 |\n| pear   |  12 |\n',
  'Name | Qty\n--- | ---\napple | 3\n',
  '|a|b|\n|-|-|\n|1|2|\n',
  L + '* item\n\n  > quoted in item\n  > more\n\n  | t | u |\n  |---|---|\n  | 1 | 2 |\n* [ ] task\n',
];

// The same irregularity with every block of text on one line, so a typed character changes exactly one line.
const ONE_LINE_EACH = [
  L + '* one\n*   two wide\n* [X] done\n+ other\n* parent\n    * deep child\n',
  '3. a\n7.  b\n12. c\n',
  L + '>  one\n>\n> two\n>\n> * a\n> *   b\n',
  '> > nested\n>\n>  plain\n',
  '| Name   | Qty |\n|:-------|----:|\n| apple  |   3 |\n| pear   |  12 |\n',
  'Name | Qty\n--- | ---\napple | 3\n',
  L + '* item\n\n  > quoted in item\n\n  | t | u |\n  |---|---|\n  | 1 | 2 |\n* [ ] task\n',
];

describe('a single edit to an irregular file', () => {
  it('typing a character and deleting it again saves the file as it was', () => {
    for (const src of IRREGULAR) {
      for (const at of textPositions(docFor(src))) {
        expect(typed(src, at, true), `${JSON.stringify(src)} at ${at}`).toBe(src);
      }
    }
  });

  it('typing a character changes only the line it was typed on', () => {
    for (const src of ONE_LINE_EACH) {
      const was = src.split('\n');
      for (const at of textPositions(docFor(src))) {
        const now = typed(src, at, false).split('\n');
        const where = `${JSON.stringify(src)} at ${at}`;
        expect(now.length, where).toBe(was.length);
        const changed = now.flatMap((line, i) => (line === was[i] ? [] : [i]));
        expect(changed, where).toHaveLength(1);
        const [i] = changed;
        const z = [...now[i]].findIndex((ch, k) => ch !== was[i][k]);
        expect(now[i].slice(0, z) + now[i].slice(z + 1), where).toBe(was[i]);
      }
    }
  });
});
