export type AlignStep =
  | { kind: 'keep'; base: number; next: number }
  | { kind: 'change'; base: number; next: number }
  | { kind: 'insert'; next: number }
  | { kind: 'delete'; base: number }

type Span = [from: number, to: number]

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
  const n = b1 - b0
  const m = n1 - n0
  // lcs[i][j] = longest common subsequence of base[b0 + i..b1] and next[n0 + j..n1]
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = same(base[b0 + i], next[n0 + j])
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  let i = 0
  let j = 0
  let runBase = 0
  let runNext = 0
  while (i < n && j < m) {
    if (same(base[b0 + i], next[n0 + j]) && lcs[i][j] === lcs[i + 1][j + 1] + 1) {
      gap([b0 + runBase, b0 + i], [n0 + runNext, n0 + j])
      match(b0 + i, n0 + j)
      i++
      j++
      runBase = i
      runNext = j
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      i++
    } else {
      j++
    }
  }
  gap([b0 + runBase, b1], [n0 + runNext, n1])
}

const SIMILAR = 0.5

/**
 * Pairs `base` with `next` in order: equal children are kept; within each
 * run of unequal ones, children that `pairable` allows are paired as a
 * change, and the rest are deleted and inserted. With a `score`, a run
 * first pairs, in order, the children that score as similar; what is left
 * between them is paired by position only when both sides have the same
 * count, so an edit next to a deletion is not taken for the deleted child.
 */
export function alignChildren<T>(
  base: readonly T[],
  next: readonly T[],
  same: (a: T, b: T) => boolean,
  pairable: (a: T, b: T) => boolean = () => true,
  score?: (a: T, b: T) => number,
): AlignStep[] {
  const steps: AlignStep[] = []
  const replace = ([d0, d1]: Span, [i0, i1]: Span) => {
    for (let k = d0; k < d1; k++) steps.push({ kind: 'delete', base: k })
    for (let k = i0; k < i1; k++) steps.push({ kind: 'insert', next: k })
  }
  const pairInOrder = (b: Span, n: Span) =>
    walk(base, next, b, n, pairable, (i, j) => steps.push({ kind: 'change', base: i, next: j }), replace)
  const pairLeftover = (b: Span, n: Span) => (b[1] - b[0] === n[1] - n[0] ? pairInOrder(b, n) : replace(b, n))
  const pairRun = (b: Span, n: Span) => {
    if (!score) return pairInOrder(b, n)
    let bi = b[0]
    let nj = n[0]
    for (let i = b[0]; i < b[1]; i++) {
      for (let j = nj; j < n[1]; j++) {
        if (!pairable(base[i], next[j]) || score(base[i], next[j]) < SIMILAR) continue
        pairLeftover([bi, i], [nj, j])
        steps.push({ kind: 'change', base: i, next: j })
        bi = i + 1
        nj = j + 1
        break
      }
    }
    pairLeftover([bi, b[1]], [nj, n[1]])
  }
  walk(base, next, [0, base.length], [0, next.length], same, (i, j) => steps.push({ kind: 'keep', base: i, next: j }), pairRun)
  return steps
}
