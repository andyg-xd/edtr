// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act, createRef } from 'react';
import { EditorView as CMEditorView } from '@codemirror/view';
import type { EditorView as PMView } from 'prosemirror-view';
import { TextSelection, NodeSelection } from 'prosemirror-state';
import { deleteSelection } from 'prosemirror-commands';
import { closeHistory } from 'prosemirror-history';
import { isolateHistory } from '@codemirror/commands';
import type { Node as PMNode } from 'prosemirror-model';
import { DocumentView, type DocumentViewHandle } from './DocumentView';
import { DocumentSession } from '../files/documentSession';
import { formatForPath } from '../files/fileTypes';
import type { OpenDoc, ViewMode } from '../files/openDocuments';
import { MODES_OFF } from '../settings/writingModes';

// Same jsdom accommodations as DocumentView.find.test.tsx, for the same reasons:
// no Tauri webview, no Range.getClientRects, and no document.execCommand for
// ProseMirror's Safari shadow-DOM path (jsdom claims to be Apple).
// The Live editor is captured so a test can edit it directly.
const spy = vi.hoisted(() => ({ pm: null as unknown }));
vi.mock('../find/pmSurface', async (orig) => {
  const actual = await orig<typeof import('../find/pmSurface')>();
  return { ...actual, pmSurface: (view: PMView) => { spy.pm = view; return actual.pmSurface(view); } };
});
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => new Promise<() => void>(() => {}) }),
}));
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
});

// Bytes no editor would reproduce on its own: CRLF, trailing spaces, a
// hand-aligned table and doubled blank lines. Restoring them exactly is the
// whole point of storing text rather than re-deriving it.
const MD = '# Title\r\n\r\nalpha   with  odd   spacing  \r\n\r\n\r\n| a   | bb |\r\n|-----|----|\r\n| ccc | d  |\r\n';
const HTML = '<!doctype html>\n<html>\n  <head><style>  p { color: red }  </style></head>\n  <body>\n    <p>alpha   text</p>\n\n\n    <p>second</p>\n  </body>\n</html>\n';

interface Mounted {
  ref: React.RefObject<DocumentViewHandle | null>;
  onInfo: ReturnType<typeof vi.fn>;
  show: (doc: OpenDoc, key?: string, theme?: 'light' | 'dark') => Promise<void>;
  /** The unsaved state the window was last told about. */
  dirty: () => boolean;
}

function makeDoc(id: string, path: string, text: string, viewMode: ViewMode): OpenDoc {
  const session = new DocumentSession({ path, format: formatForPath(path), meta: { eol: 'lf', hadBom: false }, text });
  return { id, session, viewMode };
}

/** Render `doc` with DocumentView keyed the way EditorWindow keys it: the same
 * key for a Code<->Live toggle, a different one per document or reload. */
async function setup(): Promise<Mounted> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const ref = createRef<DocumentViewHandle>();
  const onInfo = vi.fn();
  let dirty = false;
  const show = async (doc: OpenDoc, key = doc.id, theme: 'light' | 'dark' = 'light') => {
    await act(async () => root!.render(
      <DocumentView
        key={key} ref={ref} doc={doc} effectiveTheme={theme} modes={MODES_OFF}
        onSetWritingMode={() => {}} onExport={() => {}}
        onDirtyChange={(d) => { dirty = d; }} onLiveAvailableChange={() => {}} onError={() => {}} onInfo={onInfo}
      />,
    ));
  };
  return { ref, onInfo, show, dirty: () => dirty };
}

/** A Code<->Live toggle, as EditorWindow does it: flush Live first, then flip
 * the mode on the same document. */
async function toggle(m: Mounted, doc: OpenDoc, to: ViewMode): Promise<OpenDoc> {
  if (doc.viewMode === 'live') expect(m.ref.current!.flushToSource()).toBe(true);
  const next = { ...doc, viewMode: to };
  await m.show(next);
  return next;
}

function pmDom(): HTMLElement {
  const shadow = container!.querySelector('.html-live-view')?.shadowRoot;
  return (shadow ?? container!).querySelector<HTMLElement>('.ProseMirror')!;
}
const cm = () => CMEditorView.findFromDOM(container!.querySelector('.cm-editor') as HTMLElement)!;

