import { describe, it, expect, vi } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { sameContent } from './sameContent';
import { columnSources } from './tableColumns';
import type { AlignStep } from './align';

vi.mock('./sameContent', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sameContent')>();
  return { sameContent: vi.fn(real.sameContent) };
});

function tableOf(src: string): PMNode {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc.child(0);
}

const COLS = 20;
const ROWS = 300;
const table = (cell: (r: number, c: number) => string) =>
  '|' + Array.from({ length: COLS }, (_, c) => ` h${c} `).join('|') + '|\n' +
  '|' + '---|'.repeat(COLS) + '\n' +
  Array.from({ length: ROWS }, (_, r) => '|' + Array.from({ length: COLS }, (_, c) => ` ${cell(r, c)} `).join('|') + '|').join('\n') + '\n';

const inPlace = (rows: number): AlignStep[] => Array.from({ length: rows }, (_, i) => ({ kind: 'keep', base: i, next: i }));

describe('columnSources with no column added, removed or moved', () => {
  const base = tableOf(table((r, c) => `r${r}c${c}`));

  it('pairs every column in place without comparing it with the others', () => {
    const next = tableOf(table((r, c) => (r === 150 && c === 7 ? 'edited' : `r${r}c${c}`)));
    const steps = inPlace(ROWS + 1).map((s, i): AlignStep => (i === 151 ? { kind: 'change', base: i, next: i } : s));
    vi.mocked(sameContent).mockClear();
    const source = columnSources(base, next, steps)!;
    expect(Array.from({ length: COLS }, (_, k) => source(k))).toEqual(Array.from({ length: COLS }, (_, k) => k));
    expect(vi.mocked(sameContent).mock.calls.length).toBeLessThanOrEqual(COLS * (ROWS + 1));
  });

  it('pairs every column in place when only rows were removed', () => {
    const next = tableOf(table((r, c) => `r${r}c${c}`).replace('| r5c0 ', '| gone ').split('\n').filter((line) => !line.startsWith('| gone ')).join('\n'));
    const steps: AlignStep[] = [...inPlace(6), { kind: 'delete', base: 6 }, ...Array.from({ length: ROWS - 6 }, (_, i): AlignStep => ({ kind: 'keep', base: i + 7, next: i + 6 }))];
    vi.mocked(sameContent).mockClear();
    const source = columnSources(base, next, steps)!;
    expect(Array.from({ length: COLS }, (_, k) => source(k))).toEqual(Array.from({ length: COLS }, (_, k) => k));
    expect(vi.mocked(sameContent).mock.calls.length).toBeLessThanOrEqual(COLS * ROWS);
  });
});
