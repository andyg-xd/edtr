// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { buildLiveDoc } from './liveModel';
import { LiveView } from './LiveView';
import { getDirtyBlockIds } from './dirtyTracking';

const SOURCE = '- [ ] first\n- [x] second\n- plain\n\n```\ncode\n```\n';

let container: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  container = null;
  root = null;
});

async function render(node: ReactElement): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(node));
  return container;
}

async function mount(source = SOURCE, editable = true) {
  const r = buildLiveDoc(source);
  if (!r.ok) throw new Error('fixture degraded');
  let view: EditorView | null = null;
  const el = await render(createElement(LiveView, {
    doc: r.doc,
    editable,
    onViewReady: (v: EditorView | null) => { if (v) view = v; },
  }));
  return { el, view: view! as EditorView };
}

const boxes = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLInputElement>('input.task-checkbox'));
const items = (v: EditorView) => {
  const out: (boolean | null)[] = [];
  v.state.doc.descendants((n) => { if (n.type.name === 'listItem') out.push(n.attrs.checked as boolean | null); });
  return out;
};
const cmdEnter = (v: EditorView) => {
  const e = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, ctrlKey: true, bubbles: true, cancelable: true });
  v.dom.dispatchEvent(e);
  return e;
};

describe('task item boxes in Markdown Live', () => {
  it('renders a live checkbox for task items and none for plain items', async () => {
    const { el } = await mount();
    const found = boxes(el);
    expect(found).toHaveLength(2);
    expect(found.every((b) => !b.disabled)).toBe(true);
    expect(el.querySelectorAll('li')).toHaveLength(3);
  });

  it('clicking a box ticks the item and marks the list changed', async () => {
    const { el, view } = await mount();
    const [first] = boxes(el);
    await act(async () => first.click());
    expect(items(view)[0]).toBe(true);
    expect(boxes(el)[0].checked).toBe(true);
    expect(getDirtyBlockIds(view.state).size).toBe(1);
  });

  it('clicking a box does not move the caret', async () => {
    const { el, view } = await mount();
    let pos = 0;
    view.state.doc.descendants((n, p) => { if (n.isText && n.text === 'second') pos = p + 2; });
    await act(async () => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos))));
    await act(async () => boxes(el)[0].click());
    expect(view.state.selection.from).toBe(pos);
  });

  it('pressing the mouse on a box is cancelled so focus and caret stay put', async () => {
    const { el } = await mount();
    const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    boxes(el)[0].dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  it('⌘Z after a click unticks the box', async () => {
    const { el, view } = await mount();
    await act(async () => boxes(el)[0].click());
    expect(items(view)[0]).toBe(true);
    await act(async () => {
      view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', keyCode: 90, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(items(view)[0]).toBe(false);
    expect(boxes(el)[0].checked).toBe(false);
    expect(getDirtyBlockIds(view.state).size).toBe(0);
  });

  it('double-clicking a box nets to no change', async () => {
    const { el, view } = await mount();
    await act(async () => boxes(el)[0].click());
    await act(async () => boxes(el)[0].click());
    expect(items(view)[0]).toBe(false);
    expect(getDirtyBlockIds(view.state).size).toBe(0);
  });

  it('the box is named after its item for screen readers', async () => {
    const { el } = await mount();
    expect(boxes(el)[0].getAttribute('aria-label')).toBe('first');
  });

  it('the name comes from the first block, not nested items', async () => {
    const { el } = await mount('- [ ] buy\n  - [ ] milk\n');
    expect(boxes(el)[0].getAttribute('aria-label')).toBe('buy');
  });

  it('a read-only view shows a disabled box (a disabled input ignores click, so the editable guard is defence in depth)', async () => {
    const { el, view } = await mount(SOURCE, false);
    const [first] = boxes(el);
    expect(first.disabled).toBe(true);
    await act(async () => first.click());
    expect(items(view)[0]).toBe(false);
  });

  it('⌘Return ticks the item the caret is in', async () => {
    const { view } = await mount();
    let pos = 0;
    view.state.doc.descendants((n, p) => { if (n.isText && n.text === 'first') pos = p + 2; });
    await act(async () => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos))));
    await act(async () => { cmdEnter(view); });
    expect(items(view)[0]).toBe(true);
  });

  it('⌘Return inside a code block still leaves the code block', async () => {
    const { view } = await mount('- [ ] item\n\n  ```\n  code\n  ```\n');
    let pos = 0;
    view.state.doc.descendants((n, p) => { if (n.type.name === 'codeBlock') pos = p + 2; });
    await act(async () => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos))));
    await act(async () => { cmdEnter(view); });
    expect(items(view)[0]).toBe(false);
    expect(view.state.selection.$from.parent.type.name).toBe('paragraph');
  });
});
