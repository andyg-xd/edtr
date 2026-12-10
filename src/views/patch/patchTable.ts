import type { Node as PMNode } from 'prosemirror-model';
import type { FlavorProfile } from '../../doc/types';
import { serializeTableCell } from '../markdownSerializer';
import { alignChildren, type AlignStep } from './align';
import { alignNodes } from './alignNodes';
import { end, layoutRun, lineStart, start } from './layoutRun';
import { sameContent } from './sameContent';
import { bigramDice, signature } from './similarity';
import { type CellText, delimiterContent, parseDelimiterRow, parseRow, type RowText, rowText } from './tableRow';
import type { MdNode, RewriteCtx } from './types';

// The editor stores a column's alignment on each of its cells, and the header flag on the first row's.
const IGNORE_CELL_ATTRS = { ignoreCellAttrs: true };

/** For an edited column, the original column it came from, null for a new one, undefined when it cannot be told. */
type ColumnSource = (k: number) => number | null | undefined;

/** Each column's cells, top to bottom, as a reader sees them. */
function columnSignatures(table: PMNode): string[] {
  const sigs: string[] = [];
  for (let j = 0; j < table.child(0).childCount; j++) {
    const cells: string[] = [];
    table.forEach((row) => cells.push(j < row.childCount ? signature(row.child(j)) : ''));
    sigs.push(cells.join('\n'));
  }
  return sigs;
}

const aligns = (table: PMNode): (string | null)[] => {
  const out: (string | null)[] = [];
  table.child(0).forEach((cell) => out.push(cell.attrs.align as string | null));
  return out;
};

interface Column {
  index: number;
  text: string;
}

const columns = (table: PMNode): Column[] => columnSignatures(table).map((text, index) => ({ index, text }));

/**
 * Pairs whole columns, so that every row agrees on which column was added
 * or removed even where its own cells are empty. Two columns are equal when
 * their alignment and every paired row's cells are; otherwise they are as
 * alike as the share of paired rows in which their cells are equal, and a
 * matching header, then their text, only break ties within one row's share.
 * When the count is unchanged and every column is still alike the one in
 * its place, no column moved: only an alignment, or some cells, changed.
 * A run of unpaired columns holding both a removed and an added one cannot
 * be told apart: null. A cell past the header's width keeps its index only
 * when no column moved.
 */
function columnSources(base: PMNode, next: PMNode, rowSteps: readonly AlignStep[]): ColumnSource | null {
  const pairs: [number, number][] = [];
  for (const step of rowSteps) if (step.kind === 'keep' || step.kind === 'change') pairs.push([step.base, step.next]);
  // A cell missing from both rows (a short row) counts as equal.
  const equalIn = ([b, n]: [number, number], j: number, k: number): boolean => {
    const x = j < base.child(b).childCount ? base.child(b).child(j) : null;
    const y = k < next.child(n).childCount ? next.child(n).child(k) : null;
    return x && y ? sameContent(x, y, IGNORE_CELL_ATTRS) : x === y;
  };
  const counted = new Map<string, number>();
  const agreeing = (j: number, k: number): number => {
    const key = `${j},${k}`;
    let n = counted.get(key);
    if (n === undefined) {
      n = pairs.filter((pair) => equalIn(pair, j, k)).length;
      counted.set(key, n);
    }
    return n;
  };
  const headerPaired = pairs.some(([b, n]) => b === 0 && n === 0);
  const score = (a: Column, b: Column): number => {
    const share = pairs.length ? agreeing(a.index, b.index) / pairs.length : 0;
    if (share < 0.5) return 0;
    const header = headerPaired && equalIn([0, 0], a.index, b.index) ? 2 : 0;
    return share + (0.001 * (bigramDice(a.text, b.text) + header)) / 3 / (pairs.length + 1);
  };
  const was = aligns(base);
  const now = aligns(next);
  const baseColumns = columns(base);
  const nextColumns = columns(next);
  const inPlace = was.length === now.length && baseColumns.every((c, k) => score(c, nextColumns[k]) > 0);
  const steps = inPlace
    ? baseColumns.map((_, k): AlignStep => ({ kind: 'change', base: k, next: k }))
    : alignChildren(
        baseColumns,
        nextColumns,
        (a, b) => was[a.index] === now[b.index] && pairs.length > 0 && agreeing(a.index, b.index) === pairs.length,
        () => true,
        score,
        (c) => c.text.length,
      );

  const map: (number | null)[] = new Array<number | null>(next.child(0).childCount).fill(null);
  let added = false;
  let removed = false;
  for (const step of steps) {
    if (step.kind === 'insert') added = true;
    else if (step.kind === 'delete') removed = true;
    else {
      if (added && removed) return null;
      added = removed = false;
      map[step.next] = step.base;
    }
  }
  if (added && removed) return null;
  const unmoved = map.length === base.child(0).childCount && map.every((j, k) => j === k);
  return (k) => (k < map.length ? map[k] : unmoved ? k : undefined);
}


