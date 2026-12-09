import type { Node as PMNode } from 'prosemirror-model';

const POSITION_ATTRS = ['srcFrom', 'srcTo', 'blockId'];

// Nodes never change, so each one's stripped form is built once per setting.
const stripped = [new WeakMap<PMNode, PMNode>(), new WeakMap<PMNode, PMNode>()];

function strip(node: PMNode, ignoreCellAttrs: boolean): PMNode {
  if (node.isText) return node;
  const cache = stripped[ignoreCellAttrs ? 1 : 0];
  let out = cache.get(node);
  if (!out) {
    out = build(node, ignoreCellAttrs);
    cache.set(node, out);
  }
  return out;
}

function build(node: PMNode, ignoreCellAttrs: boolean): PMNode {
  const attrs: Record<string, unknown> = { ...node.attrs };
  for (const key of POSITION_ATTRS) if (key in attrs) attrs[key] = null;
  if (node.type.name === 'image' && 'displaySrc' in attrs) attrs.displaySrc = null;
  if (ignoreCellAttrs && node.type.name === 'tableCell') {
    if ('header' in attrs) attrs.header = null;
    if ('align' in attrs) attrs.align = null;
  }
  const kids: PMNode[] = [];
  node.forEach((c) => kids.push(strip(c, ignoreCellAttrs)));
  return node.type.create(attrs, kids, node.marks);
}

/**
 * Whether two nodes hold the same content, ignoring where they sit in the
 * source (`srcFrom`, `srcTo`, `blockId`) and the render-only `displaySrc`.
 */
export function sameContent(a: PMNode, b: PMNode, opts: { ignoreCellAttrs?: boolean } = {}): boolean {
  const ignore = opts.ignoreCellAttrs ?? false;
  return strip(a, ignore).eq(strip(b, ignore));
}
