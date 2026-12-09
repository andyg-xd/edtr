import type { Node as PMNode } from 'prosemirror-model';
import { serializeBlock } from '../markdownSerializer';
import { alignChildren, type AlignStep } from './align';
import { patchQuote } from './patchQuote';
import { sameContent } from './sameContent';
import { linePrefix, prefixLines } from './source';
import type { MdNode, RewriteCtx } from './types';

/** Where a run of blocks sits in the baseline and what its lines carry. */
export interface BlockRun {
  /** Offset the run's text starts at; what precedes it on that line stays in place. */
  from: number;
  /** The prefix the enclosing containers put on every line of the run. */
  outer: string;
  /** The prefix of a built line in the run: `outer` plus the container's own marker. */
  contPrefix: string;
}

const start = (md: MdNode): number => md.position.start.offset;
const end = (md: MdNode): number => md.position.end.offset;
const lineStart = (text: string, offset: number): number => text.lastIndexOf('\n', offset - 1) + 1;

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
    default:
      return null;
  }
}

function serializeChild(next: PMNode, md: MdNode | null, ctx: RewriteCtx, contPrefix: string): string {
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

/**
 * The new source from `run.from` to the last child's end, with only the
 * children that differ between `base` and `next` rewritten. Each child owns
 * its lead (the text before it on its line), so a kept or changed child
 * keeps its own, and a gap never carries the next child's lead. Positions
 * come from the whole-file parse.
 */
export function patchBlocks(
  base: PMNode,
  next: PMNode,
  mdChildren: MdNode[],
  ctx: RewriteCtx,
  run: BlockRun,
): string | null {
  if (mdChildren.length === 0 || mdChildren.length !== base.childCount) return null;
  const items = align(base, next).filter((step) => step.kind !== 'delete');
  if (items.length === 0) return null;
  const { baseline } = ctx;

  const onFirstLine = (i: number) => !baseline.slice(run.from, start(mdChildren[i])).includes('\n');
  // On the run's first line the text before `run.from` belongs to the enclosing container, not the child.
  const lead = (i: number) =>
    onFirstLine(i)
      ? run.outer + baseline.slice(run.from, start(mdChildren[i]))
      : baseline.slice(lineStart(baseline, start(mdChildren[i])), start(mdChildren[i]));
  const gapAfter = (i: number) => baseline.slice(end(mdChildren[i]), lineStart(baseline, start(mdChildren[i + 1])));

  const origOf = (n: number) => {
    const step = items[n];
    return step.kind === 'insert' ? null : step.base;
  };
  const nearestOrig = (n: number, dir: 1 | -1) => {
    for (let k = n; k >= 0 && k < items.length; k += dir) if (origOf(k) !== null) return origOf(k);
    return null;
  };
  const gapBefore = (n: number): string => {
    const before = nearestOrig(n - 1, -1);
    if (before !== null && before + 1 < mdChildren.length) return gapAfter(before);
    const after = nearestOrig(n, 1);
    if (after !== null && after > 0) return gapAfter(after - 1);
    if (before !== null && before > 0) return gapAfter(before - 1);
    return '\n' + run.contPrefix.trimEnd() + '\n';
  };
  const leadOf = (n: number): string => {
    const owner = origOf(n) ?? nearestOrig(n - 1, -1) ?? nearestOrig(n + 1, 1);
    return owner === null ? run.contPrefix : lead(owner);
  };

  let out = '';
  for (let n = 0; n < items.length; n++) {
    const step = items[n];
    if (n > 0) {
      out += gapBefore(n) + leadOf(n);
    } else if (origOf(0) === 0) {
      out += baseline.slice(run.from, start(mdChildren[0]));
    } else {
      const own = leadOf(0);
      if (!own.startsWith(run.outer)) return null;
      out += own.slice(run.outer.length);
    }

    if (step.kind === 'keep') {
      out += baseline.slice(start(mdChildren[step.base]), end(mdChildren[step.base]));
    } else if (step.kind === 'change') {
      const md = mdChildren[step.base];
      const outer = onFirstLine(step.base) ? run.contPrefix : linePrefix(baseline, start(md));
      const child = next.child(step.next);
      out += patchChild(child, base.child(step.base), md, ctx, outer) ?? serializeChild(child, md, ctx, run.contPrefix);
    } else {
      out += serializeChild(next.child(step.next), null, ctx, run.contPrefix);
    }
  }
  return out;
}