/** The Edit menu's Undo / Redo, as WebKit delivers it. */
async function menu(target: HTMLElement, inputType: 'historyUndo' | 'historyRedo') {
  await act(async () => {
    target.dispatchEvent(new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }));
  });
}
const undoIn = (view: ViewMode) => menu(view === 'code' ? cm().contentDOM : pmDom(), 'historyUndo');
const redoIn = (view: ViewMode) => menu(view === 'code' ? cm().contentDOM : pmDom(), 'historyRedo');

async function typeInCode(text: string) {
  await act(async () => {
    const v = cm();
    v.dispatch({ changes: { from: v.state.doc.length, insert: text }, userEvent: 'input.type' });
  });
}

/** A real Live edit: Replace All through the find bar, the same path a person
 * uses, so it lands as a ProseMirror transaction that marks a block dirty. */
async function replaceAllInLive(m: Mounted, find: string, replace: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  const set = async (sel: string, value: string) => act(async () => {
    const el = container!.querySelector<HTMLInputElement>(sel)!;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { m.ref.current!.openReplace(); });
  await set('.find-input', find);
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
  await set('.find-replace-input', replace);
  await act(async () => { container!.querySelector<HTMLButtonElement>('.find-replace-all')!.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
}

describe('DocumentView — undo across the Code ↔ Live switch', () => {
  it('Code → Live → Undo restores the exact bytes from before the Code edits, and Redo brings them back', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/u.md', MD, 'code');
    await m.show(doc);
    await typeInCode('more text\n');
    const edited = doc.session.text;
    expect(edited).not.toBe(MD);

    doc = await toggle(m, doc, 'live');
    await undoIn('live');
    expect(doc.session.text).toBe(MD);
    expect(m.onInfo).toHaveBeenLastCalledWith('Undid everything you changed the last time you were in Code view.');

    await redoIn('live');
    expect(doc.session.text).toBe(edited);
    expect(m.onInfo).toHaveBeenLastCalledWith('Redid your changes from the last time you were in Code view.');
  });

  it.each([
    { label: 'Markdown', path: '/tmp/u.md', text: MD },
    { label: 'HTML', path: '/tmp/u.html', text: HTML },
  ])('$label Live → Code → Undo restores the exact bytes from before the Live edits', async ({ path, text }) => {
    const m = await setup();
    let doc = makeDoc('d', path, text, 'live');
    await m.show(doc);
    await replaceAllInLive(m, 'alpha', 'omega');
    doc = await toggle(m, doc, 'code');
    expect(doc.session.text).toContain('omega');

    await undoIn('code');
    expect(doc.session.text).toBe(text);
    expect(m.onInfo).toHaveBeenLastCalledWith('Undid everything you changed the last time you were in Live view.');
  });

  it("uses the editor's own steps before stepping back across the switch", async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/u.md', MD, 'live');
    await m.show(doc);
    await replaceAllInLive(m, 'alpha', 'omega');
    doc = await toggle(m, doc, 'code');
    const afterLive = doc.session.text;
    await typeInCode('typed in code\n');

    await undoIn('code');
    expect(doc.session.text).toBe(afterLive);
    // Replace All reports its own count through the same notice, so look only
    // for an undo notice.
    expect(m.onInfo.mock.calls.flat().some((msg) => String(msg).startsWith('Undid'))).toBe(false);

    await undoIn('code');
    expect(doc.session.text).toBe(MD);
  });

  it('a new edit after an undo clears redo', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/u.md', MD, 'code');
    await m.show(doc);
    await typeInCode('first\n');
    doc = await toggle(m, doc, 'live');
    doc = await toggle(m, doc, 'code');
    await undoIn('code');
    expect(doc.session.text).toBe(MD);

    await typeInCode('different\n');
    const typed = doc.session.text;
    await undoIn('code'); // the editor's own step: the typing
    await redoIn('code'); // the editor's own redo: the typing back
    await redoIn('code'); // nothing left — the old redo must not replace the typing
    expect(doc.session.text).toBe(typed);
  });

  it('survives switching to another document and back', async () => {
    const m = await setup();
    let a = makeDoc('a', '/tmp/a.md', MD, 'code');
    const b = makeDoc('b', '/tmp/b.md', 'other\n', 'code');
    await m.show(a);
    await typeInCode('edit in a\n');
    a = await toggle(m, a, 'live');
    await m.show(b);
    await m.show(a);

    await undoIn('live');
    expect(a.session.text).toBe(MD);
  });

  it('is cleared by a reload from disk', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/u.md', MD, 'code');
    await m.show(doc);
    await typeInCode('edit\n');
    doc = await toggle(m, doc, 'live');

    doc.session.reload({ path: '/tmp/u.md', format: 'markdown', meta: { eol: 'lf', hadBom: false }, text: 'from disk\n' });
    await m.show(doc, 'd:reloaded'); // EditorWindow remounts on reload
    await undoIn('live');
    expect(doc.session.text).toBe('from disk\n');
    expect(m.onInfo).not.toHaveBeenCalled();
  });

  it('a switch with no changes records nothing', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/u.md', MD, 'code');
    await m.show(doc);
    doc = await toggle(m, doc, 'live');
    doc = await toggle(m, doc, 'code');
    await undoIn('code');
    expect(doc.session.text).toBe(MD);
    expect(m.onInfo).not.toHaveBeenCalled();
  });

  it('a Replace All in Live, hand-aligned table included, is undone by one ⌘Z to the exact bytes', async () => {
    // Backs the Replace All dialog's "You can undo this with ⌘Z." Undo has to
    // un-mark the blocks too, or saving would re-space the table anyway.
    const text = 'alpha  one\r\n\r\n| alpha | b |\r\n|-------|---|\r\n| c     | alpha |\r\n';
    const m = await setup();
    const doc = makeDoc('d', '/tmp/u.md', text, 'live');
    await m.show(doc);
    await replaceAllInLive(m, 'alpha', 'z');
    await undoIn('live');
    expect(m.ref.current!.flushToSource()).toBe(true);
    expect(doc.session.text).toBe(text);
  });

  describe('keyboard focus after the editor is rebuilt', () => {
    // A rebuilt editor that leaves focus on the page sends the next ⌘Z to the
    // menu, where it does nothing (owner's C4 check, confirmed by trace).
    const editorHasFocus = () => {
      const a = document.activeElement;
      return !!a && (!!a.closest('.cm-editor') || !!a.closest('.ProseMirror') || !!a.closest('.html-live-view'));
    };

    it('goes to the rebuilt editor after a whole-view step', async () => {
      const m = await setup();
      let doc = makeDoc('d', '/tmp/u.md', MD, 'live');
      await m.show(doc);
      await replaceAllInLive(m, 'alpha', 'omega');
      doc = await toggle(m, doc, 'code');
      await act(async () => { cm().focus(); });
      await undoIn('code');
      expect(doc.session.text).toBe(MD);
      expect(editorHasFocus()).toBe(true);
    });

    it('goes to the new editor after a switch, when nothing else has it', async () => {
      const m = await setup();
      let doc = makeDoc('d', '/tmp/u.md', MD, 'code');
      await m.show(doc);
      await act(async () => { cm().focus(); });
      doc = await toggle(m, doc, 'live');
      expect(editorHasFocus()).toBe(true);
      doc = await toggle(m, doc, 'code');
      expect(editorHasFocus()).toBe(true);
    });

    it('is not taken from the find field', async () => {
      const m = await setup();
      let doc = makeDoc('d', '/tmp/u.md', MD, 'code');
      await m.show(doc);
      await act(async () => { m.ref.current!.openFind(); });
      const field = container!.querySelector<HTMLInputElement>('.find-input')!;
      await act(async () => { field.focus(); });
      doc = await toggle(m, doc, 'live');
      expect(document.activeElement).toBe(container!.querySelector('.find-input'));
    });
  });

  describe('historyStep — the Edit menu, from wherever focus is', () => {
    const blur = () => act(async () => { (document.activeElement as HTMLElement | null)?.blur(); });

    it("takes the editor's own steps first, then the whole-view step", async () => {
      const m = await setup();
      let doc = makeDoc('d', '/tmp/u.md', MD, 'live');
      await m.show(doc);
      await replaceAllInLive(m, 'alpha', 'omega');
      doc = await toggle(m, doc, 'code');
      const afterLive = doc.session.text;
      await typeInCode('typed\n');
      await blur();

      await act(async () => { m.ref.current!.historyStep('undo'); });
      expect(doc.session.text).toBe(afterLive);
      await act(async () => { m.ref.current!.historyStep('undo'); });
      expect(doc.session.text).toBe(MD);
      await act(async () => { m.ref.current!.historyStep('redo'); });
      expect(doc.session.text).toBe(afterLive);
    });

    it('undoes a whole Replace All in one step with focus left on the find bar', async () => {
      const m = await setup();
      const doc = makeDoc('d', '/tmp/u.md', MD, 'live');
      await m.show(doc);
      await replaceAllInLive(m, 'alpha', 'omega');
      await blur();
      await act(async () => { m.ref.current!.historyStep('undo'); });
      expect(m.ref.current!.flushToSource()).toBe(true);
      expect(doc.session.text).toBe(MD);
    });

    it('puts focus back in the editor', async () => {
      const m = await setup();
      const doc = makeDoc('d', '/tmp/u.md', MD, 'code');
      await m.show(doc);
      await typeInCode('x');
      await blur();
      await act(async () => { m.ref.current!.historyStep('undo'); });
      expect(document.activeElement?.closest('.cm-editor')).not.toBeNull();
    });
  });
});

