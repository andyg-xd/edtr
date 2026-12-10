import type { Node as PMNode } from 'prosemirror-model';
import { alignChildren, type AlignStep } from './align';
import { sameContent } from './sameContent';
import { bigramDice, signature } from './similarity';

// The editor stores a column's alignment on each of its cells, and the header flag on the first row's.
export const IGNORE_CELL_ATTRS = { ignoreCellAttrs: true };

/** For an edited column, the original column it came from, null for a new one, undefined when it cannot be told. */
export type ColumnSource = (k: number) => number | null | undefined;

export type Pair = [number, number];

interface Column {
  index: number;
  text: string;
}

/** Each column's alignment, read off the table's first row. */
export const aligns = (table: PMNode): (string | null)[] => {
  const out: (string | null)[] = [];
  table.child(0).forEach((cell) => out.push(cell.attrs.align as string | null));
  return out;
};

/** Each column's cells, top to bottom, as a reader sees them. */
function columnTexts(table: PMNode): string[] {
  const texts: string[] = [];
  for (let j = 0; j < table.child(0).childCount; j++) {
    const cells: string[] = [];
    table.forEach((row) => cells.push(j < row.childCount ? signature(row.child(j)) : ''));
    texts.push(cells.join('\n'));
  }
  return texts;
}

/**
 * A longest in-order pairing of `n` and `m` items under `eq`, matching each
 * pair as early as it can; when a skip is needed, `baseFirst` skips an item
 * of `n` before one of `m`.
 */
function earliestPairs(n: number, m: number, eq: (j: number, k: number) => boolean, baseFirst: boolean): Pair[] {
  // lcs[j][k] = longest pairing of items j.. and k..
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let j = n - 1; j >= 0; j--) {
    for (let k = m - 1; k >= 0; k--) lcs[j][k] = eq(j, k) ? lcs[j + 1][k + 1] + 1 : Math.max(lcs[j + 1][k], lcs[j][k + 1]);
  }
  const pairs: Pair[] = [];
  let j = 0;
  let k = 0;
  while (j < n && k < m) {
    if (eq(j, k) && lcs[j][k] === lcs[j + 1][k + 1] + 1) {
      pairs.push([j++, k++]);
    } else if (baseFirst ? lcs[j + 1][k] === lcs[j][k] : lcs[j][k + 1] !== lcs[j][k]) {
      j++;
    } else {
      k++;
    }
  }
  return pairs;
}

/** Every extreme longest pairing: earliest and latest, each skipping either side first. Two that differ mean it is ambiguous. */
export function extremePairings(n: number, m: number, eq: (j: number, k: number) => boolean): Pair[][] {
  const latest = (baseFirst: boolean) =>
    earliestPairs(n, m, (j, k) => eq(n - 1 - j, m - 1 - k), baseFirst)
      .map(([j, k]): Pair => [n - 1 - j, m - 1 - k])
      .reverse();
  return [earliestPairs(n, m, eq, true), earliestPairs(n, m, eq, false), latest(true), latest(false)];
}

const samePairs = (a: Pair[], b: Pair[]) => a.length === b.length && a.every(([j, k], i) => j === b[i][0] && k === b[i][1]);

/**
 * Pairs whole columns, so that every row agrees on which column was added
 * or removed even where its own cells are empty. Anchors are the columns
 * equal in alignment and in every paired row's cells. With the count
 * unchanged and at least as many columns equal in place as there are
 * anchors, nothing moved. Otherwise anchors that could be placed more than
 * one way, or a run between them that both loses and gains a column, cannot
 * be told apart: null. Within a run, columns pair by the share of paired
 * rows whose cells are equal; a matching header, then their text, only
 * break ties within one row's share. A cell past the header's width keeps
 * its index only when no column moved.
 */
export function columnSources(base: PMNode, next: PMNode, rowSteps: readonly AlignStep[]): ColumnSource | null {
  const pairs: Pair[] = [];
  for (const step of rowSteps) if (step.kind === 'keep' || step.kind === 'change') pairs.push([step.base, step.next]);
  // A cell missing from both rows (a short row) counts as equal.
  const equalIn = ([b, n]: Pair, j: number, k: number): boolean => {
    const x = j < base.child(b).childCount ? base.child(b).child(j) : null;
    const y = k < next.child(n).childCount ? next.child(n).child(k) : null;
    return x && y ? sameContent(x, y, IGNORE_CELL_ATTRS) : x === y;
  };
  const counted = new Map<string, number>();
  const agreeing = (j: number, k: number): number => {
    const key = `${j},${k}`;
    let n = counted.get(key);
    if (n === undefined) {
      n = pairs.filter((pair) => equalIn(pair, j, k)).length;
      counted.set(key, n);
    }
    return n;
  };
  const was = aligns(base);
  const now = aligns(next);
  const equal = (j: number, k: number) => was[j] === now[k] && pairs.length > 0 && agreeing(j, k) === pairs.length;

  const map: (number | null)[] = new Array<number | null>(now.length).fill(null);
  const done = (): ColumnSource => {
    const unmoved = map.length === was.length && map.every((j, k) => j === k);
    return (k) => (k < map.length ? map[k] : unmoved ? k : undefined);
  };

  const sameCount = was.length === now.length;
  const inPlace = sameCount ? was.filter((_, k) => equal(k, k)).length : 0;
  const pairInPlace = () => {
    map.forEach((_, k) => (map[k] = k));
    return done();
  };
  // Anchoring every column can only pair each in place, so with at most one column unequal in
  // place the anchors cannot outnumber the columns equal in place, and need not be looked for.
  if (sameCount && inPlace >= was.length - 1) return pairInPlace();
  const [anchors, ...others] = extremePairings(was.length, now.length, equal);
  if (sameCount && inPlace >= anchors.length) return pairInPlace();
  if (others.some((other) => !samePairs(other, anchors))) return null;

  const texts = (table: PMNode) => columnTexts(table).map((text, index): Column => ({ index, text }));
  const baseColumns = texts(base);
  const nextColumns = texts(next);
  const headerPaired = pairs.some(([b, n]) => b === 0 && n === 0);
  const score = (a: Column, b: Column): number => {
    const share = pairs.length ? agreeing(a.index, b.index) / pairs.length : 0;
    if (share < 0.5) return 0;
    const header = headerPaired && equalIn([0, 0], a.index, b.index) ? 2 : 0;
    return share + (0.001 * (bigramDice(a.text, b.text) + header)) / 3 / (pairs.length + 1);
  };
  let j0 = 0;
  let k0 = 0;
  for (const [j1, k1] of [...anchors, [was.length, now.length] as Pair]) {
    const run = alignChildren(baseColumns.slice(j0, j1), nextColumns.slice(k0, k1), () => false, () => true, score, (c) => c.text.length);
    if (!run) return null;
    if (run.some((step) => step.kind === 'insert') && run.some((step) => step.kind === 'delete')) return null;
    for (const step of run) if (step.kind === 'change') map[k0 + step.next] = j0 + step.base;
    if (j1 < was.length) map[k1] = j1;
    j0 = j1 + 1;
    k0 = k1 + 1;
  }
  return done();
}
