import type { Node as PMNode } from 'prosemirror-model';
import { patchList } from './patchList';
import { patchQuote } from './patchQuote';
import { patchTable } from './patchTable';
import { findNodeAt, linePrefix } from './source';
import { verifyInContext } from './verify';
import type { RewriteCtx } from './types';

function patch(block: PMNode, baseBlock: PMNode, ctx: RewriteCtx): string | null {
  switch (block.type.name) {
    case 'blockquote': {
      const md = findNodeAt(ctx.ast(), ctx.from, ctx.to);
      return md && patchQuote(block, baseBlock, md, ctx, linePrefix(ctx.baseline, md.position.start.offset));
    }
    case 'bulletList':
    case 'orderedList': {
      const md = findNodeAt(ctx.ast(), ctx.from, ctx.to);
      return md && patchList(block, baseBlock, md, ctx, linePrefix(ctx.baseline, md.position.start.offset));
    }
    case 'table': {
      const md = findNodeAt(ctx.ast(), ctx.from, ctx.to);
      return md && patchTable(block, baseBlock, md, ctx, linePrefix(ctx.baseline, md.position.start.offset));
    }
    default:
      return null;
  }
}

/**
 * The container's new source with only its changed children rewritten, or
 * null when it cannot be done exactly (the caller then rewrites the block).
 */
export function patchContainer(block: PMNode, baseBlock: PMNode, ctx: RewriteCtx): string | null {
  try {
    const candidate = patch(block, baseBlock, ctx);
    return candidate !== null && verifyInContext(candidate, block, ctx) ? candidate : null;
  } catch {
    return null;
  }
}
