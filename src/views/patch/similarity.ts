import type { Node as PMNode } from 'prosemirror-model';

function bigrams(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i + 1 < text.length; i++) {
    const pair = text.slice(i, i + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

/** The Dice coefficient of two texts' letter pairs, from 0 (none shared) to 1 (equal). */
export function bigramDice(a: string, b: string): number {
  if (a === b) return 1;
  const pa = bigrams(a);
  const pb = bigrams(b);
  const total = a.length - 1 + (b.length - 1);
  if (pa.size === 0 || pb.size === 0) return 0;
  let shared = 0;
  for (const [pair, n] of pa) shared += Math.min(n, pb.get(pair) ?? 0);
  return (2 * shared) / total;
}

/** How alike two nodes' text is, for telling an edited child from a replaced one. */
export const textSimilarity = (a: PMNode, b: PMNode): number => bigramDice(a.textContent, b.textContent);
