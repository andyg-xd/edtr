import { EditorState, Compartment, type Extension } from '@codemirror/state';
import {
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  keymap,
  EditorView,
} from '@codemirror/view';
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands';
import { bracketMatching, syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { highlightSelectionMatches, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import type { EditorFormat } from '../files/fileTypes';
import { darkEditorTheme, darkHighlightStyle } from './codeTheme';
import type { EffectiveTheme } from '../settings/theme';
import { findHighlightField } from '../find/codeSurface';
import { newlineAndCappedIndent, blankLineAndCappedIndent } from './cappedIndent';
import { focusDimExtension } from '../writingmodes/codeFocus';

function languageExtension(format: EditorFormat): Extension {
  // Disable the language packs' own format-on-type: markdown's addKeymap
  // (Enter→list/blockquote continuation, Backspace→delete-markup) and HTML's
  // autoCloseTags (auto-insert closing tag). No-beautify = the editor never
  // inserts bytes the user didn't type.
  if (format === 'markdown') return markdown({ addKeymap: false, completeHTMLTags: false });
  if (format === 'html') return html({ autoCloseTags: false });
  return [];
}

/**
 * The CodeMirror theme lives in a Compartment so CodeView can swap light/dark
 * in place (reconfigure) without recreating the EditorView — cursor, selection,
 * and undo history are preserved. Light keeps the default highlight style;
 * dark uses the hand-rolled theme (codeTheme.ts).
 */
export const themeCompartment = new Compartment();

export function themeExtensionFor(effective: EffectiveTheme): Extension {
  return effective === 'dark'
    ? [darkEditorTheme, syntaxHighlighting(darkHighlightStyle)]
    : [syntaxHighlighting(defaultHighlightStyle, { fallback: true })];
}

/**
 * Soft line wrapping lives in its own Compartment for the same reason as the
 * theme: reconfiguring in place keeps cursor, selection and undo history.
 * Wrapping is display-only — it never touches the document's bytes.
 */
export const wrapCompartment = new Compartment();

/**
 * Document-only zoom in Code view: the editor's font size relative to its
 * normal size, set as an attribute on the editor element. CodeMirror re-measures
 * on a font change, so clicks and the caret stay exact (measured in WebKit:
 * project-docs/experiments/zoom-spike). Its own Compartment so a zoom change
 * reconfigures in place.
 */
export const zoomCompartment = new Compartment();

export function zoomExtensionFor(zoom: number): Extension {
  return zoom === 1 ? [] : EditorView.editorAttributes.of({ style: `font-size: ${zoom}em` });
}

export function wrapExtensionFor(enabled: boolean): Extension {
  return enabled ? EditorView.lineWrapping : [];
}

/**
 * The Code view extension set. NO-BEAUTIFY: this deliberately omits
 * indentOnInput, closeBrackets, and autocompletion — nothing here inserts or
 * rewrites bytes the user didn't type. lineSeparator is pinned to '\n' so the
 * editor never reinterprets line endings (Rust owns EOL fidelity).
 *
 * Language packs are included for syntax highlighting only. Their built-in
 * format-on-type behaviours are explicitly disabled: markdown({ addKeymap:
 * false }) removes the Enter→markup-continuation and Backspace→delete-markup
 * bindings; html({ autoCloseTags: false }) removes the auto-closing-tag input
 * handler. The inert contract (§5.1) holds across all formats.
 *
 * CodeMirror's own search panel is never installed and never opened (search()
 * is absent, and nothing here calls openSearchPanel) — so its invisible close
 * button (6c-i-a's motivating defect) can never appear.
 */
export function buildCodeViewExtensions(
  format: EditorFormat,
  effective: EffectiveTheme = 'light',
  wrap = true,
  zoom = 1,
): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    drawSelection(),
    history(),
    bracketMatching(),
    highlightSelectionMatches(),
    themeCompartment.of(themeExtensionFor(effective)),
    wrapCompartment.of(wrapExtensionFor(wrap)),
    zoomCompartment.of(zoomExtensionFor(zoom)),
    EditorState.lineSeparator.of('\n'),
    languageExtension(format),
    // Find highlighting, installed at construction: a StateField cannot join a
    // running editor without appendConfig, and configuring an editor at runtime
    // is the kind of thing that works until it doesn't.
    findHighlightField,
    // Focus mode (6c-ii, Task 10): a ViewPlugin over view.visibleRanges, so
    // only the viewport gets decorated regardless of document length.
    focusDimExtension,
    // CodeMirror's searchKeymap is REPLACED by an explicit selection, not
    // dropped wholesale, so nothing disappears by accident (design §5.6).
    // Dropped: Mod-f (the native Edit menu owns it), Mod-g / Shift-Mod-g / F3
    // (they navigate CodeMirror's internal query, which our bar never sets),
    // Escape (our bar owns it), Mod-Alt-g (go to line is a non-goal, and its
    // dialog ships the same unstyled buttons this phase removes). Kept: Mod-d
    // and Mod-Shift-l, which work off the selection and are unrelated to the
    // panel — dropping them would silently remove shortcuts that work today.
    // These two flags mirror upstream searchKeymap EXACTLY, not just the key
    // and run: preventDefault only fires when the command returns false, and
    // selectSelectionMatches returns false on a bare caret (a common case) —
    // setting preventDefault on it would swallow a keypress that falls
    // through to the browser today. Copying upstream's flags verbatim is how
    // "keeps working exactly as it does today" is satisfied for both.
    // Enter is ours, ahead of defaultKeymap's insertNewlineAndIndent: the
    // language's smart indent, capped (cappedIndent.ts). Shift-Enter shares the
    // upstream command, so it shares ours. Mod-Enter likewise (insertBlankLine).
    // Mod-Alt-\ (indentSelection) is filtered out: recomputing indentation is
    // reformatting. Mod-] / Mod-[ stay.
    keymap.of([
      { key: 'Enter', run: newlineAndCappedIndent, shift: newlineAndCappedIndent },
      { key: 'Mod-Enter', run: blankLineAndCappedIndent },
      ...defaultKeymap.filter((b) => b.key !== 'Mod-Alt-\\'),
      ...historyKeymap,
      { key: 'Mod-d', run: selectNextOccurrence, preventDefault: true },
      { key: 'Mod-Shift-l', run: selectSelectionMatches },
    ]),
  ];
}
