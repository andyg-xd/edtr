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
})
