import { describe, expect, it } from 'vitest';
import { bigramDice } from './similarity';

describe('bigramDice', () => {
  it('is 1 for equal text, including two empty strings', () => {
    expect(bigramDice('three', 'three')).toBe(1);
    expect(bigramDice('', '')).toBe(1);
  });

  it('scores shared letter pairs', () => {
    expect(bigramDice('three', 'threes')).toBeCloseTo(8 / 9);
    expect(bigramDice('night', 'nacht')).toBeCloseTo(2 / 8);
  });

  it('counts a repeated pair only as often as both texts hold it', () => {
    expect(bigramDice('aaa', 'aa')).toBeCloseTo(2 / 3);
  });

  it('is 0 when a text is too short to share a pair', () => {
    expect(bigramDice('a', 'ab')).toBe(0);
  });
});
