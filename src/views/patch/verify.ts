import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { sameContent } from './sameContent';
import type { RewriteCtx } from './types';

/**
 * Whether splicing `candidate` over the container's range parses back to
 * exactly `block`. Built with the doc path so pictures carry the same
 * `displaySrc` they do in the editor.
 */
export function verifyInContext(candidate: string, block: PMNode, ctx: RewriteCtx): boolean {
  const spliced = ctx.baseline.slice(0, ctx.from) + candidate + ctx.baseline.slice(ctx.to);
  const built = buildLiveDoc(spliced, ctx.docPath);
  if (!built.ok) return false;
  let found: PMNode | null = null;
  built.doc.forEach((b) => {
    if (!found && b.attrs.srcFrom === ctx.from) found = b;
  });
  return found !== null && sameContent(found, block);
}
