import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EditorState, type Transaction } from 'prosemirror-state';
import type { Node as PMNode } from 'prosemirror-model';
import { liveSchema } from './liveSchema';
import { buildLiveDoc } from './liveModel';
import { blockIdentityPlugin } from './blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from './dirtyTracking';
import { serializeBlock } from './markdownSerializer';
import { writeBack } from './ViewSync';
import { detectFlavor } from '../doc/flavor';
import { patchContainer } from './patch/patchContainer';

vi.mock('./liveModel', async (importOriginal) => {
  const real = await importOriginal<typeof import('./liveModel')>();
  return { ...real, buildLiveDoc: vi.fn(real.buildLiveDoc) };
});

vi.mock('./patch/patchContainer', async (importOriginal) => {
  const real = await importOriginal<typeof import('./patch/patchContainer')>();
  return { patchContainer: vi.fn(real.patchContainer) };
});

function docFor(src: string): PMNode {
  const r = buildLiveDoc(src);
  if (!r.ok) throw new Error('degraded');
  return r.doc;
}

const replaceText = (needle: string, text: string) => (state: EditorState): Transaction => {
  let pos = -1;
  state.doc.descendants((node, p) => {
    if (pos === -1 && node.isText && node.text === needle) pos = p;
  });
  return state.tr.insertText(text, pos, pos + needle.length);
};

function edited(src: string, ...edits: ((s: EditorState) => Transaction)[]) {
  const base = docFor(src);
  let next = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
  for (const edit of edits) next = next.apply(edit(next));
  return { base, next };
}

const L = '- lead\n\n';

describe('writeBack checks every patched container in one parse of the output', () => {
  beforeEach(() => {
    vi.mocked(buildLiveDoc).mockClear();
    vi.mocked(patchContainer).mockClear();
  });

  it('parses the output once, however many containers were patched', () => {
    const src = L + '* one\n*   two\n\n>  quoted\n\n| a  | b |\n|----|---|\n| 1  | 2 |\n';
    const { base, next } = edited(src, replaceText('one', 'uno'), replaceText('quoted', 'cited'), replaceText('1', 'x'));
    vi.mocked(buildLiveDoc).mockClear();
    const out = writeBack(next.doc, src, getDirtyBlockIds(next), detectFlavor(src, 'markdown'), base);
    expect(out).toBe(L + '* uno\n*   two\n\n>  cited\n\n| a  | b |\n|----|---|\n| x  | 2 |\n');
    expect(vi.mocked(patchContainer)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(buildLiveDoc)).toHaveBeenCalledTimes(1);
  });

  it('parses nothing when no container was patched', () => {
    const src = 'one\n\ntwo\n';
    const { base, next } = edited(src, replaceText('one', 'uno'));
    vi.mocked(buildLiveDoc).mockClear();
    expect(writeBack(next.doc, src, getDirtyBlockIds(next), detectFlavor(src, 'markdown'), base)).toBe('uno\n\ntwo\n');
    expect(vi.mocked(buildLiveDoc)).not.toHaveBeenCalled();
  });

  it('writes today\'s rewrite for a patch that does not parse back, and keeps the patches that do', () => {
    const src = L + '* a\n* b\n\n>  q one\n';
    const { base, next } = edited(src, replaceText('b', 'bee'), replaceText('q one', 'q two'));
    // The list's patch still holds the old text; the quote's is right and in its own spacing.
    vi.mocked(patchContainer).mockImplementation((block) => (block.type.name === 'bulletList' ? '* a\n* b' : '>  q two'));
    const flavor = detectFlavor(src, 'markdown');
    const out = writeBack(next.doc, src, getDirtyBlockIds(next), flavor, base);
    expect(out).toBe(L + serializeBlock(next.doc.child(1), flavor) + '\n\n>  q two\n');
    expect(out).not.toContain('* b\n');
  });

  it('writes today\'s rewrite for a patch that carries text past its own block', () => {
    const src = L + '* a\n* b\n';
    const { base, next } = edited(src, replaceText('b', 'bee'));
    vi.mocked(patchContainer).mockImplementation(() => '* a\n* bee\n\n# not part of the list');
    const flavor = detectFlavor(src, 'markdown');
    expect(writeBack(next.doc, src, getDirtyBlockIds(next), flavor, base)).toBe(L + serializeBlock(next.doc.child(1), flavor) + '\n');
  });
});
