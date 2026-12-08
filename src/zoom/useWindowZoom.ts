import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { loadSettings, saveZoomDefault } from '../settings/settingsStore';
import { ACTUAL_SIZE, canZoom, normalizeZoom, zoomStep } from './zoomLevels';

interface ZoomState {
  level: number;
  wholeWindow: boolean;
}

/**
 * Owns THIS window's zoom, on the Wrap Lines model (`useCodeWrap`): a window
 * starts at the stored level and mode, which are the last choice made in any
 * window, and a change here applies to this window only and is saved as what
 * the next window starts with.
 *
 * Whole-window zoom is WebKit's own page zoom. Document-only zoom is applied
 * by the document views from `docZoom`. The two never apply together: page
 * zoom is 1 whenever `docZoom` is not, and the reverse.
 *
 * ⌘= zooms in here because a menu item has one key equivalent, and Zoom In's
 * is "+". Where "+" needs Shift, macOS sends ⌘= to the page rather than the
 * menu, and this listener is what catches it.
 */
export function useWindowZoom(onPersistError?: (e: unknown) => void): {
  level: number;
  wholeWindow: boolean;
  docZoom: number;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
  toggleWholeWindow: () => void;
} {
  const [zoom, setZoomState] = useState<ZoomState>({ level: ACTUAL_SIZE, wholeWindow: false });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const persistErrorRef = useRef(onPersistError);
  persistErrorRef.current = onPersistError;

  useEffect(() => {
    let disposed = false;
    loadSettings()
      .then((stored) => {
        if (disposed || !stored) return;
        setZoomState({ level: normalizeZoom(stored.zoom), wholeWindow: stored.zoomWholeWindow === true });
      })
      .catch(() => {
        /* store unavailable: the window stays at actual size */
      });
    return () => { disposed = true; };
  }, []);

  const { level, wholeWindow } = zoom;

  useEffect(() => {
    getCurrentWebview().setZoom(wholeWindow ? level / 100 : 1).catch(() => {
      // Nothing to fall back to; the page simply stays at its current zoom.
    });
  }, [level, wholeWindow]);

  const syncZoomMenu = useCallback(() => {
    invoke('sync_view_menu', {
      zoomInEnabled: canZoom(level, 1),
      zoomOutEnabled: canZoom(level, -1),
      zoomWholeWindow: wholeWindow,
    }).catch(() => {
      // A failed report leaves the menu stale; zoom itself still works.
    });
  }, [level, wholeWindow]);

  useEffect(() => { syncZoomMenu(); }, [syncZoomMenu]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => { if (focused) syncZoomMenu(); })
      .then((un) => { if (disposed) un(); else unlisten = un; })
      .catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [syncZoomMenu]);

  const change = useCallback((next: ZoomState) => {
    const cur = zoomRef.current;
    if (next.level === cur.level && next.wholeWindow === cur.wholeWindow) return;
    zoomRef.current = next;
    setZoomState(next);
    void saveZoomDefault(next.level, next.wholeWindow).catch((e) => persistErrorRef.current?.(e));
  }, []);

  const zoomIn = useCallback(() => change({ ...zoomRef.current, level: zoomStep(zoomRef.current.level, 1) }), [change]);
  const zoomOut = useCallback(() => change({ ...zoomRef.current, level: zoomStep(zoomRef.current.level, -1) }), [change]);
  const zoomReset = useCallback(() => change({ ...zoomRef.current, level: ACTUAL_SIZE }), [change]);
  const toggleWholeWindow = useCallback(
    () => change({ ...zoomRef.current, wholeWindow: !zoomRef.current.wholeWindow }),
    [change],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '=' || !e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      zoomIn();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomIn]);

  return { level, wholeWindow, docZoom: wholeWindow ? 1 : level / 100, zoomIn, zoomOut, zoomReset, toggleWholeWindow };
}
