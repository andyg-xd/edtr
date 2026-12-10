import type { Node as PMNode } from 'prosemirror-model';
import type { FlavorProfile } from '../../doc/types';
import { serializeTableCell } from '../markdownSerializer';
import { alignNodes } from './alignNodes';
import { end, layoutRun, lineStart, start } from './layoutRun';
import { sameContent } from './sameContent';
import { aligns, columnSources, type ColumnSource } from './tableColumns';
import { type CellText, delimiterContent, parseDelimiterRow, parseRow, type RowText, rowText } from './tableRow';
import type { MdNode, RewriteCtx } from './types';

// The editor stores a column's alignment on each of its cells, and the header flag on the first row's.
const IGNORE_CELL_ATTRS = { ignoreCellAttrs: true };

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
  if (!steps) return null;
  const source = columnSources(baseBlock, block, steps);
  if (!source) return null;
  const width = baseBlock.child(0).childCount;
  const unmoved = block.child(0).childCount === width && Array.from({ length: width }, (_, k) => source(k) === k).every(Boolean);
  const delimiter = '\n' + delimLead + delimiterRow(delim, baseBlock, block, source);
  const ownRow = (i: number): RowText | null => {
    const own = parseRow(baseline, rows[i]);
    return own && own.cells.length === baseBlock.child(i).childCount ? own : null;
  };

  const run = { from: start(md), outer, contPrefix: outer };
  const body = layoutRun(steps, rows, baseline, run, (n) => (n === 1 ? delimiter + '\n' : '\n'), (step, _n, owner) => {
    // An equal row is only its own bytes while no column moved; otherwise its cells move with their columns.
    if (step.kind === 'keep' && unmoved) return baseline.slice(start(rows[step.base]), end(rows[step.base]));
    const i = step.kind === 'insert' ? owner : step.base;
    const own = i === null ? null : ownRow(i);
    return own && writeRow(own, step.kind === 'insert' ? null : baseBlock.child(step.base), block.child(step.next), source, ctx.flavor);
  });
  if (body === null) return null;
  const emitted = steps.filter((step) => step.kind !== 'delete').length;
  return body + (emitted === 1 ? delimiter : '') + (last > 0 ? baseline.slice(end(rows[last]), end(md)) : '');
}
