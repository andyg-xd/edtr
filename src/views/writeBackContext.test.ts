import { describe, it, expect, vi } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { liveSchema } from './liveSchema';
import { buildLiveDoc } from './liveModel';
import { blockIdentityPlugin } from './blockIdentity';
import { dirtyTrackingPlugin, getDirtyBlockIds } from './dirtyTracking';
import { writeBack } from './ViewSync';
import { detectFlavor } from '../doc/flavor';
import { patchContainer } from './patch/patchContainer';

vi.mock('./patch/patchContainer', () => ({ patchContainer: vi.fn(() => null) }));

describe('writeBack hands the container patcher its context', () => {
  it('passes the block range and doc path, and falls back to the whole-block rewrite on null', () => {
    const src = 'Intro\n\n- a\n- b\n';
    const r = buildLiveDoc(src);
    if (!r.ok) throw new Error('degraded');
    const base = r.doc;
    const list = base.child(1);
    let state = EditorState.create({ doc: base, schema: liveSchema, plugins: [blockIdentityPlugin(), dirtyTrackingPlugin()] });
    let pos = -1;
    state.doc.descendants((n, p) => {
      if (pos === -1 && n.isText && n.text === 'b') pos = p;
    });
    state = state.apply(state.tr.insertText('ee', pos + 1));
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));

    const out = writeBack(state.doc, src, getDirtyBlockIds(state), detectFlavor(src, 'markdown'), base, '/tmp/doc.md');

    expect(patchContainer).toHaveBeenCalledTimes(1);
    const ctx = vi.mocked(patchContainer).mock.calls[0][2];
    expect(ctx.from).toBe(list.attrs.srcFrom);
    expect(ctx.to).toBe(list.attrs.srcTo);
    expect(ctx.docPath).toBe('/tmp/doc.md');
    expect(out).toBe('Intro\n\n- a\n- bee\n');
  });
});
