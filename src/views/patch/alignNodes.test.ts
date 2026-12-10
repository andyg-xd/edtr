import { describe, expect, it } from 'vitest';
import { liveSchema } from '../liveSchema';
import { alignNodes } from './alignNodes';

const paragraph = (text: string) => liveSchema.nodes.paragraph.create(null, liveSchema.text(text));
const item = (i: number, mark: string) =>
  liveSchema.nodes.listItem.create(null, [
    paragraph(`item ${i}${mark}`),
    liveSchema.nodes.bulletList.create(
      null,
      Array.from({ length: 20 }, (_, j) => liveSchema.nodes.listItem.create(null, paragraph(`sub ${i}.${j}${mark}`))),
    ),
  ]);

describe('alignNodes', () => {
  it('pairs a hundred edited items with twenty sub-items each, one deleted, well within a save', () => {
    const base = liveSchema.nodes.bulletList.create(null, Array.from({ length: 100 }, (_, i) => item(i, '')));
    const next = liveSchema.nodes.bulletList.create(
      null,
      Array.from({ length: 100 }, (_, i) => item(i, '!')).filter((_, i) => i !== 50),
    );
    const started = performance.now();
    const steps = alignNodes(base, next)!;
    const took = performance.now() - started;
    expect(steps.filter((s) => s.kind === 'change')).toHaveLength(99);
    expect(steps).toContainEqual({ kind: 'delete', base: 50 });
    expect(took).toBeLessThan(500);
  });
});
