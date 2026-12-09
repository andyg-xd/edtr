// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { EditorState, type StateCommand } from '@codemirror/state';
import { indentService } from '@codemirror/language';
import { EditorView, keymap } from '@codemirror/view';
import { defaultKeymap } from '@codemirror/commands';
import { buildCodeViewExtensions } from './codeViewExtensions';
import { newlineAndCappedIndent, blankLineAndCappedIndent } from './cappedIndent';
import type { EditorFormat } from '../files/fileTypes';

// `busy` makes the clock jump on every reading while the editor is created,
// as on a loaded machine, so CodeMirror's first parse stops partway.
function pressKey(key: string, format: EditorFormat, doc: string, pos: number, busy = false): string {
  let t = Date.now();
  const clock = busy ? vi.spyOn(Date, 'now').mockImplementation(() => (t += 0.5)) : null;
  const view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor: pos }, extensions: buildCodeViewExtensions(format) }),
  });
  clock?.mockRestore();
  const enter = view.state.facet(keymap).flat().find((b) => b.key === key)!;
  enter.run!(view);
  const out = view.state.doc.toString();
  view.destroy();
  return out;
}

const pressEnter = (format: EditorFormat, doc: string, pos: number, busy = false) => pressKey('Enter', format, doc, pos, busy);
const pressModEnter = (format: EditorFormat, doc: string, pos: number, busy = false) => pressKey('Mod-Enter', format, doc, pos, busy);

const rules = Array.from({ length: 400 }, (_, i) => `.r${i}{color:red}`).join('');
const minified = `<style>\n${rules}</style>`;
const mid = minified.indexOf('.r300{');

/**
 * A line break at `at`, indented by at most two units (4 columns here, where
 * the line's own indent is 0), and nothing else changed. Not an exact string:
 * what CSS proposes inside minified rules depends on how far CodeMirror has
 * parsed (measured 2026-12-09: one level when the parse is complete, thousands
 * of columns when it stops just short of `</style>`, smaller numbers in
 * between), so an exact expectation passed or failed with machine load. The
 * cap's exact arithmetic is pinned by `the indent cap boundary` below.
 */
function expectCappedBreak(out: string, doc: string, at: number) {
  const tail = doc.length - at;
  expect(out.slice(0, at)).toBe(doc.slice(0, at));
  expect(out.slice(out.length - tail)).toBe(doc.slice(at));
  expect(out.slice(at, out.length - tail)).toMatch(/^\n {0,4}$/);
}

describe('Return in Code view (capped smart indent)', () => {
  for (const busy of [false, true]) {
    it(`does not insert thousands of spaces inside minified CSS${busy ? ', on a busy machine' : ''}`, () => {
      expectCappedBreak(pressEnter('html', minified, mid, busy), minified, mid);
    });
  }

  it('keeps the computed one-level indent in tidy HTML', () => {
    const doc = '  <div></div>';
    const pos = '  <div>'.length;
    const out = pressEnter('html', doc, pos);
    expect(out).toBe('  <div>\n    \n  </div>');
  });

  it('changes nothing besides the inserted line break (plaintext keeps leading whitespace)', () => {
    const doc = '  abc\nxyz';
    expect(pressEnter('plaintext', doc, 5)).toBe('  abc\n  \nxyz');
  });

  it('opens a bracket pair onto its own line', () => {
    expect(pressEnter('html', '<style>.a{}</style>', '<style>.a{'.length)).toBe('<style>.a{\n  \n}</style>');
  });

  it('is the Enter binding, ahead of the default keymap', () => {
    const bindings = EditorState.create({ extensions: buildCodeViewExtensions('markdown') })
      .facet(keymap).flat().filter((b) => b.key === 'Enter');
    expect(bindings[0].run).toBe(newlineAndCappedIndent);
    expect(defaultKeymap.some((b) => b.key === 'Enter')).toBe(true);
  });

  it('opens a blank line below with the computed indent on a tidy line (Mod-Enter)', () => {
    expect(pressModEnter('html', '<div>', 2)).toBe('<div>\n  ');
  });

  for (const busy of [false, true]) {
    it(`does not insert thousands of spaces inside minified CSS (Mod-Enter)${busy ? ', on a busy machine' : ''}`, () => {
      const doc = `<style>\n${rules}\n</style>`;
      const lineEnd = doc.indexOf('\n', 8);
      expectCappedBreak(pressModEnter('html', doc, 8 + 300, busy), doc, lineEnd);
    });
  }

  it('is the Mod-Enter binding, ahead of the default keymap', () => {
    const bindings = EditorState.create({ extensions: buildCodeViewExtensions('markdown') })
      .facet(keymap).flat().filter((b) => b.key === 'Mod-Enter');
    expect(bindings[0].run).toBe(blankLineAndCappedIndent);
  });
});

describe('the indent cap boundary', () => {
  function withComputed(computed: number, command: StateCommand, doc = '  abc'): string {
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [indentService.of(() => computed)],
    });
    let out = doc;
    command({ state, dispatch: (tr) => { out = tr.state.doc.toString(); } });
    return out;
  }

  for (const [name, command] of [['Enter', newlineAndCappedIndent], ['Mod-Enter', blankLineAndCappedIndent]] as const) {
    it(`${name}: keeps a computed indent exactly two units past the line's own`, () => {
      expect(withComputed(6, command)).toBe('  abc\n      ');
    });

    it(`${name}: falls back to the line's own whitespace one column past the cap`, () => {
      expect(withComputed(7, command)).toBe('  abc\n  ');
    });

    it(`${name}: keeps a dedent`, () => {
      expect(withComputed(0, command)).toBe('  abc\n');
    });

    it(`${name}: copies a tab-indented line's tab when falling back`, () => {
      expect(withComputed(3000, command, '\tabc')).toBe('\tabc\n\t');
    });
  }
});
