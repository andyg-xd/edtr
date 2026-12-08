// @vitest-environment jsdom
import { vi } from 'vitest';
vi.mock('../settings/settingsStore', () => ({
  loadSettings: vi.fn().mockResolvedValue(null),
  saveZoomDefault: vi.fn().mockResolvedValue(undefined),
}));

const invoke = vi.fn().mockResolvedValue(undefined);
const setZoom = vi.fn().mockResolvedValue(undefined);
let focusListener: ((e: { payload: boolean }) => void) | null = null;
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ setZoom: (f: number) => setZoom(f) }) }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onFocusChanged: (cb: (e: { payload: boolean }) => void) => {
      focusListener = cb;
      return Promise.resolve(() => {});
    },
  }),
}));

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { useWindowZoom } from './useWindowZoom';
import { loadSettings, saveZoomDefault } from '../settings/settingsStore';

let zoom: ReturnType<typeof useWindowZoom>;
let onPersistError: ((e: unknown) => void) | undefined;
function Probe() {
  zoom = useWindowZoom(onPersistError);
  return null;
}

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  vi.mocked(loadSettings).mockResolvedValue(null);
  vi.mocked(saveZoomDefault).mockClear().mockResolvedValue(undefined);
  invoke.mockReset().mockResolvedValue(undefined);
  setZoom.mockReset().mockResolvedValue(undefined);
  focusListener = null;
  onPersistError = undefined;
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

async function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<Probe />));
}
const run = (f: () => void) => act(async () => { f(); });
const stored = (zoomLevel: unknown, whole: boolean) =>
  vi.mocked(loadSettings).mockResolvedValue({ theme: 'system', codeWrap: true, zoom: zoomLevel as number, zoomWholeWindow: whole });
const lastMenu = () => invoke.mock.calls.filter((c) => c[0] === 'sync_view_menu').at(-1)?.[1];
const key = (init: KeyboardEventInit) => act(async () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
});

describe('useWindowZoom', () => {
  it('starts at the stored level and mode, and applies it', async () => {
    stored(150, true);
    await mount();
    expect([zoom.level, zoom.wholeWindow, zoom.docZoom]).toEqual([150, true, 1]);
    expect(setZoom).toHaveBeenLastCalledWith(1.5);
  });

  it('a stored level off the ladder starts at actual size', async () => {
    stored(1000, false);
    await mount();
    expect(zoom.level).toBe(100);
  });

  it('zoom in from 100 goes to 110, document only, and is saved as the new-window default', async () => {
    await mount();
    await run(() => zoom.zoomIn());
    expect([zoom.level, zoom.docZoom]).toEqual([110, 1.1]);
    expect(setZoom).toHaveBeenLastCalledWith(1);
    expect(saveZoomDefault).toHaveBeenLastCalledWith(110, false);
  });

  it('zoom out and actual size', async () => {
    await mount();
    await run(() => zoom.zoomOut());
    expect(zoom.level).toBe(90);
    await run(() => zoom.zoomReset());
    expect(zoom.level).toBe(100);
  });

  it('switching Zoom Whole Window keeps the level and never applies both zooms at once', async () => {
    stored(150, false);
    await mount();
    await run(() => zoom.toggleWholeWindow());
    expect(setZoom).toHaveBeenLastCalledWith(1.5);
    expect(zoom.docZoom).toBe(1);
    await run(() => zoom.toggleWholeWindow());
    expect(setZoom).toHaveBeenLastCalledWith(1);
    expect(zoom.docZoom).toBe(1.5);
    expect(saveZoomDefault).toHaveBeenLastCalledWith(150, false);
  });

  it('at the top, zoom in does nothing and the menu greys it out', async () => {
    stored(300, false);
    await mount();
    expect(lastMenu()).toMatchObject({ zoomInEnabled: false, zoomOutEnabled: true, zoomWholeWindow: false });
    setZoom.mockClear();
    await run(() => zoom.zoomIn());
    expect(zoom.level).toBe(300);
    expect(saveZoomDefault).not.toHaveBeenCalled();
    expect(setZoom).not.toHaveBeenCalled();
  });

  it('reports to the menu again when the window gains focus', async () => {
    await mount();
    invoke.mockClear();
    await act(async () => { focusListener?.({ payload: true }); });
    expect(lastMenu()).toMatchObject({ zoomInEnabled: true, zoomOutEnabled: true, zoomWholeWindow: false });
  });

  it('⌘+ zooms in once, whether "+" needs Shift (US ⌘⇧=) or not (German ⌘+)', async () => {
    await mount();
    await key({ key: '+', metaKey: true, shiftKey: true });
    expect(zoom.level).toBe(110);
    await key({ key: '+', metaKey: true });
    expect(zoom.level).toBe(120);
  });

  it('leaves ⌘= to the menu (its shortcut) so it never zooms twice, and ignores ⌘⌥+ and Ctrl+', async () => {
    await mount();
    await key({ key: '=', metaKey: true });
    await key({ key: '+', metaKey: true, altKey: true });
    await key({ key: '+', ctrlKey: true });
    expect(zoom.level).toBe(100);
  });

  it('a failed save is reported, and the zoom still applies', async () => {
    const err = new Error('disk full');
    vi.mocked(saveZoomDefault).mockRejectedValue(err);
    onPersistError = vi.fn();
    await mount();
    await run(() => zoom.zoomIn());
    expect(zoom.level).toBe(110);
    await act(async () => { await Promise.resolve(); });
    expect(onPersistError).toHaveBeenCalledWith(err);
  });
});
