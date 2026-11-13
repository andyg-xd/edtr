import type { Node as PMNode } from 'prosemirror-model';
import { parseMarkdownAst } from '../doc/parse';

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

function listItemChecks(root: PMNode): unknown[] {
  const out: unknown[] = [];
  root.descendants((n) => {
    if (n.type.name === 'listItem') out.push(n.attrs.checked);
  });
  return out;
}

/** `next` with each task item's `checked` replaced by `base`'s value at the same pre-order position. */
function withBaseTicks(next: PMNode, baseChecks: unknown[]): PMNode {
  let i = 0;
  const walk = (n: PMNode): PMNode => {
    if (n.isLeaf) return n;
    let attrs = n.attrs;
    if (n.type.name === 'listItem') {
      const was = baseChecks[i++];
      if (isBool(was) && isBool(n.attrs.checked)) attrs = { ...attrs, checked: was };
    }
    const kids: PMNode[] = [];
    n.forEach((c) => kids.push(walk(c)));
    return n.type.create(attrs, kids, n.marks);
  };
  return walk(next);
}

/**
 * `next`'s task-item `checked` values in pre-order, provided `base` has task
 * items and `next` equals it in everything but those values; otherwise null.
 */
export function diffTicks(base: PMNode, next: PMNode): boolean[] | null {
  const baseChecks = listItemChecks(base);
  if (!baseChecks.some(isBool)) return null;
  if (baseChecks.length !== listItemChecks(next).length) return null;
  if (!withBaseTicks(next, baseChecks).eq(base)) return null;
  return listItemChecks(next).filter(isBool);
}

interface TaskItem {
  checked: boolean;
  start: number;
  end: number;
}

function taskItems(text: string): TaskItem[] {
  const items: TaskItem[] = [];
  const visit = (node: any): void => {
    if (node.type === 'listItem' && isBool(node.checked)) {
      const first = node.children?.[0];
      items.push({
        checked: node.checked,
        start: node.position.start.offset,
        end: first?.position.start.offset ?? node.position.end.offset,
      });
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(parseMarkdownAst(text));
  return items;
}

/**
 * `baseText` with each task item's bracket set to match `checks`, or null if it
 * cannot be done exactly. `was` is the editor's checked values for the same
 * items before the change, in pre-order.
 */
export function rewriteTicks(baseText: string, was: boolean[], checks: boolean[]): string | null {
  // Source and editor items are paired by pre-order position. A pair that
  // disagrees on the starting value is a misalignment, so nothing is written;
  // a misalignment between items that happen to agree is not caught here.
  const items = taskItems(baseText);
  if (items.length !== checks.length || was.length !== checks.length) return null;
  if (items.some((item, i) => item.checked !== was[i])) return null;
  const chars = baseText.split('');
  for (let i = 0; i < items.length; i++) {
    if (items[i].checked === checks[i]) continue;
    const region = baseText.slice(items[i].start, items[i].end);
    const re = /\[([ xX])\]/g;
    let hit: RegExpExecArray | null = null;
    for (let m = re.exec(region); m; m = re.exec(region)) hit = m;
    if (!hit) return null;
    chars[items[i].start + hit.index + 1] = checks[i] ? 'x' : ' ';
  }
  const result = chars.join('');
  const after = taskItems(result).map((t) => t.checked);
  return after.length === checks.length && after.every((c, i) => c === checks[i]) ? result : null;
}

/** The block's source with only its task brackets changed, or null if anything else differs. */
export function ticksOnlyText(block: PMNode, baseBlock: PMNode, baseText: string): string | null {
  const checks = diffTicks(baseBlock, block);
  return checks === null ? null : rewriteTicks(baseText, listItemChecks(baseBlock).filter(isBool), checks);
}
