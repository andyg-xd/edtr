import type { Node as PMNode } from 'prosemirror-model';
import { patchBlocks } from './patchBlocks';
import { linePrefix } from './source';
import type { MdNode, RewriteCtx } from './types';

/** The quote's new source with only its changed children rewritten, or null. */
export function patchQuote(block: PMNode, baseBlock: PMNode, md: MdNode, ctx: RewriteCtx): string | null {
  if (md?.type !== 'blockquote' || !md.children?.length) return null;
  const first = md.children[0];
  const last = md.children[md.children.length - 1];
  const body = patchBlocks(baseBlock, block, md.children, ctx, linePrefix(ctx.baseline, first.position.start.offset));
  if (body === null) return null;
  return (
    ctx.baseline.slice(md.position.start.offset, first.position.start.offset) +
    body +
    ctx.baseline.slice(last.position.end.offset, md.position.end.offset)
  );
}
