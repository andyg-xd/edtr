import type { Node as PMNode } from 'prosemirror-model';
import { spliceSource } from '../doc/splice';
import type { SpliceEdit, FlavorProfile } from '../doc/types';
import { buildLiveDoc, mdastToLiveDoc, type LiveResult } from './liveModel';
import { serializeBlock } from './markdownSerializer';
import { serializeHtmlBlock } from './htmlSerializer';
import { toLiveHtml } from './htmlModel';
import { ticksOnlyText } from './taskTicks';
import { parseMarkdownAst } from '../doc/parse';
import { patchContainer } from './patch/patchContainer';
import { mismatched, type Placed } from './patch/verify';

// The parse each Live document was built from, so a save need not parse its baseline again.
// Nothing reads it but the container patcher, and nothing writes to it.
const parses = new WeakMap<PMNode, { source: string; ast: unknown }>();

/** Build the read-only Live document from source (or signal degrade). */
export function toLive(source: string, docPath: string | null = null): LiveResult {
  const ast = parseMarkdownAst(source);
  const live = mdastToLiveDoc(ast, source, docPath);
  if (live.ok) parses.set(live.doc, { source, ast });
  return live;
}

/**
 * Re-derive source from the Live document. `serializeBlock` returns the new
 * source text for a dirty block, or null to leave it untouched. With no
 * callback (3a, read-only) every block is untouched → the original source is
 * returned verbatim. Untouched bytes (incl. inter-block whitespace) are never
 * re-emitted — this is the no-beautify guarantee.
 */
export function toSource(
  doc: PMNode,
  originalSource: string,
  serializeBlock?: (block: PMNode) => string | null,
): string {
  if (!serializeBlock) return originalSource;
  const edits: SpliceEdit[] = [];
  doc.forEach((block) => {
    const next = serializeBlock(block);
    if (next === null) return;
    const { srcFrom, srcTo } = block.attrs as { srcFrom: number; srcTo: number };
    edits.push({ start: srcFrom, end: srcTo, text: next });
  });
  return spliceSource(originalSource, edits);
}

/**
 * A `toSource` callback: returns re-serialized Markdown for blocks in the
 * dirty set, or `null` for untouched blocks (→ emitted verbatim).
 */
export function serializeDirty(
  dirty: Set<string>,
  flavor: FlavorProfile,
): (block: PMNode) => string | null {
  return (block) => {
    const id = block.attrs.blockId as string;
    if (!dirty.has(id)) return null;
    return serializeBlock(block, flavor);
  };
}

type BaselineRef = { id: string; from: number; to: number; index: number; node: PMNode };

/** A dirty block's new text; `check` when it must parse back to the block before it is written. */
type Rewrite = { text: string; check: boolean };

type ReconcileOpts = {
  serialize: (block: PMNode) => string;
  rewriteDirty?: (
    block: PMNode,
    baseBlock: PMNode,
    baseText: string,
    range: { from: number; to: number },
  ) => Rewrite | null;
  separator: string;
  buildBaseline: () => PMNode;
};

/** A top-level block's text in the output and the separator before it. */
type Piece = { sep: string; text: string; block: PMNode; check: boolean };

type Layout = { prefix: string; pieces: Piece[]; suffix: string };

/**
 * Format-agnostic reconstruction reconciler. Walks the current doc's top-level
 * blocks: an untouched baseline block (id present, not dirty) emits its exact
 * baseline byte-slice; otherwise it is re-serialized. Between two blocks that
 * were adjacent in the baseline, the exact baseline gap is reused; otherwise
 * `opts.separator` is synthesized. No-op ⇒ baseline reproduced byte-for-byte.
 */