const boxes = () => Array.from(container!.querySelectorAll<HTMLInputElement>('input.task-checkbox'));
const clickBox = (i: number) => act(async () => { boxes()[i].click(); });
/** ⌘Z through the Live editor's keymap (jsdom is not a Mac, so Mod is Ctrl). */
const keyUndo = () => act(async () => {
  pmDom().dispatchEvent(new KeyboardEvent('keydown', { key: 'z', keyCode: 90, ctrlKey: true, bubbles: true, cancelable: true }));
});
/** ⌘S as EditorWindow does it: flush Live into the session, then mark it saved. */
async function save(m: Mounted, doc: OpenDoc) {
  expect(m.ref.current!.flushToSource()).toBe(true);
  doc.session.markSaved();
  await m.show(doc); // the window re-renders on save; the unsaved state is recomputed
}

describe('DocumentView — a checkbox tick across the Code ↔ Live switch', () => {
  it('tick in Live, switch to Code, ⌘Z restores the bytes from before the tick', async () => {
    const text = '- [ ] a\r\n- [X] b  \r\n';
    const m = await setup();
    let doc = makeDoc('d', '/tmp/t.md', text, 'live');
    await m.show(doc);
    await clickBox(0);
    doc = await toggle(m, doc, 'code');
    expect(cm().state.doc.toString()).toBe('- [x] a\r\n- [X] b  \r\n');

    await act(async () => {
      cm().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', keyCode: 90, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(doc.session.text).toBe(text);
    expect(m.onInfo).toHaveBeenLastCalledWith('Undid everything you changed the last time you were in Live view.');
  });
});

describe('DocumentView — saving after Live returns to where the editor started', () => {
  // The editor's dirty marks compare against the document as it was when the
  // editor was built, not as it was last saved. Once a save has moved the file
  // on, getting back to the starting point marks nothing, yet the file and the
  // screen now disagree.
  const TASKS = '* [ ] a\n* [X] b\n';

  it('tick, save, untick, save leaves the original bytes, and the window is unsaved in between', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/t.md', TASKS, 'live');
    await m.show(doc);
    await clickBox(0);
    await save(m, doc);
    expect(doc.session.text).toBe('* [x] a\n* [X] b\n');
    expect(m.dirty(), 'just saved').toBe(false);

    await clickBox(0);
    expect(boxes()[0].checked).toBe(false);
    expect(m.dirty(), 'the box no longer matches the file').toBe(true);
    await save(m, doc);
    expect(doc.session.text).toBe(TASKS);
  });

  it('tick, save, ⌘Z, save leaves the original bytes, and the window is unsaved in between', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/t.md', TASKS, 'live');
    await m.show(doc);
    await clickBox(0);
    await save(m, doc);
    expect(m.dirty(), 'just saved').toBe(false);

    await keyUndo();
    expect(boxes()[0].checked).toBe(false);
    expect(m.dirty(), 'the undo no longer matches the file').toBe(true);
    await save(m, doc);
    expect(doc.session.text).toBe(TASKS);
  });

  it('HTML Live: an edit saved and then changed back saves the original bytes', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/t.html', HTML, 'live');
    await m.show(doc);
    await replaceAllInLive(m, 'alpha', 'omega');
    await save(m, doc);
    expect(doc.session.text).toContain('omega');
    expect(m.dirty(), 'just saved').toBe(false);

    await replaceAllInLive(m, 'omega', 'alpha');
    expect(m.dirty(), 'the text no longer matches the file').toBe(true);
    await save(m, doc);
    expect(doc.session.text).toBe(HTML);
  });

  it('a flush while Code view is showing leaves the Code edits alone', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/t.md', TASKS, 'live');
    await m.show(doc);
    await clickBox(0);
    doc = await toggle(m, doc, 'code');
    await typeInCode('typed in code\n');
    const typed = doc.session.text;
    expect(m.ref.current!.flushToSource()).toBe(true);
    expect(doc.session.text).toBe(typed);
  });

  it('saving twice in a row keeps the edit', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/t.md', TASKS, 'live');
    await m.show(doc);
    await clickBox(0);
    await save(m, doc);
    await save(m, doc);
    expect(doc.session.text).toBe('* [x] a\n* [X] b\n');
    expect(m.dirty()).toBe(false);
  });
});

