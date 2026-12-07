import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const css = strip(readFileSync(resolve(__dirname, 'canvas.css'), 'utf8'));
const tokens = strip(readFileSync(resolve(__dirname, 'tokens.css'), 'utf8'));

/** Every declaration that applies to `selector`, across all rules, grouped
 * selectors included (the same helper as tableFocus.test.ts). */
function declarationsFor(selector: string): string | null {
  const out: string[] = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const list = selectors.split(',').map((x) => x.trim());
    if (list.includes(selector)) out.push(body);
  }
  return out.length ? out.join('\n') : null;
}

function themeBlock(name: 'light' | 'dark'): Record<string, string> {
  const d = tokens.indexOf("[data-theme='dark']");
  const m = tokens.indexOf('@media');
  const src = name === 'light' ? tokens.slice(0, d) : tokens.slice(d, m);
  const out: Record<string, string> = {};
  for (const mm of src.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[mm[1]] = mm[2].trim();
  return out;
}
const lum = (hex: string) => {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const BOX = '.live-view .task-item > .task-checkbox';

describe('task-list checkbox — position', () => {
  it('sits on the first line of text: the row aligns on the baseline, not the top', () => {
    const row = declarationsFor('.live-view .task-item');
    expect(row).toMatch(/align-items:\s*baseline/);
    expect(row).not.toMatch(/align-items:\s*flex-start/);
  });
});

describe('task-list checkbox — look', () => {
  it("drops the system checkbox for Edtr's own, sized to the text", () => {
    const box = declarationsFor(BOX)!;
    expect(box).toMatch(/(^|[^-])appearance:\s*none/);
    expect(box).toMatch(/-webkit-appearance:\s*none/);
    expect(box).toMatch(/border:[^;]*var\(--fg-muted\)/);
    expect(box).toMatch(/border-radius:\s*var\(--radius-sm\)/);
    expect(box).toMatch(/width:\s*[\d.]+em/);
    expect(box).toMatch(/height:\s*[\d.]+em/);
  });

  it("sizes against the text's font, not the control's own smaller default", () => {
    // Form controls do not inherit font-size in WebKit, so without this every
    // `em` above is the control's 11px, and the box stays the same size at
    // every text size (measured: 9.63px at 13, 16 and 20px text).
    expect(declarationsFor(BOX)).toMatch(/font-size:\s*inherit/);
  });

  it('ticked: filled with the accent and a check mark', () => {
    const checked = declarationsFor(`${BOX}:checked`)!;
    expect(checked).toMatch(/background-color:\s*var\(--accent\)/);
    expect(checked).toMatch(/border-color:\s*var\(--accent\)/);
    expect(checked).toMatch(/background-image:\s*var\(--check-mark\)/);
  });

  it('shows a focus ring for the keyboard', () => {
    expect(declarationsFor(`${BOX}:focus-visible`)).toMatch(/outline:[^;]*var\(--accent\)/);
  });
});

describe.each([
  { theme: 'light' as const, mark: '#ffffff' },
  { theme: 'dark' as const, mark: '#1a1008' },
])('task-list checkbox — $theme theme', ({ theme, mark }) => {
  const t = themeBlock(theme);

  it('draws the check mark in the colour that sits on the accent', () => {
    expect(t['--accent-fg']).toBe(mark);
    expect(t['--check-mark']).toBeDefined();
    expect(t['--check-mark']).toContain(`stroke='${mark.replace('#', '%23')}'`);
  });

  it('every part of the box can be seen (at least 3:1)', () => {
    expect(ratio(t['--fg-muted'], t['--bg'])).toBeGreaterThanOrEqual(3);
    expect(ratio(t['--accent'], t['--bg'])).toBeGreaterThanOrEqual(3);
    expect(ratio(t['--accent-fg'], t['--accent'])).toBeGreaterThanOrEqual(3);
  });
});
