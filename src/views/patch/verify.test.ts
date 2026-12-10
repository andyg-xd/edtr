import { describe, it, expect, vi } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { mismatched } from './verify';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (p: string) => `CONVERTED:${p}`,
  invoke: vi.fn(),
}));

function listAt(src: string, docPath: string | null = null): PMNode {
  const r = buildLiveDoc(src, docPath);
  if (!r.ok) throw new Error('degraded');
  return r.doc.child(1);
}

// Whether `candidate`, spliced over the baseline's list, parses back to `block`.
function verifies(baseline: string, candidate: string, block: PMNode, docPath: string | null = null): boolean {
  const base = listAt(baseline, docPath);
  const at: number = base.attrs.srcFrom;
  const output = baseline.slice(0, at) + candidate + baseline.slice(base.attrs.srcTo);
  return mismatched(output, [{ at, text: candidate, block }], docPath).length === 0;
}

describe('mismatched', () => {
  const src = 'Intro\n\n- [X] a\n- b\n';

  it('accepts a candidate that parses back to the edited block', () => {
    const block = listAt('Intro\n\n- [X] a\n- bee\n');
    expect(verifies(src, '- [X] a\n- bee', block)).toBe(true);
  });

  it('rejects a candidate that still holds the old text', () => {
    const block = listAt('Intro\n\n- [X] a\n- bee\n');
    expect(verifies(src, '- [X] a\n- b', block)).toBe(false);
  });

  it('accepts a candidate with a picture when the doc path is given', () => {
    const base = 'Intro\n\n- ![p](pic.png)\n- b\n';
    const block = listAt('Intro\n\n- ![p](pic.png)\n- bee\n', '/tmp/doc.md');
    expect(verifies(base, '- ![p](pic.png)\n- bee', block, '/tmp/doc.md')).toBe(true);
  });

  it('finds the block where an indented candidate starts', () => {
    const base = 'Intro\n\n* a\n *  b\n';
    const block = listAt('Intro\n\n *  b\n');
    expect(verifies(base, ' *  b', block)).toBe(true);
  });

  it('rejects an indented candidate that no longer parses as the edited block', () => {
    const base = 'Intro\n\n* a\n *  b\n';
    const block = listAt('Intro\n\n *  b\n');
    expect(verifies(base, '    *  b', block)).toBe(false);
  });

  it('checks several blocks in one output and returns only those that differ', () => {
    const output = '- a\n\nmiddle\n\n- c\n';
    const good = { at: 0, text: '- a', block: listAt('x\n\n- a\n') };
    const bad = { at: 12, text: '- c', block: listAt('x\n\n- see\n') };
    expect(mismatched(output, [good, bad], null)).toEqual([bad]);
  });
});
