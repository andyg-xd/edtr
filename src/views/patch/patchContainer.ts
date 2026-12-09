import type { Node as PMNode } from 'prosemirror-model';
import { verifyInContext } from './verify';
import type { RewriteCtx } from './types';

function patch(block: PMNode, _baseBlock: PMNode, _ctx: RewriteCtx): string | null {
  switch (block.type.name) {
    case 'bulletList':
    case 'orderedList':
    case 'blockquote':
    case 'table':
      return null;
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
