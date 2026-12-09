import { describe, expect, it } from 'vitest';
import { liveSchema } from '../liveSchema';
import { bigramDice, signature } from './similarity';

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

describe('signature', () => {
  const image = (src: string, alt: string | null) =>
    liveSchema.nodes.paragraph.create({ srcFrom: 3, srcTo: 9, blockId: 'b1' }, liveSchema.nodes.image.create({ src, alt, displaySrc: 'x' }));

  it('tells apart children that differ only in attributes', () => {
    expect(signature(image('a.png', null))).not.toBe(signature(image('b.png', null)));
    expect(signature(image('a.png', null))).not.toBe(signature(image('a.png', 'A')));
  });

  it('ignores where a child sits in the source and its render-only address', () => {
    const moved = liveSchema.nodes.paragraph.create(null, liveSchema.nodes.image.create({ src: 'a.png', alt: null }));
    expect(signature(image('a.png', null))).toBe(signature(moved));
  });
});
