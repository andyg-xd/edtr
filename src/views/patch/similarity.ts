import type { Mark, Node as PMNode } from 'prosemirror-model';

type Bigrams = Map<string, number>;

function bigrams(text: string): Bigrams {
  const counts: Bigrams = new Map();
  for (let i = 0; i + 1 < text.length; i++) {
    const pair = text.slice(i, i + 2);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

function dice(a: string, pa: Bigrams, b: string, pb: Bigrams): number {
  if (a === b) return 1;
  if (pa.size === 0 || pb.size === 0) return 0;
  let shared = 0;
  for (const [pair, n] of pa) shared += Math.min(n, pb.get(pair) ?? 0);
  return (2 * shared) / (a.length - 1 + (b.length - 1));
}

/** The Dice coefficient of two texts' letter pairs, from 0 (none shared) to 1 (equal). */
export function bigramDice(a: string, b: string): number {
  return dice(a, bigrams(a), b, bigrams(b));
}

// Where a node sits in the source, and the picture address derived from it, say nothing about its content.
const IGNORED = new Set(['srcFrom', 'srcTo', 'blockId', 'displaySrc']);

const values = (attrs: Record<string, unknown>): string =>
  Object.entries(attrs)
    .filter(([key, value]) => !IGNORED.has(key) && value !== null && value !== undefined)
    .map(([, value]) => String(value))
    .join('');

const markValues = (marks: readonly Mark[]) => marks.map((mark) => values(mark.attrs)).join('');

/** What a reader sees of a node: its text, a link's address, a picture's address and description. */
export function signature(node: PMNode): string {
  if (node.isText) return markValues(node.marks) + (node.text ?? '');
  if (node.isInline && node.isLeaf) return markValues(node.marks) + values(node.attrs);
  let sig = '';
  node.forEach((child) => (sig += signature(child)));
  return sig;
}

/** The attributes of a node and every block inside it: a box's tick, a heading's level, a code block's language. */
function blockAttrs(node: PMNode): string {
  if (node.isInline) return '';
  let out = `${node.type.name}${JSON.stringify(Object.entries(node.attrs).filter(([key]) => !IGNORED.has(key)))}`;
  node.forEach((child) => (out += blockAttrs(child)));
  return out;
}

interface Profile {
  text: string;
  pairs: Bigrams;
  blocks: string;
}

// Nodes never change, so each one is profiled once however many pairs it is scored in.
const profiles = new WeakMap<PMNode, Profile>();

function profile(node: PMNode): Profile {
  let p = profiles.get(node);
  if (!p) {
    const text = signature(node);
    p = { text, pairs: bigrams(text), blocks: blockAttrs(node) };
    profiles.set(node, p);
  }
  return p;
}

/** The length of a node's signature: what scoring it costs. */
export const signatureLength = (node: PMNode): number => profile(node).text.length;

/**
 * How alike two nodes are, for telling an edited child from a replaced one:
 * the Dice score of their signatures, nudged up by a hair when their block
 * attributes all match so that a near-tie goes to the child with the same tick.
 */
export function contentSimilarity(a: PMNode, b: PMNode): number {
  const pa = profile(a);
  const pb = profile(b);
  return dice(pa.text, pa.pairs, pb.text, pb.pairs) + (pa.blocks === pb.blocks ? 0.001 : 0);
}