/** Deletes one whole top-level block, the way selecting a rule and pressing
 * Delete does: nothing left on screen is changed, so nothing is marked. */
async function deleteBlock(pick: (n: PMNode) => boolean) {
  await act(async () => {
    const v = spy.pm as PMView;
    let from = -1;
    let size = 0;
    v.state.doc.forEach((n, offset) => { if (from < 0 && pick(n)) { from = offset; size = n.nodeSize; } });
    expect(from, 'the block to delete').toBeGreaterThanOrEqual(0);
    v.dispatch(v.state.tr.delete(from, from + size));
  });
}
const isRule = (n: PMNode) => n.isLeaf;

describe('DocumentView — a whole block deleted on its own reaches the file', () => {
  const RULED = '* [ ] a\n\n---\n\nend\n';

  it('Markdown: deleting a rule and saving drops it from the file', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/r.md', RULED, 'live');
    await m.show(doc);
    await deleteBlock(isRule);
    await save(m, doc);
    expect(doc.session.text).not.toContain('---');
    expect(doc.session.text).toMatch(/^\* \[ \] a\n/);
    expect(doc.session.text).toMatch(/end\n$/);
  });

  it('HTML: deleting a paragraph and saving drops it from the file', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/r.html', HTML, 'live');
    await m.show(doc);
    await deleteBlock((n) => n.textContent === 'second');
    expect(m.dirty(), 'deleted, not saved').toBe(true);
    await save(m, doc);
    expect(doc.session.text).not.toContain('second');
    expect(doc.session.text).toContain('<p>alpha   text</p>');
    expect(doc.session.text).toContain('<style>  p { color: red }  </style>');
  });

  it('the window shows unsaved after the deletion, until it is saved or undone', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/r.md', RULED, 'live');
    await m.show(doc);
    await deleteBlock(isRule);
    expect(m.dirty(), 'deleted, not saved').toBe(true);
    await keyUndo();
    expect(m.dirty(), 'the deletion undone').toBe(false);

    await deleteBlock(isRule);
    await save(m, doc);
    expect(m.dirty(), 'saved').toBe(false);
  });

  it.each([
    { label: 'a deletion', edit: () => deleteBlock((n) => n.textContent === 'second') },
    { label: 'a text edit', edit: (m: Mounted) => replaceAllInLive(m, 'alpha', 'omega') },
  ])('HTML: after saving $label, moving the caret leaves the window saved', async ({ edit }) => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/r.html', HTML, 'live');
    await m.show(doc);
    await edit(m);
    await save(m, doc);
    expect(m.dirty(), 'saved').toBe(false);
    await act(async () => {
      const v = spy.pm as PMView;
      v.dispatch(v.state.tr.setSelection(TextSelection.atStart(v.state.doc)));
    });
    expect(m.dirty(), 'only the caret moved').toBe(false);
  });

  it('a rule selected whole and deleted (Delete key) reaches the file, and is undone by ⌘Z', async () => {
    const RULES = '# Rule test\n\nA paragraph above the rule.\n\n---\n\nA paragraph below the rule.\n\n---\n\nA second rule above.\n';
    const m = await setup();
    const doc = makeDoc('d', '/tmp/rules.md', RULES, 'live');
    await m.show(doc);
    await act(async () => {
      const v = spy.pm as PMView;
      let at = -1;
      v.state.doc.forEach((n, offset) => { if (at < 0 && isRule(n)) at = offset; });
      v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, at)));
      deleteSelection(v.state, v.dispatch);
    });
    expect(m.dirty(), 'deleted, not saved').toBe(true);
    expect(m.ref.current!.flushToSource()).toBe(true);
    expect(doc.session.text).toBe('# Rule test\n\nA paragraph above the rule.\n\nA paragraph below the rule.\n\n---\n\nA second rule above.\n');

    await keyUndo();
    expect(m.ref.current!.flushToSource()).toBe(true);
    expect(doc.session.text).toBe(RULES);
  });

  it('delete a rule and tick, save, untick, save: the rule stays deleted', async () => {
    const m = await setup();
    const doc = makeDoc('d', '/tmp/r.md', RULED, 'live');
    await m.show(doc);
    await deleteBlock(isRule);
    await clickBox(0);
    await save(m, doc);
    expect(doc.session.text).not.toContain('---');

    await clickBox(0);
    await save(m, doc);
    expect(doc.session.text).not.toContain('---');
    expect(doc.session.text).toMatch(/^\* \[ \] a\n/);
  });
});

