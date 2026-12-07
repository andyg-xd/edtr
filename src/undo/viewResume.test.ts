import { describe, it, expect } from 'vitest';
import { canResume, type LeftView } from './viewResume';

const left: LeftView<string> = {
  kind: 'live', state: 'editor state', startText: 'start', endText: 'end',
  epoch: 2, restoreGen: 5, step: null,
};
const now = { text: 'end', epoch: 2, restoreGen: 5 };

describe('canResume', () => {
  it('resumes the view that was left when nothing has changed since', () => {
    expect(canResume(left, 'live', now)).toBe(true);
  });

  it('not when no view was left', () => {
    expect(canResume(null, 'live', now)).toBe(false);
  });

  it('not into the other kind of view', () => {
    expect(canResume(left, 'code', now)).toBe(false);
  });

  it('not when the text changed while away', () => {
    expect(canResume(left, 'live', { ...now, text: 'end!' })).toBe(false);
  });

  it('not after a reload', () => {
    expect(canResume(left, 'live', { ...now, epoch: 3 })).toBe(false);
  });

  it('not after a whole-view undo or redo', () => {
    expect(canResume(left, 'live', { ...now, restoreGen: 6 })).toBe(false);
  });
});
