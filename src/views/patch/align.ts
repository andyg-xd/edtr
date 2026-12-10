export type AlignStep =
  | { kind: 'keep'; base: number; next: number }
  | { kind: 'change'; base: number; next: number }
  | { kind: 'insert'; next: number }
  | { kind: 'delete'; base: number };

type Span = [from: number, to: number];

// The three longest-pairing walks break ties differently on purpose. `walk` keeps the
// earliest equal child, so of two identical children the first one stays. `bestPairs`
// gives an exact score tie to the later base child, which is the original of an edited
// child that follows a deletion. `tableColumns` walks both ways and calls any
// disagreement ambiguous, since a column pairing it cannot tell apart is not guessed.

/**
 * Walks the longest common subsequence of `base[b]` and `next[n]` under
 * `same`, calling `match` for each paired index and `gap` for each run of
 * unpaired indices between them (possibly empty), in order.
 */
function walk<T>(
  base: readonly T[],
  next: readonly T[],
  [b0, b1]: Span,
  [n0, n1]: Span,
  same: (a: T, b: T) => boolean,
  match: (i: number, j: number) => void,
  gap: (b: Span, n: Span) => void,
): void {
  const n = b1 - b0;
  const m = n1 - n0;
  // lcs[i][j] = longest common subsequence of base[b0 + i..b1] and next[n0 + j..n1]
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = same(base[b0 + i], next[n0 + j])
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  let i = 0;
  let j = 0;
  let runBase = 0;
  let runNext = 0;
  while (i < n && j < m) {
    if (same(base[b0 + i], next[n0 + j]) && lcs[i][j] === lcs[i + 1][j + 1] + 1) {
      gap([b0 + runBase, b0 + i], [n0 + runNext, n0 + j]);
      match(b0 + i, n0 + j);
      i++;
      j++;
      runBase = i;
      runNext = j;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  gap([b0 + runBase, b1], [n0 + runNext, n1]);
}

// Past this many pairs between the children that differ, aligning them would hold up the save.
const MAX_ALIGNED_PAIRS = 1_000_000;
const SIMILAR = 0.5;
// Scoring a run costs one score per pair of its children and reads all their text; past
// these limits the run is paired as if nothing in it scored as similar.
const MAX_SCORED_PAIRS = 10_000;
const MAX_SCORED_TEXT = 200_000;

/**
 * The in-order pairs of similar, pairable children in a run with the
 * largest total score. On an exact tie the later base child is paired.
 */
function bestPairs<T>(
  base: readonly T[],
  next: readonly T[],
  [b0, b1]: Span,
  [n0, n1]: Span,
  pairable: (a: T, b: T) => boolean,
  score: (a: T, b: T) => number,
): [number, number][] {
  const n = b1 - b0;
  const m = n1 - n0;
  const s: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: m }, (_, j) => {
      if (!pairable(base[b0 + i], next[n0 + j])) return 0;
      const v = score(base[b0 + i], next[n0 + j]);
      return v >= SIMILAR ? v : 0;
    }),
  );
  // best[i][j] = largest total over base[b0 + i..b1] and next[n0 + j..n1]
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s[i][j] > 0 ? s[i][j] + best[i + 1][j + 1] : 0);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (best[i + 1][j] === best[i][j]) {
      i++; // leaving this base child unpaired costs nothing, so a later one takes the pair
    } else if (s[i][j] > 0 && s[i][j] + best[i + 1][j + 1] === best[i][j]) {
      pairs.push([b0 + i, n0 + j]);
      i++;
      j++;
    } else {
      j++;
    }
  }
  return pairs;
}

/**
 * Pairs `base` with `next` in order: equal children are kept; within each
 * run of unequal ones, children that `pairable` allows are paired as a
 * change, and the rest are deleted and inserted. With a `text`, a new child
 * whose text is one original child's followed by the next one's is those
 * two joined, as Backspace leaves them: it pairs with the first, whatever
 * the score, and the second is deleted. With a `score`, a run then pairs
 * the similar children that give the largest total score;
 * what is left between them is paired by position only when both sides
 * have the same count, so an edit next to a deletion is not taken for the
 * deleted child. `size` is what scoring a child costs; a run
 * whose pairs or total size pass the limits is not scored. Null when the
 * children between the equal ones at either end are too many to align.
 */