const pm = () => spy.pm as PMView;
/** One Live edit, closed off as its own undo step: `text` typed at the start
 * of the first paragraph-like block. */
async function editLive(text: string) {
  await act(async () => {
    const v = pm();
    let at = -1;
    v.state.doc.descendants((n, pos) => { if (at < 0 && n.isTextblock) at = pos + 1; return at < 0; });
    v.dispatch(closeHistory(v.state.tr.insertText(text, at)));
  });
}
/** One Code edit at the end, its own undo step. */
async function editCode(text: string) {
  await act(async () => {
    const v = cm();
    v.dispatch({ changes: { from: v.state.doc.length, insert: text }, userEvent: 'input.type', annotations: isolateHistory.of('full') });
  });
}
const undoNotices = (m: Mounted) => m.onInfo.mock.calls.flat().filter((msg) => /^(Undid|Redid)/.test(String(msg)));

describe.each([
  { label: 'Markdown', path: '/tmp/r.md', text: MD },
  { label: 'HTML', path: '/tmp/r.html', text: HTML },
])('DocumentView — $label: a round trip that changed nothing keeps the editor and its undo steps', ({ path, text }) => {
  it('Live → Code → Live, then undo steps back one edit, not the whole session', async () => {
    const m = await setup();
    let doc = makeDoc('d', path, text, 'live');
    await m.show(doc);
    await editLive('ONE');
    await editLive('TWO');
    doc = await toggle(m, doc, 'code');
    doc = await toggle(m, doc, 'live');

    await undoIn('live');
    expect(pm().state.doc.textContent).toContain('ONE');
    expect(pm().state.doc.textContent).not.toContain('TWO');
    expect(undoNotices(m)).toEqual([]);
  });

  it('saved before the round trip: still saved after it, and undo still steps back one edit', async () => {
    const m = await setup();
    let doc = makeDoc('d', path, text, 'live');
    await m.show(doc);
    await editLive('ONE');
    await save(m, doc);
    doc = await toggle(m, doc, 'code');
    doc = await toggle(m, doc, 'live');
    expect(m.dirty(), 'saved, then only switched views').toBe(false);

    await undoIn('live');
    expect(pm().state.doc.textContent).not.toContain('ONE');
    expect(undoNotices(m)).toEqual([]);
  });

  it('saving after the round trip writes the same bytes as never leaving', async () => {
    const m1 = await setup();
    let a = makeDoc('a', path, text, 'live');
    await m1.show(a);
    await editLive('ONE');
    await editLive('TWO');
    a = await toggle(m1, a, 'code');
    a = await toggle(m1, a, 'live');
    await editLive('THREE');
    expect(m1.ref.current!.flushToSource()).toBe(true);
    const roundTrip = a.session.text;
    await act(async () => root!.unmount()); root = null; container!.remove();

    const m2 = await setup();
    const b = makeDoc('b', path, text, 'live');
    await m2.show(b);
    await editLive('ONE');
    await editLive('TWO');
    await editLive('THREE');
    expect(m2.ref.current!.flushToSource()).toBe(true);
    expect(roundTrip).toBe(b.session.text);
  });
});

