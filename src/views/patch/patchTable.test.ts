import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection, type Command } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';
import { parseMarkdownAst } from '../../doc/parse';
import { addColumn, addRow, deleteColumn, deleteRow, setColumnAlign } from '../../commands/markdownTableCommands';
import { patchContainer } from './patchContainer';
import { columnSources } from './tableColumns';
import { mismatched } from './verify';

type Step = (state: EditorState) => EditorState;

function docFor(src: string): PMNode {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc;
}

// A text node that is exactly `needle` wins over one that merely contains it (`3` is also in `13`).
function posOfText(doc: PMNode, needle: string): number {
  let pos = -1;
  doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text === needle) pos = p;
  });
  doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text?.includes(needle)) pos = p + node.text.indexOf(needle);
  });
  if (pos === -1) throw new Error(`text not found: ${needle}`);
  return pos;
}

// The cursor inside `needle`, then a real table command, as the toolbar runs it.
const cmdAt = (needle: string, cmd: Command): Step => (state) => {
  const s = state.apply(state.tr.setSelection(TextSelection.create(state.doc, posOfText(state.doc, needle) + 1)));
  let out = s;
  if (!cmd(s, (tr) => { out = s.apply(tr); })) throw new Error(`command refused at ${needle}`);
  return out;
};

const replaceText = (needle: string, text: string): Step => (state) => {
  const pos = posOfText(state.doc, needle);
  return state.apply(state.tr.insertText(text, pos, pos + needle.length));
};

// The cursor in the `n`th table cell of the document (rows in order, left to right), then a real table command.
const cmdInCell = (n: number, cmd: Command): Step => (state) => {
  const cells: number[] = [];
  state.doc.descendants((node, p) => {
    if (node.type.name === 'tableCell') cells.push(p + 1);
  });
  const s = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cells[n])));
  let out = s;
  if (!cmd(s, (tr) => { out = s.apply(tr); })) throw new Error(`command refused in cell ${n}`);
  return out;
};

// Typing into the `n`th table cell of the document.
const typeInCell = (n: number, text: string): Step => (state) => {
  const cells: number[] = [];
  state.doc.descendants((node, p) => {
    if (node.type.name === 'tableCell') cells.push(p + 1);
  });
  return state.apply(state.tr.insertText(text, cells[n]));
};

// Typing at the cursor, as after a command that moved it into a new cell.
const type = (text: string): Step => (state) => state.apply(state.tr.insertText(text));

function edited(src: string, steps: Step[]) {
  const base = docFor(src);
  let next = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  for (const step of steps) next = step(next);
  return { base, next };
}

function afterEdit(src: string, ...steps: Step[]): string {
  const { base, next } = edited(src, steps);
  return writeBack(next.doc, src, getDirtyBlockIds(next), detectFlavor(src, 'markdown'), base);
}

// The container patcher's own output for top-level block `index`, so a result today's rewrite also gives is proven ours.
function patched(src: string, index: number, ...steps: Step[]): string | null {
  const { base, next } = edited(src, steps);
  const baseBlock = base.child(index);
  const ctx = {
    baseline: src,
    from: baseBlock.attrs.srcFrom as number,
    to: baseBlock.attrs.srcTo as number,
    flavor: detectFlavor(src, 'markdown'),
    docPath: null,
    ast: () => parseMarkdownAst(src),
  };
  return patchContainer(next.doc.child(index), baseBlock, ctx);
}

const T = '| Name   | Qty |\n|:-------|----:|\n| apple  |   3 |\n| pear   |  12 |\n';

