import { describe, expect, it } from 'vitest';
import { liveSchema } from '../liveSchema';
import { bigramDice, contentSimilarity, signature } from './similarity';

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

describe('signature leads with text', () => {
  const item = (checked: boolean | null, text: string) =>
    liveSchema.nodes.listItem.create({ checked }, liveSchema.nodes.paragraph.create(null, liveSchema.text(text)));

  it('holds the text and no type names or block attributes', () => {
    expect(signature(item(true, 'Buy milk'))).toBe('Buy milk');
  });

  it('holds a link\'s address', () => {
    const link = liveSchema.marks.link.create({ href: 'a.md' });
    const para = liveSchema.nodes.paragraph.create(null, liveSchema.text('docs', [link]));
    expect(signature(para)).toContain('a.md');
  });

  it('breaks a near-tie toward the child whose block attributes match', () => {
    const edited = item(false, 'Buy milk!');
    expect(contentSimilarity(item(false, 'Buy milk'), edited)).toBeGreaterThan(contentSimilarity(item(true, 'Buy milk'), edited));
  });

  it('scores unrelated short items as unlike', () => {
    expect(contentSimilarity(item(null, 'beta'), item(null, 'gamma'))).toBeLessThan(0.5);
  });
});
