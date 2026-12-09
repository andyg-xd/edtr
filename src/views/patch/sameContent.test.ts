import { describe, it, expect, vi } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { sameContent } from './sameContent';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (p: string) => `CONVERTED:${p}`,
  invoke: vi.fn(),
}));

function firstBlock(src: string, docPath: string | null = null): PMNode {
  const r = buildLiveDoc(src, docPath);
  if (!r.ok) throw new Error('degraded');
  return r.doc.child(0);
}

describe('sameContent', () => {
  it('ignores srcFrom, srcTo and blockId', () => {
    expect(sameContent(firstBlock('- a\n'), firstBlock('\n\n- a\n'))).toBe(true);
  });

  it('ignores displaySrc', () => {
    const withPath = firstBlock('- ![p](pic.png)\n', '/tmp/doc.md');
    const without = firstBlock('- ![p](pic.png)\n');
    expect(sameContent(withPath, without)).toBe(true);
  });

  it('sees a text change', () => {
    expect(sameContent(firstBlock('- a\n'), firstBlock('- b\n'))).toBe(false);
  });

  it('ignores header and align only when asked', () => {
    const left = firstBlock('| a |\n| :-- |\n| b |\n');
    const right = firstBlock('| a |\n| --: |\n| b |\n');
    expect(sameContent(left, right)).toBe(false);
    expect(sameContent(left, right, { ignoreCellAttrs: true })).toBe(true);
  });
});
