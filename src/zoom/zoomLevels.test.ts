import { describe, it, expect } from 'vitest';
import { ZOOM_LEVELS, ACTUAL_SIZE, zoomStep, canZoom, normalizeZoom, formatZoom } from './zoomLevels';

describe('zoom ladder', () => {
  it('is the approved ladder, ascending, from 50% to 300% through actual size', () => {
    expect(ZOOM_LEVELS).toEqual([50, 60, 70, 80, 90, 100, 110, 120, 135, 150, 170, 200, 240, 300]);
    expect(ACTUAL_SIZE).toBe(100);
  });

  it('steps one rung at a time', () => {
    expect(zoomStep(100, 1)).toBe(110);
    expect(zoomStep(100, -1)).toBe(90);
    expect(zoomStep(120, 1)).toBe(135);
    expect(zoomStep(240, 1)).toBe(300);
  });

  it('does nothing past either end', () => {
    expect(zoomStep(300, 1)).toBe(300);
    expect(zoomStep(50, -1)).toBe(50);
  });

  it('from a value between rungs, moves to the nearest rung in that direction', () => {
    expect(zoomStep(115, 1)).toBe(120);
    expect(zoomStep(115, -1)).toBe(110);
  });

  it('can zoom everywhere except at the ends', () => {
    expect(canZoom(300, 1)).toBe(false);
    expect(canZoom(50, -1)).toBe(false);
    expect(canZoom(300, -1)).toBe(true);
    expect(canZoom(50, 1)).toBe(true);
    expect(canZoom(100, 1) && canZoom(100, -1)).toBe(true);
  });

  it('keeps a stored level only if it is on the ladder', () => {
    expect(normalizeZoom(135)).toBe(135);
    for (const bad of ['135', 0, 1000, 115, NaN, null, undefined, {}]) {
      expect(normalizeZoom(bad), String(bad)).toBe(100);
    }
  });

  it('shows a level as a percentage', () => {
    expect(formatZoom(135)).toBe('135%');
    expect(formatZoom(50)).toBe('50%');
  });
});