describe('DocumentView — find closed in the other view leaves nothing highlighted on return', () => {
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 250)); });
  async function search(m: Mounted, term: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => { m.ref.current!.openFind(); });
    await act(async () => {
      const el = container!.querySelector<HTMLInputElement>('.find-input')!;
      setter.call(el, term);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
  }
  const closeFind = () => act(async () => { container!.querySelector<HTMLButtonElement>('.find-close')!.click(); });
  const liveMarks = () => pmDom().querySelectorAll('edtr-mark').length;
  const codeMarks = () => container!.querySelectorAll('.cm-editor .cm-edtr-find, .cm-editor .cm-edtr-find-current').length;

  it('Live: search, switch to Code, close find, switch back with no change', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/f.md', MD, 'live');
    await m.show(doc);
    await search(m, 'alpha');
    expect(liveMarks(), 'highlighted before leaving').toBeGreaterThan(0);
    doc = await toggle(m, doc, 'code');
    await settle();
    await closeFind();
    doc = await toggle(m, doc, 'live');
    await settle();
    expect(liveMarks()).toBe(0);
  });

  it('Code: search, switch to Live, close find, switch back with no change', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/f.md', MD, 'code');
    await m.show(doc);
    await search(m, 'alpha');
    expect(codeMarks(), 'highlighted before leaving').toBeGreaterThan(0);
    doc = await toggle(m, doc, 'live');
    await settle();
    await closeFind();
    doc = await toggle(m, doc, 'code');
    await settle();
    expect(codeMarks()).toBe(0);
  });
});

