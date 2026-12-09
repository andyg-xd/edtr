import { end, start } from './layoutRun';
import type { MdNode } from './types';

/** One cell as written between its pipes: the spaces before its content, the content, the spaces after. */
export interface CellText {
  lead: string;
  content: string;
  trail: string;
}

/** A row as written: the pipe before its first cell ('' or '|'), its cells, and the pipe and spaces after its last. */
export interface RowText {
  open: string;
  cells: CellText[];
  close: string;
}

const DELIMITER_CELL = /^:?-+:?$/;

// A cell holding only spaces puts one before its (empty) content and the rest after.
function splitCell(raw: string): CellText {
  const lead = /^[ \t]*/.exec(raw)![0];
  if (lead.length === raw.length) return { lead: raw.slice(0, 1), content: '', trail: raw.slice(1) };
  const trail = /[ \t]*$/.exec(raw)![0];
  return { lead, content: raw.slice(lead.length, raw.length - trail.length), trail };
}

const escaped = (text: string, at: number): boolean => {
  let slashes = 0;
  for (let k = at - 1; k >= 0 && text[k] === '\\'; k--) slashes++;
  return slashes % 2 === 1;
};

/** A row's pipe before its first cell, the text between, and the pipe and spaces after its last cell. */
function frame(text: string): { open: string; inner: string; close: string } {
  const open = text.startsWith('|') ? '|' : '';
  const rest = text.slice(open.length);
  const body = rest.replace(/[ \t]*$/, '');
  const close = body.endsWith('|') && !escaped(body, body.length - 1) ? rest.slice(body.length - 1) : '';
  return { open, inner: rest.slice(0, rest.length - close.length), close };
}

/** A header or body row's text, cut where the parse put its cells; null when they do not tile the row. */
export function parseRow(baseline: string, row: MdNode): RowText | null {
  const cells: MdNode[] = row.children ?? [];
  if (cells.length === 0 || start(cells[0]) !== start(row) || end(cells[cells.length - 1]) !== end(row)) return null;
  const { open, close } = frame(baseline.slice(start(row), end(row)));
  const parts: CellText[] = [];
  for (let i = 0; i < cells.length; i++) {
    if (i > 0 && (end(cells[i - 1]) !== start(cells[i]) || baseline[start(cells[i])] !== '|')) return null;
    const from = i === 0 ? start(row) + open.length : start(cells[i]) + 1;
    const to = i === cells.length - 1 ? end(row) - close.length : end(cells[i]);
    if (from > to) return null;
    parts.push(splitCell(baseline.slice(from, to)));
  }
  return { open, cells: parts, close };
}

/** The delimiter row's text after its line's lead, or null when a cell is not dashes and colons. */
export function parseDelimiterRow(text: string): RowText | null {
  const { open, inner, close } = frame(text);
  const cells = inner.split('|').map(splitCell);
  return cells.every((cell) => DELIMITER_CELL.test(cell.content)) ? { open, cells, close } : null;
}

export const rowText = (row: RowText): string =>
  row.open + row.cells.map((cell) => cell.lead + cell.content + cell.trail).join('|') + row.close;

/** A delimiter cell's dashes and colons for `align`, `width` characters wide but never without a dash. */
export function delimiterContent(align: string | null, width: number): string {
  const colons = align === 'center' ? 2 : align === 'left' || align === 'right' ? 1 : 0;
  const dashes = '-'.repeat(Math.max(1, width - colons));
  if (align === 'center') return `:${dashes}:`;
  if (align === 'left') return `:${dashes}`;
  if (align === 'right') return `${dashes}:`;
  return dashes;
}
