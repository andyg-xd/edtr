import type { Node as PMNode } from 'prosemirror-model';
import { patchBlocks } from './patchBlocks';
import type { MdNode, RewriteCtx } from './types';

/**
 * The quote's new source with only its changed children rewritten, or null.
 * `outer` is the prefix the enclosing containers put on each of the quote's
 * lines: the text before its `>` when it starts on a continuation line, the
 * caller's continuation prefix when it shares the caller's first line.
 */
export function patchQuote(block: PMNode, baseBlock: PMNode, md: MdNode, ctx: RewriteCtx, outer: string): string | null {
  if (md?.type !== 'blockquote' || !md.children?.length) return null;
  const from: number = md.position.start.offset;
  const marker = /^>[ \t]*/.exec(ctx.baseline.slice(from));
  if (!marker) return null;
  const body = patchBlocks(baseBlock, block, md.children, ctx, { from, outer, contPrefix: outer + marker[0] });
  if (body === null) return null;
  return body + ctx.baseline.slice(md.children[md.children.length - 1].position.end.offset, md.position.end.offset);
}
