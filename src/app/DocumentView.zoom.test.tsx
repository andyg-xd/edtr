// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act, createRef } from 'react';
import { EditorView as CMEditorView } from '@codemirror/view';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DocumentView, type DocumentViewHandle } from './DocumentView';
import { DocumentSession } from '../files/documentSession';
import { formatForPath } from '../files/fileTypes';
import type { OpenDoc, ViewMode } from '../files/openDocuments';
import { MODES_OFF } from '../settings/writingModes';

// The same jsdom accommodations as DocumentView.undo.test.tsx.
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => new Promise<() => void>(() => {}) }),
}));
if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (this: Range) { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function (this: Range) { return new DOMRect(); };
}
if (typeof document.execCommand !== 'function') document.execCommand = () => false;

const MD = '# Title\r\n\r\nalpha   with  odd   spacing  \r\n\r\n| a   | bb |\r\n|-----|----|\r\n| ccc | d  |\r\n';
const HTML = '<!doctype html>\n<html>\n  <head><style>  p { color: red }  </style></head>\n  <body>\n    <p>alpha   text</p>\n  </body>\n</html>\n';

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(async () => {
  if (root) { await act(async () => root!.unmount()); root = null; }
  container?.remove();
  container = null;
});

function makeDoc(path: string, text: string, viewMode: ViewMode): OpenDoc {
  const session = new DocumentSession({ path, format: formatForPath(path), meta: { eol: 'lf', hadBom: false }, text });
  return { id: 'd', session, viewMode };
}

async function setup() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const ref = createRef<DocumentViewHandle>();
  let dirty = false;
  const show = async (doc: OpenDoc, docZoom = 1) => {
    await act(async () => root!.render(
      <DocumentView
        key={doc.id} ref={ref} doc={doc} effectiveTheme="light" modes={MODES_OFF} docZoom={docZoom} zoomLevel={Math.round(docZoom * 100)}
        onSetWritingMode={() => {}} onExport={() => {}}
        onDirtyChange={(d) => { dirty = d; }} onLiveAvailableChange={() => {}} onError={() => {}} onInfo={() => {}}
      />,
    ));
  };
  return { ref, show, dirty: () => dirty };
}

const cmDom = () => container!.querySelector<HTMLElement>('.cm-editor')!;
const liveView = () => container!.querySelector<HTMLElement>('.live-view')!;
const htmlRoot = () => container!.querySelector('.html-live-view')!.shadowRoot!.querySelector<HTMLElement>('html')!;

