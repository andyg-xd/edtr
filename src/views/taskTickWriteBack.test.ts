import { describe, it, expect } from 'vitest';
import { EditorState } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from './liveModel';
import { writeBack } from './ViewSync';
import { dirtyTrackingPlugin, getDirtyBlockIds } from './dirtyTracking';
import { serializeBlock } from './markdownSerializer';
import { detectFlavor } from '../doc/flavor';
import { ticksOnlyText } from './taskTicks';

const FIXTURE = [
  '# Smoke test',
  '',
  '* [ ] Opens the file',
  '* [X] Saves with the shortcut',
  '* [ ]   odd spacing after the box',
  '',
  '- [ ] parent',
  '  - [x] two-space child',
  '    - [ ] grandchild',
  '- [ ] check that [x] renders literally',
  '- [ ] has code',
  '',
  '  ```',
  '  - [ ] not a task',
  '  ```',
  '- a plain item',
  '',
  '+ [ ] four-space parent',
  '    + [X] four-space child',
  '',
  '1. [ ] ordered task',
  '2. [x] ordered done',
  '',
  '> - [ ] quoted task',
  '',
].join('\n');

function load(source: string) {
  const r = buildLiveDoc(source);
  if (!r.ok) throw new Error('fixture does not parse');
  const state = EditorState.create({ doc: r.doc, plugins: [dirtyTrackingPlugin()] });
  return { doc: r.doc, state };
}

function taskPositions(doc: PMNode): { pos: number; checked: boolean }[] {
  const out: { pos: number; checked: boolean }[] = [];
  doc.descendants((n, pos) => {
    if (n.type.name === 'listItem' && typeof n.attrs.checked === 'boolean') {
      out.push({ pos, checked: n.attrs.checked });
    }
  });
  return out;
}

function toggle(state: EditorState, itemIndex: number): EditorState {
  const { pos } = taskPositions(state.doc)[itemIndex];
  const node = state.doc.nodeAt(pos)!;
  const tr = state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: !node.attrs.checked });
  return state.apply(tr);
}

function save(source: string, doc: PMNode, state: EditorState): string {
  return writeBack(state.doc, source, getDirtyBlockIds(state), detectFlavor(source, 'markdown'), doc);
}

function tickAndSave(source: string, itemIndex: number): string {
  const { doc, state } = load(source);
  return save(source, doc, toggle(state, itemIndex));
}

function diffOffsets(a: string, b: string): number[] {
  expect(b.length).toBe(a.length);
  const out: number[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) out.push(i);
  return out;
}

const ITEM_COUNT = taskPositions(load(FIXTURE).doc).length;

describe('tick-only write-back', () => {
  it('finds the fixture task items', () => {
    expect(ITEM_COUNT).toBe(13);
  });

  it('ticking any single task item changes exactly one byte, at its bracket', () => {
    const was = taskPositions(load(FIXTURE).doc).map((t) => t.checked);
    for (let i = 0; i < ITEM_COUNT; i++) {
      const { doc, state } = load(FIXTURE);
      const ticked = toggle(state, i);
      const idx = ticked.doc.resolve(taskPositions(ticked.doc)[i].pos).index(0);
      const baseBlock = doc.child(idx);
      const baseSlice = FIXTURE.slice(baseBlock.attrs.srcFrom, baseBlock.attrs.srcTo);
      expect(ticksOnlyText(ticked.doc.child(idx), baseBlock, baseSlice), `item ${i} surgical`).not.toBeNull();
      const saved = save(FIXTURE, doc, ticked);
      const offsets = diffOffsets(FIXTURE, saved);
      expect(offsets, `item ${i}`).toHaveLength(1);
      expect(saved[offsets[0]], `item ${i}`).toBe(was[i] ? ' ' : 'x');
    }
  });

  it('PROBE: re-serializing the whole list would change more than one byte', () => {
    const { doc, state } = load(FIXTURE);
    const flavor = detectFlavor(FIXTURE, 'markdown');
    for (const firstItem of [0, 3]) {
      const ticked = toggle(state, firstItem);
      const { pos } = taskPositions(ticked.doc)[firstItem];
      const $pos = ticked.doc.resolve(pos);
      const listIdx = $pos.index(0);
      const block = ticked.doc.child(listIdx);
      const baseBlock = doc.child(listIdx);
      const slice = FIXTURE.slice(baseBlock.attrs.srcFrom, baseBlock.attrs.srcTo);
      const out = serializeBlock(block, flavor);
      let differing = Math.abs(out.length - slice.length);
      for (let i = 0; i < Math.min(out.length, slice.length); i++) if (out[i] !== slice[i]) differing++;
      expect(differing).toBeGreaterThan(1);
    }
  });

  it('unticking an uppercase [X] writes a space and leaves other X as X', () => {
    const saved = tickAndSave(FIXTURE, 9);
    expect(saved).toBe(FIXTURE.replace('    + [X] four-space child', '    + [ ] four-space child'));
  });

  it('ticks in two different lists each change one byte', () => {
    const { doc, state } = load(FIXTURE);
    const saved = save(FIXTURE, doc, toggle(toggle(state, 0), 4));
    expect(diffOffsets(FIXTURE, saved)).toHaveLength(2);
  });

  it('with no ticks at all, the save is byte-identical', () => {
    const { doc, state } = load(FIXTURE);
    expect(save(FIXTURE, doc, state)).toBe(FIXTURE);
  });

  it('tick then untick saves byte-identical with nothing dirty', () => {
    const { doc, state } = load(FIXTURE);
    const back = toggle(toggle(state, 2), 2);
    expect(getDirtyBlockIds(back).size).toBe(0);
    expect(save(FIXTURE, doc, back)).toBe(FIXTURE);
  });

  it('a tick plus a text edit in the same list uses the existing whole-list rewrite', () => {
    const { doc, state } = load(FIXTURE);
    const ticked = toggle(state, 0);
    const { pos } = taskPositions(ticked.doc)[0];
    const item = ticked.doc.nodeAt(pos)!;
    const textStart = pos + 2; // listItem open, paragraph open: before the first text character
    expect(item.textContent.startsWith('Opens')).toBe(true);
    const edited = ticked.apply(ticked.tr.insertText('Z', textStart));
    const idx = edited.doc.resolve(pos).index(0);
    const block = edited.doc.child(idx);
    const baseBlock = doc.child(idx);
    const saved = save(FIXTURE, doc, edited);
    const expected = serializeBlock(block, detectFlavor(FIXTURE, 'markdown'));
    const delta = expected.length - (baseBlock.attrs.srcTo - baseBlock.attrs.srcFrom);
    expect(saved.slice(baseBlock.attrs.srcFrom, baseBlock.attrs.srcTo + delta)).toBe(expected);
  });

  it('a CRLF file keeps every \\r\\n and changes one byte', () => {
    const crlf = FIXTURE.replace(/\n/g, '\r\n');
    for (let i = 0; i < ITEM_COUNT; i++) {
      const saved = tickAndSave(crlf, i);
      expect(diffOffsets(crlf, saved), `item ${i}`).toHaveLength(1);
      expect(saved.split('\r\n').length).toBe(crlf.split('\r\n').length);
    }
  });
});
