// @vitest-environment jsdom
import { vi } from 'vitest';
import type { EditorView } from 'prosemirror-view';

// A recording stand-in for the Live typewriter driver: jsdom has no layout, so
// what can be asserted is whether DocumentView ASKS for a hold, not where the
// page would scroll. The real pointer tracker is used, so the drag guard and
// the release re-arm run as they do in the app.
const holds = vi.fn();
let liveView: EditorView | null = null;
vi.mock('../writingmodes/pmTypewriter', () => ({
  pmTypewriter: (view: EditorView) => {
    liveView = view;
    return { holdCaret: holds, setEndPadding: () => {} };
  },
}));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => new Promise<() => void>(() => {}) }),
}));

import { describe, it, expect, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { TextSelection } from 'prosemirror-state';
import { DocumentView } from './DocumentView';
import { DocumentSession } from '../files/documentSession';
import { formatForPath } from '../files/fileTypes';
import { resetPointerStateForTests } from '../writingmodes/pointerState';

if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (this: Range) { return [] as unknown as DOMRectList; };
  Range.prototype.getBoundingClientRect = function (this: Range) { return new DOMRect(); };
}
if (typeof document.execCommand !== 'function') document.execCommand = () => false;

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(async () => {
  if (root) { await act(async () => root!.unmount()); root = null; }
  container?.remove();
  container = null;
  liveView = null;
  holds.mockClear();
  resetPointerStateForTests();
});

async function mount() {
  const path = '/tmp/typewriter-box.md';
  const session = new DocumentSession({
    path, format: formatForPath(path), meta: { eol: 'lf', hadBom: false },
    text: '- [ ] first\n- [ ] second\n\nlast paragraph\n',
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(
    <DocumentView
      doc={{ id: 'tw', session, viewMode: 'live' }} effectiveTheme="light" modes={{ typewriter: true, focus: false }}
      onSetWritingMode={() => {}} onExport={() => {}}
      onDirtyChange={() => {}} onLiveAvailableChange={() => {}} onError={() => {}} onInfo={() => {}}
    />,
  ));
  holds.mockClear();
}

const box = () => container!.querySelector<HTMLInputElement>('input.task-checkbox')!;
const checked = () => {
  const out: unknown[] = [];
  liveView!.state.doc.descendants((n) => { if (n.type.name === 'listItem') out.push(n.attrs.checked); });
  return out;
};
const fire = (target: EventTarget, type: string) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
const caretTo = (text: string) => act(async () => {
  let at = -1;
  liveView!.state.doc.descendants((n, p) => { if (at < 0 && n.isText && n.text === text) at = p + 1; });
  liveView!.dispatch(liveView!.state.tr.setSelection(TextSelection.create(liveView!.state.doc, at)));
});

describe('typewriter mode and the Live checkbox', () => {
  it('a click on a box asks for no hold, so the page does not scroll', async () => {
    await mount();
    await act(async () => {
      // The order a browser sends them in: the pointer is up before the click.
      fire(box(), 'pointerdown');
      fire(box(), 'mousedown');
      fire(box(), 'pointerup');
      fire(box(), 'mouseup');
      fire(box(), 'click');
    });
    expect(checked()[0]).toBe(true);
    expect(holds).not.toHaveBeenCalled();
  });

  it('a change that leaves the caret where it was asks for no hold', async () => {
    await mount();
    await act(async () => { box().click(); });
    expect(checked()[0]).toBe(true);
    expect(holds).not.toHaveBeenCalled();
  });

  it('a caret move still holds', async () => {
    await mount();
    await caretTo('last paragraph');
    expect(holds).toHaveBeenCalled();
  });

  it('a press that moved the caret holds when the pointer is released', async () => {
    await mount();
    await act(async () => { fire(window, 'pointerdown'); });
    await caretTo('last paragraph');
    holds.mockClear();
    await act(async () => { fire(window, 'pointerup'); });
    expect(holds).toHaveBeenCalledTimes(1);
  });
});
