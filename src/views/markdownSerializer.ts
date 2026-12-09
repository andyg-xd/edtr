import type { Node as PMNode, Mark } from 'prosemirror-model';
import type { FlavorProfile } from '../doc/types';

function isAlnum(c: string): boolean {
  return /[A-Za-z0-9]/.test(c);
}

/**
 * Escape only the characters that would actually be re-parsed as markup in
 * their position, so a re-parse of the serialized text yields the same literal
 * content. Context-aware (minimal): intraword `_` and a bare `<` stay literal.
 * Correctness (round-trip) is the hard contract; minimality is best-effort.
 * Frozen against the project's remark-gfm via the markdownSerializer round-trip
 * corpus. (Untouched blocks are emitted verbatim and never reach this.)
 */
export function escapeInline(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = text[i - 1] ?? '';
    const next = text[i + 1] ?? '';
    if (c === '\\' || c === '`' || c === '*' || c === '[' || c === '~') {
      out += '\\' + c;
    } else if (c === '_') {
      out += isAlnum(prev) && isAlnum(next) ? c : '\\' + c;
    } else if (c === '<') {
      out += /[A-Za-z/]/.test(next) ? '\\' + c : c;
    } else {
      out += c;
    }
  }
  return out;
}

const SYMMETRIC = new Set(['strong', 'em', 'strikethrough']);

function symDelim(mark: Mark, flavor: FlavorProfile): string {
  switch (mark.type.name) {
    case 'strong':
      return flavor.strong;
    case 'em':
      return flavor.emphasis;
    case 'strikethrough':
      return '~~';
    default:
      return '';
  }
}

// Stable nesting order so output is deterministic.
const MARK_ORDER = ['strong', 'em', 'strikethrough'];
function orderedSymmetric(marks: readonly Mark[]): Mark[] {
  return marks
    .filter((m) => SYMMETRIC.has(m.type.name))
    .slice()
    .sort((a, b) => MARK_ORDER.indexOf(a.type.name) - MARK_ORDER.indexOf(b.type.name));
}

/** Wrap `content` in the given symmetric marks (in order). */
function wrapSym(content: string, marks: Mark[], flavor: FlavorProfile): string {
  let out = content;
  for (const m of marks) {
    const d = symDelim(m, flavor);
    out = `${d}${out}${d}`;
  }
  return out;
}

function serializeImage(node: PMNode): string {
  const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
  const src = node.attrs.src as string;
  const title = node.attrs.title != null ? ` "${node.attrs.title}"` : '';
  return `![${alt}](${src}${title})`;
}

// One text node carries one mark set (ProseMirror merges adjacent equal-mark
// runs), so wrapping each text node in its own marks is correct + minimal.
function serializeTextNode(node: PMNode, flavor: FlavorProfile): string {
  const text = node.text ?? '';
  const code = node.marks.find((m) => m.type.name === 'code');
  const link = node.marks.find((m) => m.type.name === 'link');

  const symmetricMarks = orderedSymmetric(node.marks);
  let inner: string;
  if (code) {
    // CommonMark variable-length code-span fencing (§6.1):
    // fence = run of backticks one longer than the longest consecutive run in text.
    let longest = 0, run = 0;
    for (const ch of text) { run = ch === '`' ? run + 1 : 0; if (run > longest) longest = run; }
    const fence = '`'.repeat(longest + 1);
    // Pad with a space on both sides when text starts or ends with a backtick
    // so the parser doesn't treat fence + content as a longer run.
    const pad = (text.startsWith('`') || text.endsWith('`')) ? ' ' : '';
    // Code spans: wrap the whole span in symmetric marks (code content is literal, no flanking issue).
    inner = wrapSym(`${fence}${pad}${text}${pad}${fence}`, symmetricMarks, flavor);
  } else if (symmetricMarks.length > 0 && text.trim() !== '') {
    // Non-code symmetric marks: pull leading/trailing whitespace OUTSIDE the delimiters
    // so the inner delimiter is flanking (CommonMark flanking rule).
    const [, lead, coreRaw, trail] = text.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    inner = `${lead}${wrapSym(escapeInline(coreRaw), symmetricMarks, flavor)}${trail}`;
  } else {
    // No symmetric marks, OR whitespace-only text with marks: emit no delimiters.
    inner = escapeInline(text);
  }
  if (link) {
    const href = link.attrs.href as string;
    const title = link.attrs.title != null ? ` "${link.attrs.title}"` : '';
    inner = `[${inner}](${href}${title})`;
  }
  return inner;
}

