import { describe, it, expect, vi } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import { liveSchema } from './liveSchema';
import { blockIdentityPlugin } from './blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from './dirtyTracking';
import { toLive, writeBack } from './ViewSync';
import { detectFlavor } from '../doc/flavor';
import { parseMarkdownAst } from '../doc/parse';

vi.mock('../doc/parse', async (importOriginal) => {
  const real = await importOriginal<typeof import('../doc/parse')>();
  return { ...real, parseMarkdownAst: vi.fn(real.parseMarkdownAst) };
});

const replaceText = (needle: string, text: string) => (state: EditorState): Transaction => {
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text === needle) pos = p;
  });
  return state.tr.insertText(text, pos, pos + needle.length);
};

describe('writeBack reuses the parse Live view was built from', () => {
  const src = '- lead\n\n* one\n*   two\n\n>  quoted\n';

  it('parses only the output when the baseline came from Live view', () => {
    const live = toLive(src);
    if (!live.ok) throw new Error('degraded');
    let state = EditorState.create({ doc: live.doc, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
    state = state.apply(replaceText('one', 'uno')(state));
    state = state.apply(replaceText('quoted', 'cited')(state));
    vi.mocked(parseMarkdownAst).mockClear();
    const out = writeBack(state.doc, src, getDirtyBlockIds(state), detectFlavor(src, 'markdown'), live.doc);
    expect(out).toBe('- lead\n\n* uno\n*   two\n\n>  cited\n');
    expect(vi.mocked(parseMarkdownAst).mock.calls.map(([text]) => text)).toEqual([out]);
  });

  it('leaves the shared parse as it was after saves', () => {
    vi.mocked(parseMarkdownAst).mockClear();
    const live = toLive(src);
    if (!live.ok) throw new Error('degraded');
    const tree = vi.mocked(parseMarkdownAst).mock.results[0].value;
    const before = JSON.stringify(tree);
    let state = EditorState.create({ doc: live.doc, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
    state = state.apply(replaceText('two', 'zwei')(state));
    writeBack(state.doc, src, getDirtyBlockIds(state), detectFlavor(src, 'markdown'), live.doc);
    state = state.apply(replaceText('quoted', 'cited')(state));
    writeBack(state.doc, src, getDirtyBlockIds(state), detectFlavor(src, 'markdown'), live.doc);
    expect(JSON.stringify(tree)).toBe(before);
  });

  it('parses the baseline itself when it is not the text Live view was built from', () => {
    const live = toLive(src);
    if (!live.ok) throw new Error('degraded');
    const other = src.replace('lead', 'head');
    let state = EditorState.create({ doc: live.doc, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
    state = state.apply(replaceText('one', 'uno')(state));
    vi.mocked(parseMarkdownAst).mockClear();
    writeBack(state.doc, other, getDirtyBlockIds(state), detectFlavor(other, 'markdown'), live.doc);
    expect(vi.mocked(parseMarkdownAst).mock.calls.map(([text]) => text)).toContain(other);
  });
});
