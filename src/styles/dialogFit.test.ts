// Whole-window zoom at 300% leaves an 800-point window about 267 CSS pixels
// wide and a few hundred tall. A safety dialog that clips there hides a button
// that decides whether work is kept (zoom spec: dialogs must stay usable).
// jsdom has no layout, so this pins the rules that make a dialog fit.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, 'banners.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel: string) => new RegExp(`(^|\\n)\\s*${sel.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe('dialogs fit a small, heavily zoomed window', () => {
  it('a dialog is never wider than the window, even at its minimum width', () => {
    const modal = rule('.modal');
    expect(modal).toMatch(/min-width:\s*min\(\s*320px,\s*calc\(100vw - [^;]+\)\)/);
    expect(modal).not.toMatch(/min-width:\s*320px\s*;/);
  });

  it('a dialog taller than the window scrolls instead of running off it', () => {
    const modal = rule('.modal');
    expect(modal).toMatch(/max-height:\s*calc\(100vh - [^;]+\)/);
    expect(modal).toMatch(/overflow:\s*auto/);
  });

  it("a dialog's buttons wrap onto another line rather than being cut off", () => {
    expect(rule('.modal-actions')).toMatch(/flex-wrap:\s*wrap/);
  });

  it("the outside-change banner's message and buttons wrap too", () => {
    expect(rule('.reload-banner')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.reload-banner__actions')).toMatch(/flex-wrap:\s*wrap/);
  });
});
