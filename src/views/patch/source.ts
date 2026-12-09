import type { MdNode } from './types';

/**
 * The outermost mdast node spanning exactly `from`..`to`, or null. Never the
 * document root, which shares its range with a last block that has no
 * trailing newline.
 */
export function findNodeAt(root: MdNode, from: number, to: number): MdNode | null {
  const start = root.position?.start?.offset;
  const end = root.position?.end?.offset;
  if (root.type !== 'root' && start === from && end === to) return root;
  for (const child of root.children ?? []) {
    const cs = child.position?.start?.offset;
    const ce = child.position?.end?.offset;
    if (cs === undefined || ce === undefined || cs > from || ce < to) continue;
    const hit = findNodeAt(child, from, to);
    if (hit) return hit;
  }
  return null;
}

/** The text between the start of `offset`'s line and `offset`. */
export function linePrefix(text: string, offset: number): string {
  return text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
}

/** `text` with `prefix` added to every line after the first; empty lines get the prefix's trimmed end. */
export function prefixLines(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((line, i) => (i === 0 ? line : line === '' ? prefix.trimEnd() : prefix + line))
    .join('\n');
}
