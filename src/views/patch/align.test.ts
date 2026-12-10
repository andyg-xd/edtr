import { describe, expect, it } from 'vitest'
import { alignChildren } from './align'

const eq = (a: string, b: string) => a === b

describe('alignChildren', () => {
  it('keeps unchanged children', () => {
    expect(alignChildren(['a', 'b', 'c'], ['a', 'b', 'c'], eq)).toEqual([
      { kind: 'keep', base: 0, next: 0 },
      { kind: 'keep', base: 1, next: 1 },
      { kind: 'keep', base: 2, next: 2 },
    ])
  })

  it('marks one edited child as change', () => {
    expect(alignChildren(['a', 'b', 'c'], ['a', 'B', 'c'], eq)).toEqual([
      { kind: 'keep', base: 0, next: 0 },
      { kind: 'change', base: 1, next: 1 },
      { kind: 'keep', base: 2, next: 2 },
    ])
  })

  it('detects an insert in the middle', () => {
    expect(alignChildren(['a', 'c'], ['a', 'b', 'c'], eq)).toEqual([
      { kind: 'keep', base: 0, next: 0 },
      { kind: 'insert', next: 1 },
      { kind: 'keep', base: 1, next: 2 },
    ])
  })

  it('detects a delete in the middle', () => {
    expect(alignChildren(['a', 'b', 'c'], ['a', 'c'], eq)).toEqual([
      { kind: 'keep', base: 0, next: 0 },
      { kind: 'delete', base: 1 },
      { kind: 'keep', base: 2, next: 1 },
    ])
  })

  it('pairs an edit and then inserts the extra child', () => {
    expect(alignChildren(['a', 'b'], ['a', 'B', 'x'], eq)).toEqual([
      { kind: 'keep', base: 0, next: 0 },
      { kind: 'change', base: 1, next: 1 },
      { kind: 'insert', next: 2 },
    ])
  })

  it('pairs the earliest base index first among duplicates', () => {
    expect(alignChildren(['a', 'a', 'b'], ['a', 'b'], eq)).toEqual([
      { kind: 'keep', base: 0, next: 0 },
      { kind: 'delete', base: 1 },
      { kind: 'keep', base: 2, next: 1 },
    ])
  })

  it('inserts into an empty base', () => {
    expect(alignChildren([], ['a'], eq)).toEqual([{ kind: 'insert', next: 0 }])
  })

  it('does not mutate its inputs', () => {
    const base = ['a', 'b']
    const next = ['a', 'c']
    alignChildren(base, next, eq)
    expect(base).toEqual(['a', 'b'])
    expect(next).toEqual(['a', 'c'])
  })
  describe('with a pairable test', () => {
    type Kid = { type: string; text: string }
    const kid = (type: string, text: string): Kid => ({ type, text })
    const same = (a: Kid, b: Kid) => a.type === b.type && a.text === b.text
    const sameType = (a: Kid, b: Kid) => a.type === b.type

    it('never pairs a paragraph with a blockquote', () => {
      expect(alignChildren([kid('paragraph', 'a')], [kid('blockquote', 'a')], same, sameType)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'insert', next: 0 },
      ])
    })

    it('deletes a paragraph and pairs the edited quote after it', () => {
      const base = [kid('paragraph', 'p'), kid('blockquote', 'q')]
      expect(alignChildren(base, [kid('blockquote', 'Q')], same, sameType)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'change', base: 1, next: 0 },
      ])
    })

    it('inserts a paragraph and pairs the edited quote after it', () => {
      const next = [kid('paragraph', 'p'), kid('blockquote', 'Q')]
      expect(alignChildren([kid('blockquote', 'q')], next, same, sameType)).toEqual([
        { kind: 'insert', next: 0 },
        { kind: 'change', base: 0, next: 1 },
      ])
    })

    it('pairs same-type children around a kept one', () => {
      const base = [kid('paragraph', 'a'), kid('heading', 'h'), kid('blockquote', 'q')]
      const next = [kid('blockquote', 'Q'), kid('heading', 'h'), kid('paragraph', 'A')]
      expect(alignChildren(base, next, same, sameType)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'insert', next: 0 },
        { kind: 'keep', base: 1, next: 1 },
        { kind: 'delete', base: 2 },
        { kind: 'insert', next: 2 },
      ])
    })

    it('pairs as before when every pair is allowed', () => {
      expect(alignChildren(['a', 'b'], ['A', 'B', 'x'], eq, () => true)).toEqual([
        { kind: 'change', base: 0, next: 0 },
        { kind: 'change', base: 1, next: 1 },
        { kind: 'insert', next: 2 },
      ])
    })
  })
  describe('with a similarity score', () => {
    // Shares a first letter: enough to count as the same child edited.
    const score = (a: string, b: string) => (a[0] === b[0] ? 1 : 0)

    it('pairs a scored match across a run of unequal length', () => {
      expect(alignChildren(['one', 'four', 'three'], ['one', 'threes'], eq, () => true, score)).toEqual([
        { kind: 'keep', base: 0, next: 0 },
        { kind: 'delete', base: 1 },
        { kind: 'change', base: 2, next: 1 },
      ])
    })

    it('still pairs an equal-length run by position whatever the score', () => {
      expect(alignChildren(['a', 'b'], ['x', 'y'], eq, () => true, score)).toEqual([
        { kind: 'change', base: 0, next: 0 },
        { kind: 'change', base: 1, next: 1 },
      ])
    })

    it('deletes and inserts an unequal run with no scored match', () => {
      expect(alignChildren(['one', 'two'], ['zzz'], eq, () => true, score)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'delete', base: 1 },
        { kind: 'insert', next: 0 },
      ])
    })

    it('never pairs a scored match that is not pairable', () => {
      expect(alignChildren(['one', 'two'], ['once'], eq, (a, b) => a.length === b.length, score)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'delete', base: 1 },
        { kind: 'insert', next: 0 },
      ])
    })

    it('emits base and next indices in increasing order', () => {
      const steps = alignChildren(['k', 'a1', 'b1', 'm', 'c1', 'd1', 'e1'], ['n0', 'k', 'b2', 'm', 'x', 'e2', 'z'], eq, () => true, score)!
      const bases = steps.flatMap((s) => (s.kind === 'insert' ? [] : [s.base]))
      const nexts = steps.flatMap((s) => (s.kind === 'delete' ? [] : [s.next]))
      expect(bases).toEqual([0, 1, 2, 3, 4, 5, 6])
      expect(nexts).toEqual([0, 1, 2, 3, 4, 5, 6])
      expect(steps).toContainEqual({ kind: 'change', base: 2, next: 2 })
      expect(steps).toContainEqual({ kind: 'change', base: 6, next: 5 })
    })
  })
  describe('with a similarity score, choosing the best pairing', () => {
    // The share of the longer string covered by the common prefix.
    const prefixScore = (a: string, b: string) => {
      let k = 0
      while (k < a.length && k < b.length && a[k] === b[k]) k++
      return k / Math.max(a.length, b.length)
    }

    it('pairs the most similar child, not the first similar one', () => {
      expect(alignChildren(['abc', 'abcd'], ['abcd!', 'zz'], eq, () => true, prefixScore)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'change', base: 1, next: 0 },
        { kind: 'insert', next: 1 },
      ])
    })

    it('pairs the later of two equally similar children', () => {
      expect(alignChildren(['abc', 'abc'], ['abcd'], eq, () => true, prefixScore)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'change', base: 1, next: 0 },
      ])
    })

    it('skips scoring a run with too many pairs and deletes and inserts its unequal counts', () => {
      const base = Array.from({ length: 101 }, (_, i) => `b${i}`)
      const next = Array.from({ length: 100 }, (_, i) => `n${i}`)
      let calls = 0
      const score = (a: string, b: string) => {
        calls++
        return a === 'b100' && b === 'n0' ? 1 : 0
      }
      const steps = alignChildren(base, next, eq, () => true, score)
      expect(calls).toBe(0)
      expect(steps).toEqual([
        ...base.map((_, i) => ({ kind: 'delete', base: i })),
        ...next.map((_, i) => ({ kind: 'insert', next: i })),
      ])
    })

    it('skips scoring a run with too much text', () => {
      let calls = 0
      const score = () => {
        calls++
        return 1
      }
      const size = () => 150_000
      expect(alignChildren(['a', 'b'], ['c'], eq, () => true, score, size)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'delete', base: 1 },
        { kind: 'insert', next: 0 },
      ])
      expect(alignChildren(['a'], ['c'], eq, () => true, score, size)).toEqual([{ kind: 'change', base: 0, next: 0 }])
      expect(calls).toBe(0)
    })
  })
  describe('trimming the equal ends', () => {
    it('compares only the ends and the children between them', () => {
      const base = Array.from({ length: 3000 }, (_, i) => `c${i}`)
      const next = base.map((c, i) => (i === 1500 ? 'edited' : c))
      let calls = 0
      const steps = alignChildren(base, next, (a, b) => {
        calls++
        return a === b
      })!
      expect(steps.filter((s) => s.kind !== 'keep')).toEqual([{ kind: 'change', base: 1500, next: 1500 }])
      expect(calls).toBeLessThan(10_000)
    })

    it('keeps the earlier of two equal children when trimming both ends', () => {
      expect(alignChildren(['a', 'x', 'a'], ['a'], eq)).toEqual([
        { kind: 'keep', base: 0, next: 0 },
        { kind: 'delete', base: 1 },
        { kind: 'delete', base: 2 },
      ])
    })

    it('gives up on more than a million pairs between the equal ends', () => {
      const base = ['same', ...Array.from({ length: 1001 }, (_, i) => `b${i}`), 'end']
      const next = ['same', ...Array.from({ length: 1000 }, (_, i) => `n${i}`), 'end']
      expect(alignChildren(base, next, eq)).toBeNull()
      expect(alignChildren(base.slice(0, 1000), next.slice(0, 1000), eq)).not.toBeNull()
    })
  })
  describe('with a text, joining two children', () => {
    const text = (s: string) => s
    // Shares a first letter: enough to count as the same child edited.
    const score = (a: string, b: string) => (a[0] === b[0] ? 1 : 0)

    it('pairs two joined children with the first, whichever the score prefers', () => {
      const firstLetter = (a: string, b: string) => (a[0] === b[0] ? 1 : 0.6)
      expect(alignChildren(['Short', 'a much longer second item'], ['Shorta much longer second item'], eq, () => true, firstLetter, undefined, text)).toEqual([
        { kind: 'change', base: 0, next: 0 },
        { kind: 'delete', base: 1 },
      ])
      const longer = (a: string, b: string) => (b.endsWith(a) ? 1 : 0.6)
      expect(alignChildren(['Short', 'a much longer second item'], ['Shorta much longer second item'], eq, () => true, longer, undefined, text)).toEqual([
        { kind: 'change', base: 0, next: 0 },
        { kind: 'delete', base: 1 },
      ])
    })

    it('finds a join among other changes in the same run', () => {
      const suffix = (a: string, b: string) => (b.endsWith(a) ? 1 : 0)
      expect(alignChildren(['k', 'xa', 'yb', 'zc', 'm'], ['k', 'Xa', 'ybzc', 'm'], eq, () => true, suffix, undefined, text)).toEqual([
        { kind: 'keep', base: 0, next: 0 },
        { kind: 'change', base: 1, next: 1 },
        { kind: 'change', base: 2, next: 2 },
        { kind: 'delete', base: 3 },
        { kind: 'keep', base: 4, next: 3 },
      ])
    })

    it('is not a join when either child has no text', () => {
      expect(alignChildren(['', 'ab'], ['ab!'], eq, () => true, score, undefined, text)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'change', base: 1, next: 0 },
      ])
    })

    it('never joins into a child it may not pair with', () => {
      expect(alignChildren(['ab', 'cd'], ['abcd'], eq, (a) => a !== 'ab', score, undefined, text)).toEqual([
        { kind: 'delete', base: 0 },
        { kind: 'delete', base: 1 },
        { kind: 'insert', next: 0 },
      ])
    })
  })
})
