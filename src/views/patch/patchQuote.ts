import type { Node as PMNode } from 'prosemirror-model';
import { firstSurvivor, patchBlocks } from './patchBlocks';
import { linePrefix } from './source';
import type { MdNode, RewriteCtx } from './types';

/**
 * The quote's new source with only its changed children rewritten, or null.
 * `outer` is the prefix the enclosing container puts on each of the quote's
 * lines after its first ('' at the top level of a file, unless indented).
 */
export function patchQuote(block: PMNode, baseBlock: PMNode, md: MdNode, ctx: RewriteCtx, outer: string): string | null {
  if (md?.type !== 'blockquote' || !md.children?.length) return null;
  const quoteStart: number = md.position.start.offset;
  const firstStart: number = md.children[0].position.start.offset;
  const lastEnd: number = md.children[md.children.length - 1].position.end.offset;
  const marker = /^>[ \t]*/.exec(ctx.baseline.slice(quoteStart));
  if (!marker) return null;

  // A surviving later child becomes the first: its own line's markers open the quote.
  let head = ctx.baseline.slice(quoteStart, firstStart);
  const survivor = firstSurvivor(baseBlock, block);
  if (survivor !== null && survivor > 0) {
    const line = linePrefix(ctx.baseline, md.children[survivor].position.start.offset);
    if (!line.startsWith(outer)) return null;
    head = line.slice(outer.length);
  }

  const body = patchBlocks(baseBlock, block, md.children, ctx, outer + marker[0]);
  if (body === null) return null;
  return head + body + ctx.baseline.slice(lastEnd, md.position.end.offset);
}
