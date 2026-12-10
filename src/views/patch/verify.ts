import type { Node as PMNode } from 'prosemirror-model';
import { buildLiveDoc } from '../liveModel';
import { sameContent } from './sameContent';

/** A patched block: the text written for it, where that text starts in the output, and the editor's block. */
export interface Placed {
  at: number;
  text: string;
  block: PMNode;
}

/**
 * The placed blocks that do not parse back, from `output`, to exactly the
 * editor's block, ending where their text ends. One parse of the whole
 * output, built with the doc path so pictures carry the same `displaySrc`
 * they do in the editor. Each block is looked for where its text starts: a
 * child kept on its own indented line can open it.
 */
export function mismatched<P extends Placed>(output: string, placed: readonly P[], docPath: string | null): P[] {
  const built = buildLiveDoc(output, docPath);
  if (!built.ok) return [...placed];
  const byStart = new Map<number, PMNode>();
  built.doc.forEach((b) => {
    if (!byStart.has(b.attrs.srcFrom)) byStart.set(b.attrs.srcFrom, b);
  });
  return placed.filter((p) => {
    const found = byStart.get(p.at + /^[ \t]*/.exec(p.text)![0].length);
    return !found || found.attrs.srcTo !== p.at + p.text.length || !sameContent(found, p.block);
  });
}
