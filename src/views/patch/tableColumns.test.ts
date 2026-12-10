import { describe, it, expect, vi } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { sameContent } from './sameContent';
import { columnSources, extremePairings, type Pair } from './tableColumns';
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

describe('the four extreme pairings tell an ambiguous anchoring', () => {
  // Every longest in-order pairing of equal labels, found by trying them all.
  function allLongest(a: number[], b: number[]): Pair[][] {
    let best: Pair[][] = [];
    let size = 0;
    const visit = (i: number, j: number, chosen: Pair[]) => {
      if (chosen.length > size) {
        size = chosen.length;
        best = [];
      }
      if (chosen.length === size) best.push([...chosen]);
      for (let x = i; x < a.length; x++) {
        for (let y = j; y < b.length; y++) {
          if (a[x] === b[y]) visit(x + 1, y + 1, [...chosen, [x, y]]);
        }
      }
    };
    visit(0, 0, []);
    const distinct = new Map(best.map((p) => [JSON.stringify(p), p]));
    return [...distinct.values()];
  }

  // A small seeded generator (mulberry32), so a failure can be replayed.
  function random(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('agrees with trying every longest pairing, on thousands of small tables', () => {
    const next = random(20261209);
    const int = (below: number) => Math.floor(next() * below);
    for (let round = 0; round < 3000; round++) {
      const labels = 1 + int(3);
      const a = Array.from({ length: int(7) }, () => int(labels));
      const b = Array.from({ length: int(7) }, () => int(labels));
      const truth = allLongest(a, b);
      const [anchors, ...others] = extremePairings(a.length, b.length, (j, k) => a[j] === b[k]);
      const ambiguous = others.some((o) => JSON.stringify(o) !== JSON.stringify(anchors));
      const where = `${JSON.stringify(a)} / ${JSON.stringify(b)}`;
      expect(ambiguous, where).toBe(truth.length > 1);
      expect(truth.map((p) => JSON.stringify(p)), where).toContain(JSON.stringify(anchors));
    }
  });
});