describe('patchTable: the brief', () => {
  it('edits one cell and keeps its padding', () => {
    expect(afterEdit(T, replaceText('apple', 'apricot'))).toBe(T.replace('| apple  |   3 |', '| apricot  |   3 |'));
  });

  it("adds a row in its neighbour's padding", () => {
    expect(afterEdit(T, cmdAt('pear', addRow('below')))).toBe(T + '|    |   |\n');
  });

  it('deletes a row', () => {
    expect(afterEdit(T, cmdAt('apple', deleteRow))).toBe(T.replace('| apple  |   3 |\n', ''));
  });

  it("changes one column's alignment only in the delimiter row", () => {
    expect(afterEdit(T, cmdAt('Name', setColumnAlign('center')))).toBe(T.replace('|:-------|', '|:------:|'));
  });

  it('adds a column', () => {
    expect(afterEdit(T, cmdAt('Qty', addColumn('right')))).toBe(
      '| Name   | Qty |  |\n|:-------|----:|---|\n| apple  |   3 |  |\n| pear   |  12 |  |\n',
    );
  });

  it('deletes a column', () => {
    expect(afterEdit(T, cmdAt('Name', deleteColumn))).toBe('| Qty |\n|----:|\n|   3 |\n|  12 |\n');
  });

  it('deletes the header row', () => {
    expect(afterEdit(T, cmdAt('Name', deleteRow))).toBe('| apple  |   3 |\n|:-------|----:|\n| pear   |  12 |\n');
  });

  it('escapes a pipe typed into a cell', () => {
    const out = afterEdit(T, replaceText('apple', 'a|b'));
    expect(out).toBe(T.replace('| apple  |   3 |', '| a\\|b  |   3 |'));
    const { next } = edited(T, [replaceText('apple', 'a|b')]);
    expect(mismatched(out, [{ at: 0, text: out.slice(0, -1), block: next.doc.child(0) }], null)).toEqual([]);
  });

  it('keeps a table without edge pipes', () => {
    expect(afterEdit('Name | Qty\n--- | ---\napple | 3\n', replaceText('3', '4'))).toBe('Name | Qty\n--- | ---\napple | 4\n');
  });

  it('keeps a table at the end of the file without a trailing newline', () => {
    const src = T.slice(0, -1);
    expect(afterEdit(src, replaceText('12', '13'))).toBe(src.replace('|  12 |', '|  13 |'));
  });
});

describe('patchTable: rows', () => {
  it("an edited row next to a deleted one keeps its own padding, not the deleted row's", () => {
    expect(afterEdit(T, cmdAt('apple', deleteRow), replaceText('pear', 'peach'))).toBe(
      '| Name   | Qty |\n|:-------|----:|\n| peach   |  12 |\n',
    );
  });

  it('a row added under the header copies the header row and the delimiter stays put', () => {
    expect(afterEdit(T, cmdAt('Name', addRow('below')))).toBe(
      '| Name   | Qty |\n|:-------|----:|\n|    |  |\n| apple  |   3 |\n| pear   |  12 |\n',
    );
  });

  it('a row added above copies the row before it', () => {
    expect(afterEdit(T, cmdAt('pear', addRow('above')))).toBe(
      '| Name   | Qty |\n|:-------|----:|\n| apple  |   3 |\n|   |    |\n| pear   |  12 |\n',
    );
  });

  it('a row added under a header-only table goes after the delimiter row', () => {
    expect(afterEdit('| a | b |\n|:--|--:|\n', cmdAt('a', addRow('below')))).toBe('| a | b |\n|:--|--:|\n|  |  |\n');
  });

  it('a row with more cells than the header keeps its extra cell', () => {
    const src = '| a | b |\n|---|---|\n| c | d |  e  |\n';
    expect(afterEdit(src, replaceText('c', 'cc'))).toBe('| a | b |\n|---|---|\n| cc | d |  e  |\n');
  });

  it('keeps an escaped pipe and code in an untouched cell of an edited row', () => {
    const src = '| a | b |\n|---|---|\n| `x\\|y`  | z |\n';
    expect(afterEdit(src, replaceText('z', 'zz'))).toBe('| a | b |\n|---|---|\n| `x\\|y`  | zz |\n');
  });

  it('keeps trailing spaces after the last pipe of an untouched row', () => {
    const src = '| a | b |  \n|---|---|\t\n| c | d |   \n| e | f |\n';
    expect(afterEdit(src, replaceText('f', 'g'))).toBe('| a | b |  \n|---|---|\t\n| c | d |   \n| e | g |\n');
  });
});