describe('DocumentView — when a round trip must start the editor afresh', () => {
  it('Code → Live → Code with no change keeps Code view\'s own undo steps', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/r.md', MD, 'code');
    await m.show(doc);
    await editCode('one\n');
    await editCode('two\n');
    doc = await toggle(m, doc, 'live');
    doc = await toggle(m, doc, 'code');

    await undoIn('code');
    expect(cm().state.doc.toString()).toBe(MD + 'one\n');
    expect(undoNotices(m)).toEqual([]);
  });

  it('a change in the other view: rebuilt, so undo steps back across the switch', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/r.md', MD, 'live');
    await m.show(doc);
    await editLive('ONE');
    doc = await toggle(m, doc, 'code');
    await editCode('x');
    doc = await toggle(m, doc, 'live');

    await undoIn('live');
    expect(m.onInfo).toHaveBeenLastCalledWith('Undid everything you changed the last time you were in Code view.');
  });

  it('a whole-view undo and redo while away: rebuilt, even though the text came back the same', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/r.md', MD, 'live');
    await m.show(doc);
    await editLive('ONE');
    await editLive('TWO');
    doc = await toggle(m, doc, 'code');
    await undoIn('code');
    await redoIn('code');
    const back = doc.session.text;
    doc = await toggle(m, doc, 'live');
    m.onInfo.mockClear();

    await undoIn('live');
    expect(doc.session.text).toBe(MD);
    expect(m.onInfo).toHaveBeenLastCalledWith('Undid everything you changed the last time you were in Live view.');
    expect(back).toContain('TWO');
  });

  it('a reload while away (same window): never carries on from before the reload', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/r.md', MD, 'live');
    await m.show(doc);
    await editLive('ONE');
    doc = await toggle(m, doc, 'code');
    doc.session.reload({ path: '/tmp/r.md', format: 'markdown', meta: { eol: 'lf', hadBom: false }, text: doc.session.text });
    doc = await toggle(m, doc, 'live');

    const before = pm().state.doc.textContent;
    await undoIn('live');
    expect(pm().state.doc.textContent).toBe(before);
  });

  it('a resumed Code view shows the theme chosen while it was away', async () => {
    const m = await setup();
    let doc = makeDoc('d', '/tmp/r.md', MD, 'code');
    await m.show(doc);
    await editCode('one\n');
    doc = { ...doc, viewMode: 'live' };
    await m.show(doc);
    expect(m.ref.current!.flushToSource()).toBe(true);
    await m.show(doc, doc.id, 'dark');
    doc = { ...doc, viewMode: 'code' };
    await m.show(doc, doc.id, 'dark');

    expect(cm().state.facet(CMEditorView.darkTheme)).toBe(true);
    await undoIn('code');
    expect(cm().state.doc.toString()).toBe(MD);
    expect(undoNotices(m)).toEqual([]);
  });
});
