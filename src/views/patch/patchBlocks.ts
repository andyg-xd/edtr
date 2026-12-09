import type { Node as PMNode } from 'prosemirror-model';
import { serializeBlock } from '../markdownSerializer';
import { alignChildren } from './align';
import { type BlockRun, end, layoutRun, onRunFirstLine, start } from './layoutRun';
import { patchList } from './patchList';
import { patchQuote } from './patchQuote';
import { sameContent } from './sameContent';
import { contentSimilarity } from './similarity';
import { linePrefix, prefixLines } from './source';
import type { MdNode, RewriteCtx } from './types';

/** The leading run of whitespace and `>` on `md`'s second line; '' for one line or a lazy second line. */
function secondLinePrefix(md: MdNode, baseline: string): string {
  const nl = baseline.indexOf('\n', start(md));
  if (nl === -1 || nl >= end(md)) return '';
  return /^[ \t>]*/.exec(baseline.slice(nl + 1, end(md)))![0];
}

// A container's second line starts with its own markers, which are not a continuation prefix.
const CONTAINERS = new Set(['blockquote', 'bulletList', 'orderedList']);

function patchChild(next: PMNode, base: PMNode, md: MdNode, ctx: RewriteCtx, outer: string): string | null {
  switch (next.type.name) {
    case 'blockquote':
      return patchQuote(next, base, md, ctx, outer);
    case 'bulletList':
    case 'orderedList':
      return patchList(next, base, md, ctx, outer);
    default:
      return null;
  }
}

function serializeChild(next: PMNode, md: MdNode | null, ctx: RewriteCtx, contPrefix: string): string {
  const own = md && !CONTAINERS.has(next.type.name) ? secondLinePrefix(md, ctx.baseline) : '';
  return prefixLines(serializeBlock(next, ctx.flavor), own || contPrefix);
}

/**
 * The new source from `run.from` to the last child's end, with only the
 * children that differ between `base` and `next` rewritten. Each child keeps
 * the text before it on its own line (see `layoutRun`). Positions come from
 * the whole-file parse.
 */
export function patchBlocks(
  base: PMNode,
  next: PMNode,
  mdChildren: MdNode[],
  ctx: RewriteCtx,
  run: BlockRun,
): string | null {
  if (mdChildren.length === 0 || mdChildren.length !== base.childCount) return null;
  const { baseline } = ctx;
  const steps = alignChildren(
    base.content.content,
    next.content.content,
    (a, b) => sameContent(a, b),
    (a, b) => a.type === b.type,
    contentSimilarity,
  );
  return layoutRun(steps, mdChildren, baseline, run, '\n' + run.contPrefix.trimEnd() + '\n', (step) => {
    if (step.kind === 'keep') return baseline.slice(start(mdChildren[step.base]), end(mdChildren[step.base]));
    const child = next.child(step.next);
    if (step.kind === 'insert') return serializeChild(child, null, ctx, run.contPrefix);
    const md = mdChildren[step.base];
    const outer = onRunFirstLine(baseline, run, md) ? run.contPrefix : linePrefix(baseline, start(md));
    return patchChild(child, base.child(step.base), md, ctx, outer) ?? serializeChild(child, md, ctx, run.contPrefix);
  });
}
