import { describe, it, expect } from 'vitest';
import { parseMarkdownAst } from '../../doc/parse';
import { findNodeAt, linePrefix, prefixLines } from './source';

describe('findNodeAt', () => {
  const src = '- a\n  - b\n  - c\n';
  const ast = parseMarkdownAst(src);

  it('returns the nested list for its exact offsets', () => {
    const node = findNodeAt(ast, 6, 15);
    expect(node?.type).toBe('list');
    expect(src.slice(node.position.start.offset, node.position.end.offset)).toBe('- b\n  - c');
  });

  it('returns the block, not the root, when the block ends the file without a newline', () => {
    expect(findNodeAt(parseMarkdownAst('> a\n>\n> b'), 0, 9)?.type).toBe('blockquote');
  });

  it('returns null for an off-by-one range', () => {
    expect(findNodeAt(ast, 6, 14)).toBeNull();
    expect(findNodeAt(ast, 7, 15)).toBeNull();
  });
});

describe('linePrefix', () => {
  it('returns the text from the start of the line to the offset', () => {
    expect(linePrefix('> - x\n> - y', 8)).toBe('> ');
  });

  it('returns the whole head on the first line', () => {
    expect(linePrefix('  - x', 2)).toBe('  ');
  });
});

describe('prefixLines', () => {
  it('leaves line one alone and trims the prefix on empty lines', () => {
    expect(prefixLines('a\n\nb', '> ')).toBe('a\n>\n> b');
  });
});
