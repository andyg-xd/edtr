import type { Node as PMNode } from 'prosemirror-model';
import { serializeBlock } from '../markdownSerializer';
import { alignChildren, type AlignStep } from './align';
import { patchQuote } from './patchQuote';
import { sameContent } from './sameContent';
import { prefixLines } from './source';
import type { MdNode, RewriteCtx } from './types';

const start = (md: MdNode): number => md.position.start.offset;
const end = (md: MdNode): number => md.position.end.offset;

/** The leading run of whitespace and `>` on `md`'s second line; '' for one line or a lazy second line. */
function secondLinePrefix(md: MdNode, baseline: string): string {
  const nl = baseline.indexOf('\n', start(md));
  if (nl === -1 || nl >= end(md)) return '';
  return /^[ \t>]*/.exec(baseline.slice(nl + 1, end(md)))![0];
}

// A container's second line starts with its own markers, which are not a continuation prefix.
const CONTAINERS = new Set(['blockquote', 'bulletList', 'orderedList']);

function patchChild(next: PMNode, base: PMNode, md: MdNode, ctx: RewriteCtx, contPrefix: string): string | null {
  switch (next.type.name) {
    case 'blockquote':
      return patchQuote(next, base, md, ctx, contPrefix);
    default:
      return null;
  }
}

function emitChild(next: PMNode, base: PMNode | null, md: MdNode | null, ctx: RewriteCtx, contPrefix: string): string {
  const patched = base && md ? patchChild(next, base, md, ctx, contPrefix) : null;
  if (patched !== null) return patched;
  const own = md && !CONTAINERS.has(next.type.name) ? secondLinePrefix(md, ctx.baseline) : '';
  return prefixLines(serializeBlock(next, ctx.flavor), own || contPrefix);
}

function align(base: PMNode, next: PMNode): AlignStep[] {
  const baseKids: PMNode[] = [];
  const nextKids: PMNode[] = [];
  base.forEach((c) => baseKids.push(c));
  next.forEach((c) => nextKids.push(c));
  return alignChildren(baseKids, nextKids, (a, b) => sameContent(a, b));
}

/** The index in `base` of the first child `next` keeps or changes, or null when `next` starts with a new child. */
export function firstSurvivor(base: PMNode, next: PMNode): number | null {
  const first = align(base, next).find((step) => step.kind !== 'delete');
  return first === undefined || first.kind === 'insert' ? null : first.base;
}

/**
 * The new source for the run of blocks from `mdChildren[0]`'s start to the
 * last one's end, with only the children that differ between `base` and
 * `next` rewritten. `contPrefix` is the prefix of every line after the first
 * (e.g. '> ' or '  '). Positions come from the whole-file parse.
 */
export function patchBlocks(
  base: PMNode,
  next: PMNode,
  mdChildren: MdNode[],
  ctx: RewriteCtx,
  contPrefix: string,
): string | null {
  if (mdChildren.length === 0 || mdChildren.length !== base.childCount) return null;
  const items = align(base, next).filter((step) => step.kind !== 'delete');
  if (items.length === 0) return null;

  const gapAfter = (i: number) => ctx.baseline.slice(end(mdChildren[i]), start(mdChildren[i + 1]));
  const origOf = (n: number) => {
    const step = items[n];
    return step.kind === 'insert' ? null : step.base;
  };
  const nearestOrig = (n: number, dir: 1 | -1) => {
    for (let k = n; k >= 0 && k < items.length; k += dir) if (origOf(k) !== null) return origOf(k);
    return null;
  };
  // An original gap carries the next line's prefix, so reuse one wherever possible.
  const gapBefore = (n: number): string => {
    const before = nearestOrig(n - 1, -1);
    if (before !== null && before + 1 < mdChildren.length) return gapAfter(before);
    const after = nearestOrig(n, 1);
    if (after !== null && after > 0) return gapAfter(after - 1);
    if (before !== null && before > 0) return gapAfter(before - 1);
    return '\n' + contPrefix.trimEnd() + '\n' + contPrefix;
  };

  let out = '';
  items.forEach((step, n) => {
    if (n > 0) out += gapBefore(n);
    if (step.kind === 'keep') {
      out += ctx.baseline.slice(start(mdChildren[step.base]), end(mdChildren[step.base]));
    } else if (step.kind === 'change') {
      out += emitChild(next.child(step.next), base.child(step.base), mdChildren[step.base], ctx, contPrefix);
    } else {
      out += emitChild(next.child(step.next), null, null, ctx, contPrefix);
    }
  });
  return out;
}