describe('patchTable: columns', () => {
  it("a column added next to an empty cell keeps that cell's padding in its own column", () => {
    const src = '| a | b    |\n|---|------|\n| x |      |\n| y | z    |\n';
    expect(afterEdit(src, cmdAt('a', addColumn('right')))).toBe(
      '| a |  | b    |\n|---|---|------|\n| x |  |      |\n| y |  | z    |\n',
    );
  });

  it('a column added on the left takes its delimiter spacing from the column after it', () => {
    const src = '| a  |b |\n| :-- |--- |\n| c  |d |\n';
    expect(afterEdit(src, cmdAt('a', addColumn('left')))).toBe('|  | a  |b |\n| --- | :-- |--- |\n|  | c  |d |\n');
  });

  it('typing into a new column writes it with one space each side', () => {
    expect(afterEdit(T, cmdAt('Qty', addColumn('right')), type('Note'))).toBe(
      '| Name   | Qty | Note |\n|:-------|----:|---|\n| apple  |   3 |  |\n| pear   |  12 |  |\n',
    );
  });

  it('a delimiter too narrow for its new alignment grows to keep one dash', () => {
    const src = '| a | b |\n|-|-|\n| c | d |\n';
    expect(afterEdit(src, cmdAt('a', setColumnAlign('center')))).toBe('| a | b |\n|:-:|-|\n| c | d |\n');
  });

  it('a right-aligned column set back to none keeps its width', () => {
    expect(afterEdit(T, cmdAt('Qty', setColumnAlign(null)))).toBe(T.replace('|----:|', '|-----|'));
  });

  it('a column added to a table without edge pipes', () => {
    expect(afterEdit('Name | Qty\n--- | :--\napple | 3\n', cmdAt('Name', addColumn('right')))).toBe(
      'Name |  | Qty\n--- |--- | :--\napple |  | 3\n',
    );
  });
});

describe('patchTable: edge pipes', () => {
  it('a row added to a table without edge pipes gets a pipe only where an empty cell meets the edge', () => {
    expect(afterEdit('Name | Qty\n--- | ---\napple | 3\n', cmdAt('apple', addRow('below')))).toBe(
      'Name | Qty\n--- | ---\napple | 3\n| | |\n',
    );
  });

  it('a column added on the left of a table without edge pipes opens each row with a pipe', () => {
    expect(afterEdit('Name | Qty\n--- | :--\napple | 3\n', cmdAt('Name', addColumn('left')))).toBe(
      '|  |Name | Qty\n--- |--- | :--\n|  |apple | 3\n',
    );
  });

  it('two column changes before one save keep the surviving columns as written', () => {
    const src = '| a | b  | c   |\n|:--|:--:|---:|\n| d | e  | f   |\n';
    expect(afterEdit(src, cmdAt('a', deleteColumn), cmdAt('c', addColumn('right')))).toBe(
      '| b  | c   |  |\n|:--:|---:|---|\n| e  | f   |  |\n',
    );
  });
});

describe('patchTable: column pairing', () => {
  it('a short column edited while a column is added keeps its own padding and delimiter', () => {
    const src = '| a    | b    |\n|:-----|-----:|\n| 1    | 2    |\n| 3    | 4    |';
    expect(afterEdit(src, cmdAt('b', addColumn('right')), replaceText('2', 'xyz'))).toBe(
      '| a    | b    |  |\n|:-----|-----:|---|\n| 1    | xyz    |  |\n| 3    | 4    |  |',
    );
  });

  it('a short column edited while another column is deleted keeps its own padding and delimiter', () => {
    const src = '| a    | b    | c    |\n|:-----|-----:|------|\n| 1    | 2    | 5    |\n| 3    | 4    | 6    |';
    expect(afterEdit(src, cmdAt('c', deleteColumn), replaceText('2', 'xyz'))).toBe(
      '| a    | b    |\n|:-----|-----:|\n| 1    | xyz    |\n| 3    | 4    |',
    );
  });

  it('one-letter columns keep their padding when a row and a column are added to a header-only table', () => {
    const src = '| a    | b    |\n|:-----|-----:|';
    expect(afterEdit(src, cmdAt('a', addRow('below')), cmdAt('b', addColumn('right')))).toBe(
      '| a    | b    |  |\n|:-----|-----:|---|\n|     |     |  |',
    );
  });

  it("an edited column never takes a deleted column's padding or delimiter", () => {
    const src = '| a  | b      |\n|:---|------:|\n| 1  | 2      |';
    expect(afterEdit(src, cmdAt('b', deleteColumn), replaceText('1', '2'))).toBe('| a  |\n|:---|\n| 2  |');
  });

  it('falls back when columns were both removed and added with nothing to pair them', () => {
    const src = '| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |\n';
    expect(patched(src, 0, cmdAt('b', deleteColumn), cmdAt('c', deleteColumn), cmdAt('a', addColumn('right')))).toBeNull();
  });
});

