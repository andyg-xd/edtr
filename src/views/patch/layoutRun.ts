import type { AlignStep } from './align';
import type { MdNode } from './types';

/** Where a run of children sits in the baseline and what its lines carry. */
export interface BlockRun {
  /** Offset the run's text starts at; what precedes it on that line stays in place. */
  from: number;
  /** The prefix the enclosing containers put on every line of the run. */
  outer: string;
  /** The prefix of a built line in the run: `outer` plus the container's own marker. */
  contPrefix: string;
}

export type EmitStep = Exclude<AlignStep, { kind: 'delete' }>;

export const start = (md: MdNode): number => md.position.start.offset;
export const end = (md: MdNode): number => md.position.end.offset;
export const lineStart = (text: string, offset: number): number => text.lastIndexOf('\n', offset - 1) + 1;

/** Whether `md` starts on the run's first line, which it shares with the enclosing container's marker. */
export function onRunFirstLine(baseline: string, run: BlockRun, md: MdNode): boolean {
  return !baseline.slice(run.from, start(md)).includes('\n');
}

/**
 * Lays out the emitted children of a run, from `run.from` to the last
 * emitted child's end. Each child owns its lead (the text before it on its
 * line), so a kept or changed child keeps its own, and a gap never carries
 * the next child's lead. An inserted child takes its owner's lead: its
 * nearest original neighbour, previous else next. `body` gives each emitted
 * child's text from its own start, told its owner; null aborts the run.
 * `lastGap` separates children when the run has no gap of its own to copy;
 * as a function, it gives the separator before every emitted child after the first.
 */
export function layoutRun(
  steps: readonly AlignStep[],
  mdChildren: MdNode[],
  baseline: string,
  run: BlockRun,
  lastGap: string | ((n: number) => string),
  body: (step: EmitStep, n: number, owner: number | null) => string | null,
): string | null {
  const items = steps.filter((step): step is EmitStep => step.kind !== 'delete');
  if (items.length === 0) return null;

  // On the run's first line the text before `run.from` belongs to the enclosing container, not the child.
  const lead = (i: number) =>
    onRunFirstLine(baseline, run, mdChildren[i])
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
  const gapBefore = (n: number, fallback: string): string => {
    const before = nearestOrig(n - 1, -1);
    if (before !== null && before + 1 < mdChildren.length) return gapAfter(before);
    const after = nearestOrig(n, 1);
    if (after !== null && after > 0) return gapAfter(after - 1);
    if (before !== null && before > 0) return gapAfter(before - 1);
    return fallback;
  };
  const ownerOf = (n: number) => origOf(n) ?? nearestOrig(n - 1, -1) ?? nearestOrig(n + 1, 1);
  const leadOf = (n: number): string => {
    const owner = ownerOf(n);
    return owner === null ? run.contPrefix : lead(owner);
  };

  const separator = typeof lastGap === 'function' ? lastGap : (n: number) => gapBefore(n, lastGap);

  let out = '';
  for (let n = 0; n < items.length; n++) {
    if (n > 0) {
      out += separator(n) + leadOf(n);
    } else if (origOf(0) === 0) {
      out += baseline.slice(run.from, start(mdChildren[0]));
    } else {
      const own = leadOf(0);
      if (!own.startsWith(run.outer)) return null;
      out += own.slice(run.outer.length);
    }
    const text = body(items[n], n, ownerOf(n));
    if (text === null) return null;
    out += text;
  }
  return out;
}
