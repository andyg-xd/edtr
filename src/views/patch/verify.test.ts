import { describe, it, expect, vi } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { detectFlavor } from '../../doc/flavor';
import { parseMarkdownAst } from '../../doc/parse';
import { verifyInContext } from './verify';
import type { RewriteCtx } from './types';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (p: string) => `CONVERTED:${p}`,
  invoke: vi.fn(),
}));

function listAt(src: string, docPath: string | null = null): PMNode {
  const r = buildLiveDoc(src, docPath);
  if (!r.ok) throw new Error('degraded');
  return r.doc.child(1);
}

function ctxFor(baseline: string, docPath: string | null = null): RewriteCtx {
  const base = listAt(baseline, docPath);
  return {
    baseline,
    from: base.attrs.srcFrom,
    to: base.attrs.srcTo,
    flavor: detectFlavor(baseline, 'markdown'),
    docPath,
    ast: () => parseMarkdownAst(baseline),
  };
}

describe('verifyInContext', () => {
  const src = 'Intro\n\n- [X] a\n- b\n';

  it('accepts a candidate that parses back to the edited block', () => {
    const block = listAt('Intro\n\n- [X] a\n- bee\n');
    expect(verifyInContext('- [X] a\n- bee', block, ctxFor(src))).toBe(true);
  });

  it('rejects a candidate that still holds the old text', () => {
    const block = listAt('Intro\n\n- [X] a\n- bee\n');
    expect(verifyInContext('- [X] a\n- b', block, ctxFor(src))).toBe(false);
  });

  it('accepts a candidate with a picture when the doc path is given', () => {
    const base = 'Intro\n\n- ![p](pic.png)\n- b\n';
    const block = listAt('Intro\n\n- ![p](pic.png)\n- bee\n', '/tmp/doc.md');
    expect(verifyInContext('- ![p](pic.png)\n- bee', block, ctxFor(base, '/tmp/doc.md'))).toBe(true);
  });

  it('finds the block where an indented candidate starts', () => {
    const base = 'Intro\n\n* a\n *  b\n';
    const block = listAt('Intro\n\n *  b\n');
    expect(verifyInContext(' *  b', block, ctxFor(base))).toBe(true);
  });

  it('rejects an indented candidate that no longer parses as the edited block', () => {
    const base = 'Intro\n\n* a\n *  b\n';
    const block = listAt('Intro\n\n *  b\n');
    expect(verifyInContext('    *  b', block, ctxFor(base))).toBe(false);
  });
});