export function alignChildren<T>(
  base: readonly T[],
  next: readonly T[],
  same: (a: T, b: T) => boolean,
  pairable: (a: T, b: T) => boolean = () => true,
  score?: (a: T, b: T) => number,
  size: (x: T) => number = () => 0,
  text?: (x: T) => string,
): AlignStep[] | null {
  // The equal children at the start are matched first, so of two equal ones the earlier stays.
  let head = 0;
  while (head < base.length && head < next.length && same(base[head], next[head])) head++;
  let tail = 0;
  while (
    head + tail < base.length &&
    head + tail < next.length &&
    same(base[base.length - 1 - tail], next[next.length - 1 - tail])
  ) {
    tail++;
  }
  if ((base.length - head - tail) * (next.length - head - tail) > MAX_ALIGNED_PAIRS) return null;

  const steps: AlignStep[] = [];
  const keep = (i: number, j: number) => steps.push({ kind: 'keep', base: i, next: j });
  const replace = ([d0, d1]: Span, [i0, i1]: Span) => {
    for (let k = d0; k < d1; k++) steps.push({ kind: 'delete', base: k });
    for (let k = i0; k < i1; k++) steps.push({ kind: 'insert', next: k });
  };
  const pairInOrder = (b: Span, n: Span) =>
    walk(base, next, b, n, pairable, (i, j) => steps.push({ kind: 'change', base: i, next: j }), replace);
  const pairLeftover = (b: Span, n: Span) => (b[1] - b[0] === n[1] - n[0] ? pairInOrder(b, n) : replace(b, n));
  const scorable = ([b0, b1]: Span, [n0, n1]: Span) => {
    if ((b1 - b0) * (n1 - n0) > MAX_SCORED_PAIRS) return false;
    let total = 0;
    for (let i = b0; i < b1; i++) total += size(base[i]);
    for (let j = n0; j < n1; j++) total += size(next[j]);
    return total <= MAX_SCORED_TEXT;
  };
  const pairScored = (b: Span, n: Span) => {
    if (!score) return pairInOrder(b, n);
    if (!scorable(b, n)) return pairLeftover(b, n);
    let bi = b[0];
    let nj = n[0];
    for (const [i, j] of bestPairs(base, next, b, n, pairable, score)) {
      pairLeftover([bi, i], [nj, j]);
      steps.push({ kind: 'change', base: i, next: j });
      bi = i + 1;
      nj = j + 1;
    }
    pairLeftover([bi, b[1]], [nj, n[1]]);
  };

  const baseText: string[] = [];
  const nextText: string[] = [];
  const textOf = (xs: readonly T[], memo: string[], i: number) => (memo[i] ??= text!(xs[i]));
  // In order, each new child that is two adjacent originals joined, both with text.
  const joins = ([b0, b1]: Span, [n0, n1]: Span): [number, number][] => {
    const pairs: [number, number][] = [];
    if (!text) return pairs;
    let from = b0;
    for (let j = n0; j < n1; j++) {
      const joined = textOf(next, nextText, j);
      for (let i = from; i + 1 < b1; i++) {
        const first = textOf(base, baseText, i);
        const second = textOf(base, baseText, i + 1);
        if (
          first !== '' &&
          second !== '' &&
          joined.length === first.length + second.length &&
          joined === first + second &&
          pairable(base[i], next[j])
        ) {
          pairs.push([i, j]);
          from = i + 2;
          break;
        }
      }
    }
    return pairs;
  };
  const pairRun = (b: Span, n: Span) => {
    let bi = b[0];
    let nj = n[0];
    for (const [i, j] of joins(b, n)) {
      pairScored([bi, i], [nj, j]);
      steps.push({ kind: 'change', base: i, next: j }, { kind: 'delete', base: i + 1 });
      bi = i + 2;
      nj = j + 1;
    }
    pairScored([bi, b[1]], [nj, n[1]]);
  };

  for (let k = 0; k < head; k++) keep(k, k);
  walk(base, next, [head, base.length - tail], [head, next.length - tail], same, keep, pairRun);
  for (let k = tail; k > 0; k--) keep(base.length - k, next.length - k);
  return steps;
}