describe('patchTable: column alignment identifies a column', () => {
  const EMPTY_ALIGNED = '| a |      |     |\n|---|:-----|----:|\n| 1 |      |     |\n';

  it('a new column next to empty aligned columns leaves their delimiter cells as written', () => {
    expect(afterEdit(EMPTY_ALIGNED, cmdAt('a', addColumn('right')))).toBe(
      '| a |  |      |     |\n|---|---|:-----|----:|\n| 1 |  |      |     |\n',
    );
  });

  it("an empty column's new alignment changes only its own delimiter cell", () => {
    expect(afterEdit(EMPTY_ALIGNED, cmdInCell(1, setColumnAlign('center')))).toBe(
      '| a |      |     |\n|---|:----:|----:|\n| 1 |      |     |\n',
    );
  });

  it("an empty column set to its empty neighbour's alignment changes only its own delimiter cell", () => {
    expect(afterEdit(EMPTY_ALIGNED, cmdInCell(1, setColumnAlign('right')))).toBe(
      '| a |      |     |\n|---|-----:|----:|\n| 1 |      |     |\n',
    );
  });

  it("a filled column's new alignment changes only its own delimiter cell", () => {
    expect(afterEdit(T, cmdAt('apple', setColumnAlign('right')))).toBe(T.replace('|:-------|', '|-------:|'));
  });

  // Two columns compete for one: X matches the header and 1200 body cells, Y matches 1202 body cells.
  const LONG_ROWS = 2000;
  const z = (i: number) => `z${i}`;
  const LONG_BASE =
    '| H | G |\n|:--|-----:|\n' +
    Array.from({ length: LONG_ROWS }, (_, k) => {
      const i = k + 1;
      return `| ${i <= 1200 ? z(i) : `x${i}`} | ${i <= 1202 ? z(i) : `y${i}`} |`;
    }).join('\n');
  const LONG_NEXT = '| H |\n|-----:|\n' + Array.from({ length: LONG_ROWS }, (_, k) => `| ${z(k + 1)} |`).join('\n');

  it('a matching header never outweighs one more equal row, however long the table', () => {
    const base = docFor(LONG_BASE).child(0);
    const next = docFor(LONG_NEXT).child(0);
    const rows = Array.from({ length: base.childCount }, (_, i) => ({ kind: 'change' as const, base: i, next: i }));
    expect(columnSources(base, next, rows)!(0)).toBe(1);
  });

  it('falls back when every one of more than a thousand rows changed', () => {
    const ctx = { baseline: LONG_BASE, from: 0, to: LONG_BASE.length, flavor: detectFlavor(LONG_BASE, 'markdown'), docPath: null, ast: () => parseMarkdownAst(LONG_BASE) };
    expect(patchContainer(docFor(LONG_NEXT).child(0), docFor(LONG_BASE).child(0), ctx)).toBeNull();
  });
});