describe('DocumentView: document-only zoom in each view', () => {
  it('Code view: the editor text is sized relative to its normal size', async () => {
    const m = await setup();
    await m.show(makeDoc('/tmp/z.md', MD, 'code'), 2);
    expect(cmDom().style.fontSize).toBe('2em');
    await m.show(makeDoc('/tmp/z.md', MD, 'code'), 1.5);
    expect(cmDom().style.fontSize).toBe('1.5em');
  });

  it('Markdown Live: the document zoom is handed to the page as a variable', async () => {
    const m = await setup();
    await m.show(makeDoc('/tmp/z.md', MD, 'live'), 2);
    expect(liveView().style.getPropertyValue('--edtr-doc-zoom')).toBe('2');
  });

  it("Markdown Live's stylesheet zooms the document inside its scroller", () => {
    const css = readFileSync(resolve(__dirname, '../styles/canvas.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.live-view \.ProseMirror\s*\{[^}]*zoom:\s*var\(--edtr-doc-zoom,\s*1\)/);
  });

  it("HTML Live: the page root is zoomed inline and important, so the file's CSS cannot undo it", async () => {
    const m = await setup();
    await m.show(makeDoc('/tmp/z.html', HTML, 'live'), 2);
    expect(htmlRoot().style.getPropertyValue('zoom')).toBe('2');
    expect(htmlRoot().style.getPropertyPriority('zoom')).toBe('important');
    await m.show(makeDoc('/tmp/z.html', HTML, 'live'), 1);
    expect(htmlRoot().style.getPropertyValue('zoom')).toBe('1');
  });
});

describe.each([
  { label: 'Code', path: '/tmp/z.md', text: MD, mode: 'code' as const },
  { label: 'Markdown Live', path: '/tmp/z.md', text: MD, mode: 'live' as const },
  { label: 'HTML Live', path: '/tmp/z.html', text: HTML, mode: 'live' as const },
])('DocumentView: zoom never touches the file ($label)', ({ path, text, mode }) => {
  it('zooming in and back out leaves the window saved and the text byte-identical', async () => {
    const m = await setup();
    const doc = makeDoc(path, text, mode);
    for (const z of [1, 2, 3, 0.5, 1]) {
      await m.show(doc, z);
      expect(m.dirty(), `at ${z}`).toBe(false);
    }
    expect(m.ref.current!.flushToSource()).toBe(true);
    expect(doc.session.text).toBe(text);
  });
});

describe('DocumentView: zoom across a Code ↔ Live switch', () => {
  it('a resumed Code view takes the current zoom, not the one it was left at', async () => {
    const m = await setup();
    let doc = makeDoc('/tmp/z.md', MD, 'code');
    await m.show(doc, 2);
    await act(async () => {
      const v = CMEditorView.findFromDOM(cmDom())!;
      v.dispatch({ changes: { from: v.state.doc.length, insert: 'x' } });
    });
    doc = { ...doc, viewMode: 'live' };
    await m.show(doc, 2);
    expect(m.ref.current!.flushToSource()).toBe(true);
    await m.show(doc, 1.5);
    doc = { ...doc, viewMode: 'code' };
    await m.show(doc, 1.5);
    expect(cmDom().style.fontSize).toBe('1.5em');
  });

  it('the status bar shows the window level whenever it is not 100%', async () => {
    const m = await setup();
    await m.show(makeDoc('/tmp/z.md', MD, 'code'), 1.5);
    expect(container!.querySelector('.status-bar-zoom')?.textContent).toBe('150%');
    await m.show(makeDoc('/tmp/z.md', MD, 'code'), 1);
    expect(container!.querySelector('.status-bar-zoom')).toBeNull();
  });
});

describe.each([
  { label: 'Code', mode: 'code' as const },
  { label: 'Markdown Live', mode: 'live' as const },
])('DocumentView: an open find survives a zoom change ($label)', ({ mode }) => {
  it('keeps its matches and its current match', async () => {
    const m = await setup();
    const doc = makeDoc('/tmp/z.md', '# alpha\n\nalpha beta alpha\n', mode);
    await m.show(doc, 1);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { m.ref.current!.openFind(); });
    await act(async () => {
      const el = container!.querySelector<HTMLInputElement>('.find-input')!;
      setter.call(el, 'alpha');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    await act(async () => { m.ref.current!.findNext(); });
    const before = container!.querySelector('.find-count')!.textContent;
    expect(before).toMatch(/3/);
    await m.show(doc, 2);
    await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
    expect(container!.querySelector('.find-count')!.textContent).toBe(before);
  });
});

describe('typewriter end padding is not zoomed a second time', () => {
  // The pad is measured in screen px from the scroller's height, but applied
  // to the page inside the zoom, which would scale it again: at 50% the last
  // lines could never reach the hold line, at 300% a huge blank tail.
  it('Markdown Live divides the pad by the document zoom', () => {
    const css = readFileSync(resolve(__dirname, '../styles/canvas.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.live-view\.edtr-typewriter \.ProseMirror\s*\{\s*padding-bottom:\s*calc\(var\(--edtr-end-pad, 0px\) \/ var\(--edtr-doc-zoom, 1\)\)/);
  });

  it('HTML Live divides it too, and its page root carries the zoom to divide by', async () => {
    const m = await setup();
    await m.show(makeDoc('/tmp/z.html', HTML, 'live'), 2);
    expect(htmlRoot().style.getPropertyValue('--edtr-doc-zoom')).toBe('2');
    const shadowCss = Array.from(container!.querySelector('.html-live-view')!.shadowRoot!.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(shadowCss).toContain('.ProseMirror{padding-bottom:calc(var(--edtr-end-pad, 0px) / var(--edtr-doc-zoom, 1))}');
  });
});