function reconcile(
  doc: PMNode,
  baseline: string,
  dirty: Set<string>,
  opts: ReconcileOpts,
  baselineDoc?: PMNode,
): Layout {
  const base = baselineDoc ?? opts.buildBaseline();

  const refs: BaselineRef[] = [];
  base.forEach((b, _off, index) => {
    refs.push({
      id: b.attrs.blockId as string,
      from: b.attrs.srcFrom as number,
      to: b.attrs.srcTo as number,
      index,
      node: b,
    });
  });
  const byId = new Map<string, BaselineRef>();
  for (const r of refs) byId.set(r.id, r);

  const prefix = refs.length ? baseline.slice(0, refs[0].from) : baseline;
  const suffix = refs.length ? baseline.slice(refs[refs.length - 1].to) : '';

  const pieces: Piece[] = [];
  let prev: BaselineRef | null = null;
  let first = true;
  doc.forEach((block) => {
    const id = block.attrs.blockId as string;
    const ref = byId.get(id) ?? null;
    const isDirty = dirty.has(id);
    const baseText = ref ? baseline.slice(ref.from, ref.to) : '';
    const rewrite: Rewrite =
      ref && !isDirty
        ? { text: baseText, check: false }
        : (ref && opts.rewriteDirty?.(block, ref.node, baseText, { from: ref.from, to: ref.to })) ?? {
            text: opts.serialize(block),
            check: false,
          };
    let sep = '';
    if (!first) {
      if (prev && ref && ref.index === prev.index + 1) {
        sep = baseline.slice(prev.to, ref.from); // reuse exact baseline gap (no beautify)
      } else {
        sep = opts.separator; // adjacency changed → synthesized separator
      }
    }
    pieces.push({ sep, text: rewrite.text, block, check: rewrite.check });
    prev = ref;
    first = false;
  });

  return { prefix, pieces, suffix };
}

const joined = ({ prefix, pieces, suffix }: Layout): string =>
  prefix + pieces.map((p) => p.sep + p.text).join('') + suffix;

/**
 * The output, with every block whose patch does not parse back to the
 * editor's block written by `serialize` instead. All patches are checked in
 * one parse of the output; after a fallback the rest are checked again next
 * to the rewritten text, so every patch written was checked where it lands.
 */
function settle(layout: Layout, docPath: string | null, serialize: (block: PMNode) => string): string {
  for (;;) {
    let out = layout.prefix;
    const placed: (Placed & { piece: Piece })[] = [];
    for (const piece of layout.pieces) {
      out += piece.sep;
      if (piece.check) placed.push({ at: out.length, text: piece.text, block: piece.block, piece });
      out += piece.text;
    }
    out += layout.suffix;
    if (placed.length === 0) return out;
    const failed = mismatched(out, placed, docPath);
    if (failed.length === 0) return out;
    for (const { piece } of failed) {
      piece.text = serialize(piece.block);
      piece.check = false;
    }
  }
}

/** Markdown reconstruction write-back: containers are patched child by child, other dirty blocks rewritten. */
export function writeBack(
  doc: PMNode,
  baseline: string,
  dirty: Set<string>,
  flavor: FlavorProfile,
  baselineDoc?: PMNode,
  docPath: string | null = null,
): string {
  let ast: unknown;
  const parsed = () => {
    if (ast === undefined) {
      const known = baselineDoc && parses.get(baselineDoc);
      ast = known && known.source === baseline ? known.ast : parseMarkdownAst(baseline);
      if (baselineDoc && !known) parses.set(baselineDoc, { source: baseline, ast });
    }
    return ast;
  };
  const serialize = (b: PMNode) => serializeBlock(b, flavor);
  const layout = reconcile(
    doc,
    baseline,
    dirty,
    {
      serialize,
      rewriteDirty: (b, base, text, range) => {
        const ticked = ticksOnlyText(b, base, text);
        if (ticked !== null) return { text: ticked, check: false };
        const patched = patchContainer(b, base, { baseline, ...range, flavor, docPath, ast: parsed });
        return patched === null ? null : { text: patched, check: true };
      },
      separator: '\n\n',
      buildBaseline: () => {
        const r = buildLiveDoc(baseline);
        if (!r.ok) throw new Error(`writeBack: baseline no longer parses (${r.reason})`);
        return r.doc;
      },
    },
    baselineDoc,
  );
  return settle(layout, docPath, serialize);
}

/** HTML reconstruction write-back — mirrors writeBack with the HTML serializer + a "\n" separator. */
export function htmlWriteBack(
  doc: PMNode,
  baseline: string,
  dirty: Set<string>,
  baselineDoc?: PMNode,
): string {
  return joined(reconcile(
    doc,
    baseline,
    dirty,
    {
      serialize: serializeHtmlBlock,
      separator: '\n',
      buildBaseline: () => {
        const r = toLiveHtml(baseline);
        if (!r.ok) throw new Error(`htmlWriteBack: baseline no longer parses (${r.reason})`);
        return r.doc;
      },
    },
    baselineDoc,
  ));
}