describe('patchTable: columns removed and added in one save', () => {
  const SPARSE = '| F | A    | B          |\n|---|:----:|-----------:|\n| 1 | x    |            |\n| 2 |      |            |\n| 3 |      |            |\n';
  const SPARSE2 = SPARSE.replace('|---|:----:|-----------:|', '|---|------|------------|');
  const PLANS = '| Feature | Free | Pro      |\n|:--------|:----:|---------:|\n| a       | y    | y        |\n| b       | y    | y        |\n| c       |      | y        |\n';

  it('a mostly empty column deleted and one added keeps the surviving column as written', () => {
    expect(afterEdit(SPARSE, cmdAt('A', deleteColumn), cmdAt('B', addColumn('right')))).toBe(
      '| F | B          |  |\n|---|-----------:|---|\n| 1 |            |  |\n| 2 |            |  |\n| 3 |            |  |\n',
    );
  });

  it('the same without alignments', () => {
    expect(afterEdit(SPARSE2, cmdAt('A', deleteColumn), cmdAt('B', addColumn('right')))).toBe(
      '| F | B          |  |\n|---|------------|---|\n| 1 |            |  |\n| 2 |            |  |\n| 3 |            |  |\n',
    );
  });

  it('a column swapped for a new one filled like it keeps the surviving column as written', () => {
    const out = afterEdit(PLANS, cmdAt('Free', deleteColumn), cmdAt('Pro', addColumn('right')), typeInCell(5, 'y'), typeInCell(8, 'y'), typeInCell(11, 'y'));
    expect(out).toBe(
      '| Feature | Pro      |  |\n|:--------|---------:|---|\n| a       | y        | y |\n| b       | y        | y |\n| c       | y        | y |\n',
    );
  });

  it('a column swapped for a new one filled in part keeps the surviving column as written', () => {
    const out = afterEdit(PLANS, cmdAt('Free', deleteColumn), cmdAt('Pro', addColumn('right')), typeInCell(5, 'y'), typeInCell(8, 'y'));
    expect(out).toBe(
      '| Feature | Pro      |  |\n|:--------|---------:|---|\n| a       | y        | y |\n| b       | y        | y |\n| c       | y        |  |\n',
    );
  });

  it('falls back when a realigned empty column could be either of two once a column is also added', () => {
    const src = '| a |      |     |\n|---|:-----|----:|\n| 1 |      |     |\n';
    expect(patched(src, 0, cmdInCell(1, setColumnAlign('right')), cmdInCell(2, addColumn('right')))).toBeNull();
  });

  it('falls back when one of two identical columns is deleted', () => {
    const src = '| a |    |  |\n|---|----|--|\n| 1 |    |  |\n';
    expect(patched(src, 0, cmdInCell(1, deleteColumn))).toBeNull();
  });
});

describe('patchTable: inside other containers', () => {
  const QUOTED = '> | a  | b |\n> |:---|---|\n> | c  | d |\n';

  it('a row added in a quoted table takes its neighbour\'s quote marker', () => {
    expect(afterEdit(QUOTED, cmdAt('c', addRow('below')))).toBe(QUOTED + '> |   |  |\n');
  });

  it('deleting the header of a quoted table keeps the delimiter line as written', () => {
    expect(afterEdit(QUOTED, cmdAt('a', deleteRow))).toBe('> | c  | d |\n> |:---|---|\n');
  });

  it('a row added to a quoted table inside a list item takes its neighbour\'s indent and marker', () => {
    const src = '- x\n\n  > | a  | b |\n  > |----|---|\n  > | c  | d |\n';
    expect(afterEdit(src, cmdAt('c', addRow('below')))).toBe(src + '  > |   |  |\n');
  });

  it('an edited cell in a table inside a list item keeps the indent and padding', () => {
    const src = '- item\n\n  | a | b  |\n  |---|----|\n  | c | d  |\n';
    expect(afterEdit(src, replaceText('d', 'dd'))).toBe('- item\n\n  | a | b  |\n  |---|----|\n  | c | dd  |\n');
  });
});

describe('patchTable: the patcher wrote it', () => {
  it('returns the patched table for an alignment change', () => {
    expect(patched(T, 0, cmdAt('Name', setColumnAlign('center')))).toBe(T.replace('|:-------|', '|:------:|').slice(0, -1));
  });

  it('returns the patched table for a column added', () => {
    expect(patched(T, 0, cmdAt('Qty', addColumn('right')))).toBe(
      '| Name   | Qty |  |\n|:-------|----:|---|\n| apple  |   3 |  |\n| pear   |  12 |  |',
    );
  });

  it('returns the patched table for a column deleted', () => {
    expect(patched(T, 0, cmdAt('Name', deleteColumn))).toBe('| Qty |\n|----:|\n|   3 |\n|  12 |');
  });

  it('returns the patched table for the header row deleted', () => {
    expect(patched(T, 0, cmdAt('Name', deleteRow))).toBe('| apple  |   3 |\n|:-------|----:|\n| pear   |  12 |');
  });
});