/**
 * The delimiter row with only what the edit requires rewritten: a column
 * whose alignment changed keeps its width, and a new column copies the
 * spacing of the nearest original one.
 */
function delimiterRow(delim: RowText, base: PMNode, next: PMNode, source: ColumnSource): string {
  const was = aligns(base);
  const now = aligns(next);
  const own = (k: number): CellText | null => {
    const j = source(k);
    return j === null || j === undefined ? null : delim.cells[j];
  };
  const nearest = (k: number): CellText | null => {
    for (let d = k - 1; d >= 0; d--) if (own(d)) return own(d);
    for (let d = k + 1; d < now.length; d++) if (own(d)) return own(d);
    return null;
  };
  const cells = now.map((align, k): CellText => {
    const cell = own(k);
    if (cell) return align === was[source(k)!] ? cell : { ...cell, content: delimiterContent(align, cell.content.length) };
    const near = nearest(k);
    return { lead: near?.lead ?? ' ', content: delimiterContent(align, 3), trail: near?.trail ?? ' ' };
  });
  return rowText({ ...delim, cells });
}

/**
 * A row written in `own`'s spacing: with `base` (a changed row), its
 * unchanged cells keep their exact bytes; without (a new row), every cell
 * takes `own`'s spacing. A new column's cell has one space each side.
 * An edge pipe is added only where an empty cell meets an edge without one.
 */
function writeRow(own: RowText, base: PMNode | null, next: PMNode, source: ColumnSource, flavor: FlavorProfile): string | null {
  const cells: CellText[] = [];
  for (let k = 0; k < next.childCount; k++) {
    const j = source(k);
    if (j === undefined) return null;
    const cell = next.child(k);
    const was = j === null ? undefined : own.cells[j];
    if (was && base && sameContent(base.child(j!), cell, IGNORE_CELL_ATTRS)) cells.push(was);
    else cells.push({ lead: was?.lead ?? ' ', content: serializeTableCell(cell, flavor), trail: was?.trail ?? ' ' });
  }
  // Without an edge pipe, an empty cell at the edge would read as that pipe and vanish.
  const open = own.open || (cells[0].content === '' ? '|' : '');
  const close = (base ? own.close : own.close.replace(/[ \t]+$/, '')) || (cells[cells.length - 1].content === '' ? '|' : '');
  return rowText({ open, cells, close });
}

/**
 * The table's new source with only its changed rows rewritten, or null.
 * Rows pair ignoring alignment and the header flag; the delimiter row is
 * not a row of the parse and always follows the first emitted row. Every
 * row keeps the text before it on its own line, and a new row copies its
 * nearest neighbour's. `outer` is the prefix the enclosing containers put
 * on each of the table's lines.
 */
export function patchTable(block: PMNode, baseBlock: PMNode, md: MdNode, ctx: RewriteCtx, outer: string): string | null {
  if (md?.type !== 'table') return null;
  const rows: MdNode[] = md.children ?? [];
  if (rows.length === 0 || rows.length !== baseBlock.childCount) return null;
  const { baseline } = ctx;
  const last = rows.length - 1;

  // Between the header and the next row (or the table's end): a newline, then the delimiter row's line.
  const line = (last > 0 ? /^\n([^\n]*)\n$/ : /^\n([^\n]*)$/).exec(
    baseline.slice(end(rows[0]), last > 0 ? lineStart(baseline, start(rows[1])) : end(md)),
  );
  if (!line) return null;
  for (let k = 1; k < last; k++) if (baseline.slice(end(rows[k]), lineStart(baseline, start(rows[k + 1]))) !== '\n') return null;
  const delimLead = /^[ \t>]*/.exec(line[1])![0];
  const delim = parseDelimiterRow(line[1].slice(delimLead.length));
  if (!delim || delim.cells.length !== baseBlock.child(0).childCount) return null;

  const steps = alignNodes(baseBlock, block, IGNORE_CELL_ATTRS);
  const source = columnSources(baseBlock, block, steps);
  if (!source) return null;
  const delimiter = '\n' + delimLead + delimiterRow(delim, baseBlock, block, source);
  const ownRow = (i: number): RowText | null => {
    const own = parseRow(baseline, rows[i]);
    return own && own.cells.length === baseBlock.child(i).childCount ? own : null;
  };

  const run = { from: start(md), outer, contPrefix: outer };
  const body = layoutRun(steps, rows, baseline, run, (n) => (n === 1 ? delimiter + '\n' : '\n'), (step, _n, owner) => {
    if (step.kind === 'keep') return baseline.slice(start(rows[step.base]), end(rows[step.base]));
    const i = step.kind === 'change' ? step.base : owner;
    const own = i === null ? null : ownRow(i);
    return own && writeRow(own, step.kind === 'change' ? baseBlock.child(step.base) : null, block.child(step.next), source, ctx.flavor);
  });
  if (body === null) return null;
  const emitted = steps.filter((step) => step.kind !== 'delete').length;
  return body + (emitted === 1 ? delimiter : '') + (last > 0 ? baseline.slice(end(rows[last]), end(md)) : '');
}
