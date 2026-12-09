import type { FlavorProfile } from '../../doc/types';

/** A remark mdast node; `position.start/end.offset` index the baseline text. */
export type MdNode = any;

export interface RewriteCtx {
  baseline: string;
  from: number;
  to: number;
  flavor: FlavorProfile;
  docPath: string | null;
  /** Whole-baseline mdast, parsed at most once per write-back. */
  ast: () => MdNode;
}
