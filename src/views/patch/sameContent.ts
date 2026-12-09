import type { Node as PMNode } from 'prosemirror-model';

const POSITION_ATTRS = ['srcFrom', 'srcTo', 'blockId'];

function strip(node: PMNode, ignoreCellAttrs: boolean): PMNode {
  if (node.isText) return node;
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
