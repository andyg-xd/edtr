/**
 * The zoom levels, in percent. 10% steps around actual size, wider above it,
 * from 50% to 300% (spec: specs/2026-11-13-zoom-design.md; ladder approved by
 * the owner 2026-12-08). `src-tauri/src/settings.rs` keeps a copy to validate
 * the stored default; the two must agree.
 */
export const ZOOM_LEVELS: readonly number[] = [50, 60, 70, 80, 90, 100, 110, 120, 135, 150, 170, 200, 240, 300];

export const ACTUAL_SIZE = 100;

/** The next rung up (1) or down (-1); unchanged at either end. A level between
 * rungs moves to the nearest rung in that direction. */
export function zoomStep(level: number, dir: 1 | -1): number {
  if (dir === 1) return ZOOM_LEVELS.find((l) => l > level) ?? level;
  return [...ZOOM_LEVELS].reverse().find((l) => l < level) ?? level;
}

export function canZoom(level: number, dir: 1 | -1): boolean {
  return zoomStep(level, dir) !== level;
}

/** A stored level, kept only if it is exactly on the ladder; anything else is actual size. */
export function normalizeZoom(stored: unknown): number {
  return typeof stored === 'number' && ZOOM_LEVELS.includes(stored) ? stored : ACTUAL_SIZE;
}

export function formatZoom(level: number): string {
  return `${level}%`;
}
