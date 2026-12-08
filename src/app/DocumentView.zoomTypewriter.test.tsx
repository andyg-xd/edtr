// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';

// Count every hold, in either view, without changing what a hold does.
const holds = vi.hoisted(() => ({ n: 0 }));
vi.mock('../writingmodes/codeTypewriter', async (orig) => {
  const actual = await orig<typeof import('../writingmodes/codeTypewriter')>();
  return { ...actual, codeTypewriter: (...a: Parameters<typeof actual.codeTypewriter>) => {
    const t = actual.codeTypewriter(...a);
    return { ...t, holdCaret: (r: number) => { holds.n++; t.holdCaret(r); } };
  } };
});
vi.mock('../writingmodes/pmTypewriter', async (orig) => {
  const actual = await orig<typeof import('../writingmodes/pmTypewriter')>();
  return { ...actual, pmTypewriter: (...a: Parameters<typeof actual.pmTypewriter>) => {
    const t = actual.pmTypewriter(...a);
    return { ...t, holdCaret: (r: number) => { holds.n++; t.holdCaret(r); } };
  } };
});
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => new Promise<() => void>(() => {}) }),
}));
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (this: Range) { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function (this: Range) { return new DOMRect(); };
}
if (typeof document.execCommand !== 'function') document.execCommand = () => false;

import { createRoot } from 'react-dom/client';
import { act, createRef } from 'react';
import { DocumentView, type DocumentViewHandle } from './DocumentView';
import { DocumentSession } from '../files/documentSession';
import { formatForPath } from '../files/fileTypes';
import type { OpenDoc, ViewMode } from '../files/openDocuments';

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(async () => {
  if (root) { await act(async () => root!.unmount()); root = null; }
  container?.remove();
  container = null;
});

async function show(doc: OpenDoc, typewriter: boolean, docZoom: number, zoomLevel: number) {
  if (!root) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  await act(async () => root!.render(
    <DocumentView
      key="d" ref={createRef<DocumentViewHandle>()} doc={doc} effectiveTheme="light"
      modes={{ typewriter, focus: false }} docZoom={docZoom} zoomLevel={zoomLevel}
      onSetWritingMode={() => {}} onExport={() => {}}
      onDirtyChange={() => {}} onLiveAvailableChange={() => {}} onError={() => {}} onInfo={() => {}}
    />,
  ));
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 120)); });
const doc = (mode: ViewMode): OpenDoc => ({
  id: 'd', viewMode: mode,
  session: new DocumentSession({ path: '/tmp/t.md', format: formatForPath('/tmp/t.md'), meta: { eol: 'lf', hadBom: false }, text: '# a\n\nb\n' }),
});

describe.each(['code', 'live'] as const)('typewriter mode re-holds after a zoom change (%s)', (mode) => {
  it('holds again when the document zoom changes, without the caret moving', async () => {
    const d = doc(mode);
    await show(d, true, 1, 100);
    await settle();
    const before = holds.n;
    await show(d, true, 2, 200);
    await settle();
    expect(holds.n).toBeGreaterThan(before);
  });

  it('holds again when only the page (whole-window) zoom changes', async () => {
    const d = doc(mode);
    await show(d, true, 1, 100);
    await settle();
    const before = holds.n;
    await show(d, true, 1, 150);
    await settle();
    expect(holds.n).toBeGreaterThan(before);
  });

  it('holds nothing on a zoom change while typewriter mode is off', async () => {
    const d = doc(mode);
    await show(d, false, 1, 100);
    await settle();
    const before = holds.n;
    await show(d, false, 2, 200);
    await settle();
    expect(holds.n).toBe(before);
  });
});
