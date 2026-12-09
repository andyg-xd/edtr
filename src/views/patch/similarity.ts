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

// Where a node sits in the source, and the picture address derived from it, say nothing about its content.
const IGNORED = new Set(['srcFrom', 'srcTo', 'blockId', 'displaySrc']);
const signatures = new WeakMap<PMNode, string>();

/** A node's content as text: its text, plus every node's type and attributes (a picture's address, a box's tick). */
export function signature(node: PMNode): string {
  if (node.isText) return node.text ?? '';
  let sig = signatures.get(node);
  if (sig === undefined) {
    const attrs = Object.entries(node.attrs).filter(([key]) => !IGNORED.has(key));
    sig = `\u0000${node.type.name}${JSON.stringify(Object.fromEntries(attrs))}`;
    node.forEach((child) => (sig += signature(child)));
    signatures.set(node, sig);
  }
  return sig;
}

/** How alike two nodes are, for telling an edited child from a replaced one. */
export const contentSimilarity = (a: PMNode, b: PMNode): number => bigramDice(signature(a), signature(b));
