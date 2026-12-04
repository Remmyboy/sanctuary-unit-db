// The tournament page's rich text: the Tiptap editor's JSON document, kept to
// an allowlist. The server cleans every document before saving it, and the
// renderer (components/RichDoc.tsx) draws only these node and mark types, so
// no stored page can carry raw HTML, scripts or styles.

import type { Json } from './views';

export interface DocMark {
  type: 'bold' | 'italic' | 'strike' | 'underline' | 'code' | 'link';
  attrs?: { href: string };
}

export interface DocNode {
  type:
    | 'doc'
    | 'paragraph'
    | 'heading'
    | 'text'
    | 'bulletList'
    | 'orderedList'
    | 'listItem'
    | 'blockquote'
    | 'hardBreak'
    | 'horizontalRule'
    | 'image';
  attrs?: { level?: 2 | 3; src?: string; alt?: string };
  content?: DocNode[];
  text?: string;
  marks?: DocMark[];
}

const BLOCKS = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'listItem',
  'blockquote',
  'horizontalRule',
  'image',
]);
const MARKS = new Set(['bold', 'italic', 'strike', 'underline', 'code', 'link']);

// Images in a page must be ones uploaded for a tournament (served by our own
// redirect route), never a hotlink to somewhere else.
export const TOURNAMENT_IMAGE_PATH =
  /^\/api\/tournament-images\/[a-z0-9-]+\/[a-z0-9-]+\.(png|jpe?g|webp|gif)$/;

export const safeHref = (href: unknown): string | null => {
  if (typeof href !== 'string' || href.length > 500) return null;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:'
      ? url.toString()
      : null;
  } catch {
    return null;
  }
};

const MAX_NODES = 5000;

// Returns a clean copy of `input`, or null if it isn't a document at all.
// Unknown nodes are dropped (their text kept where it's inline), unknown
// marks and attributes are stripped.
export function cleanDoc(input: Json | null | undefined): DocNode | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.type !== 'doc') return null;
  let budget = MAX_NODES;

  const marks = (raw: Json | undefined): DocMark[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const out: DocMark[] = [];
    for (const m of raw) {
      if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.type !== 'string' || !MARKS.has(m.type))
        continue;
      if (m.type === 'link') {
        const attrs = m.attrs && typeof m.attrs === 'object' && !Array.isArray(m.attrs) ? m.attrs : {};
        const href = safeHref(attrs.href);
        if (href) out.push({ type: 'link', attrs: { href } });
      } else if (!out.some((x) => x.type === m.type)) {
        out.push({ type: m.type as DocMark['type'] });
      }
    }
    return out.length ? out : undefined;
  };

  const node = (raw: Json, inline: boolean): DocNode[] => {
    if (--budget < 0 || !raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.type !== 'string')
      return [];
    const attrs = raw.attrs && typeof raw.attrs === 'object' && !Array.isArray(raw.attrs) ? raw.attrs : {};
    const kids = (asInline: boolean): DocNode[] =>
      Array.isArray(raw.content) ? raw.content.flatMap((c) => node(c, asInline)) : [];

    if (raw.type === 'text') {
      if (typeof raw.text !== 'string' || raw.text === '') return [];
      const m = marks(raw.marks);
      return [{ type: 'text', text: raw.text.slice(0, 10_000), ...(m ? { marks: m } : {}) }];
    }
    if (raw.type === 'hardBreak') return [{ type: 'hardBreak' }];
    if (inline) return kids(true); // a block where text belongs: keep its text

    switch (raw.type) {
      case 'paragraph':
        return [{ type: 'paragraph', content: kids(true) }];
      case 'heading':
        return [{ type: 'heading', attrs: { level: attrs.level === 3 ? 3 : 2 }, content: kids(true) }];
      case 'bulletList':
      case 'orderedList': {
        const items = kids(false).filter((n) => n.type === 'listItem');
        return items.length ? [{ type: raw.type, content: items }] : [];
      }
      case 'listItem': {
        const content = kids(false).filter((n) => BLOCKS.has(n.type));
        return [
          { type: 'listItem', content: content.length ? content : [{ type: 'paragraph', content: [] }] },
        ];
      }
      case 'blockquote':
        return [{ type: 'blockquote', content: kids(false).filter((n) => BLOCKS.has(n.type)) }];
      case 'horizontalRule':
        return [{ type: 'horizontalRule' }];
      case 'image': {
        const src = typeof attrs.src === 'string' && TOURNAMENT_IMAGE_PATH.test(attrs.src) ? attrs.src : null;
        if (!src) return [];
        const alt = typeof attrs.alt === 'string' ? attrs.alt.slice(0, 200) : '';
        return [{ type: 'image', attrs: { src, alt } }];
      }
      default:
        // Unknown block: keep what it says as a paragraph.
        return Array.isArray(raw.content) ? [{ type: 'paragraph', content: kids(true) }] : [];
    }
  };

  const content = Array.isArray(input.content) ? input.content.flatMap((c) => node(c, false)) : [];
  return { type: 'doc', content };
}

// Plain text of a document, for meta descriptions and link previews.
export function docText(doc: DocNode | null, max = 300): string {
  if (!doc) return '';
  const parts: string[] = [];
  const walk = (n: DocNode) => {
    if (n.text) parts.push(n.text);
    if (n.type === 'hardBreak') parts.push(' ');
    n.content?.forEach(walk);
    if (BLOCKS.has(n.type)) parts.push(' ');
  };
  walk(doc);
  const text = parts.join('').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
