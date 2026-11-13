import type { Node as PMNode } from 'prosemirror-model';
import type { NodeView, NodeViewConstructor, ViewMutationRecord } from 'prosemirror-view';
import { toggleTaskAt } from '../commands/markdownTaskCommands';

const nameOf = (node: PMNode) => node.textContent.trim() || 'Task';

/**
 * Markdown Live's list item. A plain item is the bare `<li>`; a task item is
 * `li.task-item > input.task-checkbox + div.task-body`, the box live where the
 * schema's own `toDOM` draws a disabled one for the clipboard.
 */
export const taskItemView: NodeViewConstructor = (initial, view, getPos) => {
  let node = initial;

  if (node.attrs.checked === null) {
    const li = document.createElement('li');
    const plain: NodeView = {
      dom: li,
      contentDOM: li,
      update: (next) => next.type === node.type && next.attrs.checked === null,
    };
    return plain;
  }

  const dom = document.createElement('li');
  dom.className = 'task-item';

  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'task-checkbox';
  box.setAttribute('contenteditable', 'false');
  box.tabIndex = -1;
  box.checked = node.attrs.checked === true;
  box.disabled = !view.editable;
  box.setAttribute('aria-label', nameOf(node));
  // The caret stays where it was; a press on the box is not a click in the text.
  box.addEventListener('mousedown', (e) => e.preventDefault());
  box.addEventListener('click', (e) => {
    e.preventDefault();
    if (!view.editable) return;
    const pos = getPos();
    if (pos !== undefined) toggleTaskAt(pos)(view.state, view.dispatch);
    // A cancelled click makes the browser put the box back after this handler returns.
    queueMicrotask(() => { box.checked = node.attrs.checked === true; });
  });

  const body = document.createElement('div');
  body.className = 'task-body';
  dom.append(box, body);

  const inBox = (target: EventTarget | Node | null) => target instanceof Node && box.contains(target);

  const nodeView: NodeView = {
    dom,
    contentDOM: body,
    update(next) {
      if (next.type !== node.type || next.attrs.checked === null) return false;
      node = next;
      box.checked = node.attrs.checked === true;
      box.setAttribute('aria-label', nameOf(node));
      return true;
    },
    stopEvent: (event) => inBox(event.target),
    ignoreMutation: (mutation: ViewMutationRecord) => inBox(mutation.target),
  };
  return nodeView;
};
