import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { sameContent } from './sameContent';
import type { RewriteCtx } from './types';

/**
 * Whether splicing `candidate` over the container's range parses back to
 * exactly `block`. Built with the doc path so pictures carry the same
 * `displaySrc` they do in the editor. The block is looked for where the
 * candidate's text starts: a child kept on its own indented line can open it.
 */
export function verifyInContext(candidate: string, block: PMNode, ctx: RewriteCtx): boolean {
  const spliced = ctx.baseline.slice(0, ctx.from) + candidate + ctx.baseline.slice(ctx.to);
  const at = ctx.from + /^[ \t]*/.exec(candidate)![0].length;
  const built = buildLiveDoc(spliced, ctx.docPath);
  if (!built.ok) return false;
  let found: PMNode | null = null;
  built.doc.forEach((b) => {
    if (!found && b.attrs.srcFrom === at) found = b;
  });
  return found !== null && sameContent(found, block);
}