/** Serialize a textblock's inline content (paragraph/heading) to Markdown. */
export function serializeInline(block: PMNode, flavor: FlavorProfile): string {
  let out = '';
  block.forEach((child) => {
    if (child.type.name === 'image') out += serializeImage(child);
    else if (child.type.name === 'hardBreak') out += '\\\n';
    else if (child.isText) out += serializeTextNode(child, flavor);
  });
  return out;
}

function alignDelim(align: string | null): string {
  switch (align) {
    case 'left': return ':--';
    case 'right': return '--:';
    case 'center': return ':-:';
    default: return '---';
  }
}

/** Serialize a table cell's inline content to GFM: reuse the inline serializers,
 *  render a hard break as <br>, then escape every pipe (GFM unescapes \| in cells). */
export function serializeTableCell(cell: PMNode, flavor: FlavorProfile): string {
  let out = '';
  cell.forEach((child) => {
    if (child.type.name === 'image') out += serializeImage(child);
    else if (child.type.name === 'hardBreak') out += '<br>';
    else if (child.isText) out += serializeTextNode(child, flavor);
  });
  return out.replace(/\|/g, '\\|');
}

/** Serialize one block (recursing into blockquote/list content) to Markdown. */
export function serializeBlock(block: PMNode, flavor: FlavorProfile): string {
  switch (block.type.name) {
    case 'verbatim':
      return block.attrs.raw as string;

    case 'paragraph':
      return serializeInline(block, flavor);

    case 'heading': {
      const level = block.attrs.level as number;
      const text = serializeInline(block, flavor);
      if (flavor.headingStyle === 'setext' && (level === 1 || level === 2)) {
        const underline = (level === 1 ? '=' : '-').repeat(Math.max(3, text.length));
        return `${text}\n${underline}`;
      }
      return `${'#'.repeat(level)} ${text}`;
    }

    case 'codeBlock': {
      const fence = flavor.fence.repeat(3);
      const lang = block.attrs.lang ?? '';
      return `${fence}${lang}\n${block.textContent}\n${fence}`;
    }

    case 'horizontalRule':
      return '---';

    case 'blockquote': {
      const inner = serializeBlocks(block, flavor);
      return inner
        .split('\n')
        .map((line) => (line.length ? `> ${line}` : '>'))
        .join('\n');
    }

    case 'bulletList':
      return serializeList(block, flavor, false, 1); // start arg unused for bullets

    case 'orderedList':
      return serializeList(block, flavor, true, block.attrs.start as number);

    case 'table': {
      const lines: string[] = [];
      block.forEach((row, _offset, rowIdx) => {
        const cells: string[] = [];
        row.forEach((cell) => cells.push(serializeTableCell(cell, flavor)));
        lines.push(`| ${cells.join(' | ')} |`);
        if (rowIdx === 0) {
          const delims: string[] = [];
          row.forEach((cell) => delims.push(alignDelim(cell.attrs.align as string | null)));
          lines.push(`| ${delims.join(' | ')} |`);
        }
      });
      return lines.join('\n');
    }

    // Schema-invariant guard: every liveSchema `group: 'block'` node must have an
    // arm above. If a future schema block node (e.g. an editable table in 3c-v)
    // lands without a serializer arm, the exhaustiveness test in
    // markdownSerializer.test.ts fails the build here rather than silently.
    default:
      throw new Error(`serializeBlock: unsupported block type: ${block.type.name}`);
  }
}

/** Serialize a sequence of child blocks (blockquote/list-item contents) joined by blank lines. */
export function serializeBlocks(parent: PMNode, flavor: FlavorProfile): string {
  const parts: string[] = [];
  parent.forEach((child) => parts.push(serializeBlock(child, flavor)));
  return parts.join('\n\n');
}

function serializeList(list: PMNode, flavor: FlavorProfile, ordered: boolean, start: number): string {
  const lines: string[] = [];
  let n = start;
  list.forEach((item) => {
    const marker = ordered ? `${n++}${flavor.orderedDelimiter}` : flavor.bullet;
    const check = item.attrs.checked === null ? '' : item.attrs.checked ? '[x] ' : '[ ] ';
    // Item body: serialize child blocks; indent continuation lines under the marker.
    const body = serializeBlocks(item, flavor);
    const indent = ' '.repeat(marker.length + 1 + check.length);
    const [first, ...rest] = body.split('\n');
    lines.push(`${marker} ${check}${first}`);
    for (const line of rest) lines.push(line.length ? `${indent}${line}` : '');
  });
  return lines.join('\n');
}
