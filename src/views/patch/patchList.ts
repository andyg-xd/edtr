import type { Node as PMNode } from 'prosemirror-model';
import { serializeBlocks } from '../markdownSerializer';
import { alignNodes } from './alignNodes';
import { type EmitStep, end, layoutRun, lineStart, start } from './layoutRun';
import { patchBlocks } from './patchBlocks';
import { prefixLines } from './source';
import type { MdNode, RewriteCtx } from './types';

// marker, the spaces after it, then an optional checkbox and the spaces after that
const HEAD = /^(\d+[.)]|[-*+])([ \t]+)(?:\[([ xX])\]([ \t]+))?$/;

const columns = (s: string): number => {
  let col = 0;
  for (const ch of s) col = ch === '\t' ? col + 4 - (col % 4) : col + 1;
  return col;
};
const quoteMarks = (s: string) => s.replace(/[^>]/g, '');
// The marker and the spaces after it, without the checkbox: what sets the content column.
const markerOf = (head: string): string | null => HEAD.exec(head)?.slice(1, 3).join('') ?? null;

/** An item's head with its checkbox set to `checked` (null: none), keeping the spelling it has. */
function withBox(head: string, checked: boolean | null): string | null {
  const m = HEAD.exec(head);
  if (!m) return null;
  if (checked === null) return m[1] + m[2];
  const mark = !checked ? ' ' : m[3] && m[3] !== ' ' ? m[3] : 'x';
  return `${m[1]}${m[2]}[${mark}]${m[4] ?? ' '}`;
}

// Leading zeros are kept when the number itself does not change, and a new number is padded to `width`.
const withNumber = (text: string, num: number | null, width: number) =>
  num === null ? text : text.replace(/^\d+/, (digits) => (Number(digits) === num ? digits : String(num).padStart(width, '0')));

const digitsOf = (md: MdNode, baseline: string): string[] =>
  md.children.map((item: MdNode) => /^\d+/.exec(baseline.slice(start(item)))![0]);

/** The width a list written with leading zeros keeps its numbers at; 0 for a list without them. */
function paddedWidth(md: MdNode, baseline: string): number {
  if (!md.ordered) return 0;
  const digits = digitsOf(md, baseline);
  return digits.some((d) => d.length > 1 && d.startsWith('0')) ? Math.max(...digits.map((d) => d.length)) : 0;
}

/** The prefix up to `width` columns on the item's second non-blank line, or null when it has none that deep. */
function ownContinuation(baseline: string, item: MdNode, width: number): string | null {
  for (let nl = baseline.indexOf('\n', start(item)); nl !== -1 && nl < end(item); nl = baseline.indexOf('\n', nl + 1)) {
    const lineEnd = baseline.indexOf('\n', nl + 1);
    const line = baseline.slice(nl + 1, lineEnd === -1 || lineEnd > end(item) ? end(item) : lineEnd);
    const lead = /^[ \t>]*/.exec(line)![0];
    if (lead.length === line.length) continue;
    for (let k = 0; k <= lead.length; k++) if (columns(lead.slice(0, k)) >= width) return lead.slice(0, k);
    return null;
  }
  return null;
}

/** The numbers a list's emitted items carry, following the original list's own convention. */
function numbering(md: MdNode, block: PMNode, baseline: string) {
  if (!md.ordered) return () => null;
  const nums = digitsOf(md, baseline).map(Number);
  const sequential = nums.every((v, i) => v === nums[0] + i);
  const constant = nums.every((v) => v === nums[0]);
  const first = block.attrs.start as number;
  return (step: EmitStep, n: number, prev: number | null): number => {
    if (n === 0) return first;
    if (sequential) return first + n;
    if (step.kind !== 'insert') return nums[step.base];
    return constant ? nums[0] : prev! + 1;
  };
}

/**
 * The list's new source with only its changed items rewritten, or null.
 * Every item keeps the text before it on its own line; a changed item keeps
 * its own marker, spacing, checkbox spelling and continuation indent, and a
 * new item copies its nearest neighbour's. `outer` is the prefix the
 * enclosing containers put on each of the list's lines.
 */
export function patchList(block: PMNode, baseBlock: PMNode, md: MdNode, ctx: RewriteCtx, outer: string): string | null {
  if (md?.type !== 'list' || Boolean(md.ordered) !== (block.type.name === 'orderedList')) return null;
  const items: MdNode[] = md.children ?? [];
  if (items.length === 0 || items.length !== baseBlock.childCount) return null;
  const { baseline } = ctx;

  const head = (i: number): string | null =>
    items[i].children?.length ? baseline.slice(start(items[i]), start(items[i].children[0])) : null;
  // The item's own lead; on the list's first line, the enclosing containers' prefix.
  const lead = (i: number) => (i === 0 ? outer : baseline.slice(lineStart(baseline, start(items[i])), start(items[i])));
  // The prefix of an item's built lines: its lead padded to its content column, or its own second line's.
  const contPrefix = (i: number, newHead: string): string | null => {
    const marker = markerOf(newHead);
    if (marker === null) return null;
    const built = lead(i) + marker.replace(/[^\t]/g, ' ');
    const own = markerOf(head(i) ?? '') === marker ? ownContinuation(baseline, items[i], columns(built)) : null;
    return own !== null && quoteMarks(own) === quoteMarks(built) ? own : built;
  };
  const changedItem = (i: number, base: PMNode, next: PMNode, newHead: string): string | null => {
    const cp = contPrefix(i, newHead);
    if (cp === null) return null;
    const kids: MdNode[] = items[i].children;
    const body = patchBlocks(base, next, kids, ctx, { from: start(kids[0]), outer: cp, contPrefix: cp });
    if (body !== null) return newHead + body + baseline.slice(end(kids[kids.length - 1]), end(items[i]));
    return newHead + prefixLines(serializeBlocks(next, ctx.flavor), cp);
  };

  const numberFor = numbering(md, block, baseline);
  const width = paddedWidth(md, baseline);
  // Set by each emitted item in turn: `layoutRun` calls back in output order, which numbering relies on.
  let prev: number | null = null;
  const steps = alignNodes(baseBlock, block);
  if (!steps) return null;
  const lastGap = items.length > 1 ? baseline.slice(end(items[0]), lineStart(baseline, start(items[1]))) : '\n';

  const body = layoutRun(steps, items, baseline, { from: start(md), outer, contPrefix: outer }, lastGap, (step, n, owner) => {
    const num = numberFor(step, n, prev);
    prev = num;
    const next = block.child(step.next);
    if (step.kind === 'keep') return withNumber(baseline.slice(start(items[step.base]), end(items[step.base])), num, width);
    const from = step.kind === 'change' ? step.base : owner;
    const original = from === null ? null : head(from);
    if (from === null || original === null) return null;
    const base = step.kind === 'change' ? baseBlock.child(step.base) : null;
    const newHead = base && base.attrs.checked === next.attrs.checked ? original : withBox(original, next.attrs.checked);
    if (newHead === null) return null;
    const numbered = withNumber(newHead, num, width);
    if (base) return changedItem(from, base, next, numbered);
    const cp = contPrefix(from, numbered);
    return cp === null ? null : numbered + prefixLines(serializeBlocks(next, ctx.flavor), cp);
  });
  return body === null ? null : body + baseline.slice(end(items[items.length - 1]), end(md));
}
