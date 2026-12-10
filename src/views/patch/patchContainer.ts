import type { Node as PMNode } from 'prosemirror-model';
import { patchList } from './patchList';
import { patchQuote } from './patchQuote';
import { patchTable } from './patchTable';
import { findNodeAt, linePrefix } from './source';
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
 * A candidate for the container's new source with only its changed children
 * rewritten, or null when it cannot be done (the caller then rewrites the
 * block). Not yet checked: the caller writes it only once the whole output
 * parses back to the editor's block (`mismatched`).
 */
export function patchContainer(block: PMNode, baseBlock: PMNode, ctx: RewriteCtx): string | null {
  try {
    return patch(block, baseBlock, ctx);
  } catch (e) {
    // Only a defect in a patcher throws; the block is rewritten, but a developer should hear of it.
    if (import.meta.env.DEV) console.warn('Edtr: a list, quote or table could not be patched, so it was rewritten whole.', e);
    return null;
  }
}
