import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, 'canvas.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every declaration that applies to `selector`, across all rules (the same
 * helper as tableFocus.test.ts). */
function declarationsFor(selector: string): string | null {
  const out: string[] = [];
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const list = selectors.split(',').map((x) => x.trim());
    if (list.includes(selector)) out.push(body);
  }
  return out.length ? out.join('\n') : null;
}

describe('horizontal rule in Markdown Live', () => {
  it('is a click target taller than the hairline it draws', () => {
    const hr = declarationsFor('.live-view hr')!;
    expect(hr).toMatch(/border:\s*0/);
    const h = /height:\s*([\d.]+)em/.exec(hr);
    expect(h, 'height in em').not.toBeNull();
    expect(Number(h![1])).toBeGreaterThanOrEqual(1);
    // The line itself: one pixel, centred, in a token colour.
    expect(hr).toMatch(/background:[^;]*var\(--border-strong\)[^;]*center[^;]*1px/);
  });

  it('a block selected whole (a rule, a picture) shows an accent outline', () => {
    const sel = declarationsFor('.live-view .ProseMirror-selectednode')!;
    expect(sel).toMatch(/outline:[^;]*var\(--accent\)/);
    const off = /outline-offset:\s*([\d.]+)px/.exec(sel);
    expect(off).not.toBeNull();
    expect(Number(off![1])).toBeGreaterThan(0);
  });
});
