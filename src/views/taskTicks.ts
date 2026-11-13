import { Mark } from 'prosemirror-model';
import type { Node as PMNode } from 'prosemirror-model';
import { parseMarkdownAst } from '../doc/parse';

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

function sameAttrs(a: PMNode, b: PMNode): boolean {
  const keys = new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)]);
  for (const k of keys) {
    if (a.attrs[k] === b.attrs[k]) continue;
    if (a.type.name === 'listItem' && k === 'checked' && isBool(a.attrs[k]) && isBool(b.attrs[k])) continue;
    return false;
  }
  return true;
}

/**
 * `next`'s task-item `checked` values in pre-order, provided `next` equals
 * `base` in everything but those values; otherwise null.
 */
export function diffTicks(base: PMNode, next: PMNode): boolean[] | null {
  const checks: boolean[] = [];
  const walk = (a: PMNode, b: PMNode): boolean => {
    if (a.type !== b.type || a.childCount !== b.childCount) return false;
    if (a.isText) {
      if (a.text !== b.text || !Mark.sameSet(a.marks, b.marks)) return false;
    } else if (!sameAttrs(a, b)) {
      return false;
    }
    if (a.type.name === 'listItem' && isBool(b.attrs.checked)) checks.push(b.attrs.checked);
    for (let i = 0; i < a.childCount; i++) {
      if (!walk(a.child(i), b.child(i))) return false;
    }
    return true;
  };
  return walk(base, next) ? checks : null;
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

/** `baseText` with each task item's bracket set to match `checks`, or null if it cannot be done exactly. */
export function rewriteTicks(baseText: string, checks: boolean[]): string | null {
  const items = taskItems(baseText);
  if (items.length !== checks.length) return null;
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
  return checks === null ? null : rewriteTicks(baseText, checks);
}
