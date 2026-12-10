import { describe, it, expect, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';
import { splitCommand } from '../../commands/markdownStructureCommands';
import { sameContent } from './sameContent';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (p: string) => `CONVERTED:${p}`,
  invoke: vi.fn(),
}));

const DOC_PATH = '/tmp/doc.md';

function docFor(src: string): PMNode {
  const r = buildLiveDoc(src, DOC_PATH);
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

function stateFor(src: string) {
  const base = docFor(src);
  const state = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  return { base, state };
}

function save(src: string, base: PMNode, next: EditorState): string {
  return writeBack(next.doc, src, getDirtyBlockIds(next), detectFlavor(src, 'markdown'), base, DOC_PATH);
}

describe('no reformatting, end to end through writeBack', () => {
  const SRC =
    '- lead\n\n' +
    '* one\n*   two ![pic](img/a.png) wide\n* [X] done\n  continued\n\n' +
    '>  q1\ncontinues\n>\n> q2\n\n' +
    '| Name   | Qty |\n|:-------|----:|\n| apple  |   3 |\n| pear   |  12 |\n';

  it('edits one child in each container in one save and changes nothing else', () => {
    const { base, state } = stateFor(SRC);
    const tr = state.tr;
    // Edit from the end so earlier positions stay valid within one transaction.
    for (const [needle, text] of [['pear', 'plum'], ['q2', 'q2b'], ['one', 'uno']] as const) {
      const pos = posOfText(tr.doc, needle);
      tr.insertText(text, pos, pos + needle.length);
    }
    const out = save(SRC, base, state.apply(tr));
    expect(out).toBe(
      SRC.replace('| pear   |', '| plum   |').replace('> q2', '> q2b').replace('* one', '* uno'),
    );
  });

  it('keeps a save correct when Return splits a list on an empty middle item', () => {
    const src = '* a\n* b\n* c\n';
    const { base, state } = stateFor(src);
    let s = state.apply(state.tr.setSelection(TextSelection.create(state.doc, posOfText(state.doc, 'b') + 1)));
    const press = () => {
      if (!splitCommand(s, (tr) => { s = s.apply(tr); })) throw new Error('Return refused');
    };
    press();
    press();
    s = s.apply(s.tr.insertText('mid'));
    expect(s.doc.childCount).toBeGreaterThan(1);
    const out = save(src, base, s);
    const reparsed = docFor(out);
    expect(reparsed.childCount).toBe(s.doc.childCount);
    for (let i = 0; i < s.doc.childCount; i++) {
      expect(sameContent(reparsed.child(i), s.doc.child(i))).toBe(true);
    }
  });
});
