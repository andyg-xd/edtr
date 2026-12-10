import type { Node as PMNode } from 'prosemirror-model';
import { alignChildren, type AlignStep } from './align';
import { sameContent } from './sameContent';
import { contentSimilarity, signatureLength } from './similarity';

/**
 * Pairs the children of `base` with those of `next` the way every patcher
 * does: equal children are kept, and only children of the same type are
 * paired as an edit, the most alike first. `opts` is passed to `sameContent`.
 * Null when too many children differ to align them within a save.
 */
export function alignNodes(base: PMNode, next: PMNode, opts: { ignoreCellAttrs?: boolean } = {}): AlignStep[] | null {
  return alignChildren(
    base.content.content,
    next.content.content,
    (a, b) => sameContent(a, b, opts),
    (a, b) => a.type === b.type,
    contentSimilarity,
    signatureLength,
  );
}
