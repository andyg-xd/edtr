export type AlignStep =
  | { kind: 'keep'; base: number; next: number }
  | { kind: 'change'; base: number; next: number }
  | { kind: 'insert'; next: number }
  | { kind: 'delete'; base: number }

export function alignChildren<T>(
  base: readonly T[],
  next: readonly T[],
  same: (a: T, b: T) => boolean,
): AlignStep[] {
  const n = base.length
  const m = next.length
  // lcs[i][j] = longest common subsequence of base[i..] and next[j..]
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = same(base[i], next[j])
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  const steps: AlignStep[] = []
  let i = 0
  let j = 0
  let runBase = i
  let runNext = j
  const flushRun = () => {
    const paired = Math.min(i - runBase, j - runNext)
    for (let k = 0; k < paired; k++) steps.push({ kind: 'change', base: runBase + k, next: runNext + k })
    for (let k = paired; k < i - runBase; k++) steps.push({ kind: 'delete', base: runBase + k })
    for (let k = paired; k < j - runNext; k++) steps.push({ kind: 'insert', next: runNext + k })
  }
  while (i < n && j < m) {
    if (same(base[i], next[j]) && lcs[i][j] === lcs[i + 1][j + 1] + 1) {
      flushRun()
      steps.push({ kind: 'keep', base: i, next: j })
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
  i = n
  j = m
  flushRun()
  return steps
}
