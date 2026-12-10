import { describe, it, expect, vi, afterEach } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { liveSchema } from '../liveSchema';
import { buildLiveDoc } from '../liveModel';
import { blockIdentityPlugin } from '../blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from '../dirtyTracking';
import { serializeBlock } from '../markdownSerializer';
import { writeBack } from '../ViewSync';
import { detectFlavor } from '../../doc/flavor';
import { patchList } from './patchList';

vi.mock('./patchList', () => ({ patchList: vi.fn() }));

describe('a patcher that throws', () => {
  afterEach(() => vi.restoreAllMocks());

  it('leaves the block to today\'s rewrite and says so in a development build', () => {
    vi.mocked(patchList).mockImplementation(() => {
      throw new TypeError('a patcher bug');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const src = '- lead\n\n* a\n* b\n';
    const r = buildLiveDoc(src);
    if (!r.ok) throw new Error('degraded');
    let state = EditorState.create({ doc: r.doc, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
    let pos = -1;
    state.doc.descendants((node, p) => {
      if (pos === -1 && node.isText && node.text === 'b') pos = p;
    });
    state = state.apply(state.tr.insertText('ee', pos + 1));
    const flavor = detectFlavor(src, 'markdown');

    const out = writeBack(state.doc, src, getDirtyBlockIds(state), flavor, r.doc);

    expect(vi.mocked(patchList)).toHaveBeenCalledTimes(1);
    expect(out).toBe('- lead\n\n' + serializeBlock(state.doc.child(1), flavor) + '\n');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][1])).toContain('a patcher bug');
  });
});
