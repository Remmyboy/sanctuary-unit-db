// Draws a tournament page's rich text (lib/tournament/rich-doc.ts) as React
// elements: only the allowlisted nodes and marks, never raw HTML. The server
// already cleans documents on save; this renders defensively anyway.

import type { ReactNode } from 'react';
import { TOURNAMENT_IMAGE_PATH, safeHref, type DocMark, type DocNode } from '../../lib/tournament/rich-doc';

function withMarks(text: string, marks: DocMark[] | undefined, key: number): ReactNode {
  let out: ReactNode = text;
  for (const m of marks ?? []) {
    switch (m.type) {
      case 'bold':
        out = <strong>{out}</strong>;
        break;
      case 'italic':
        out = <em>{out}</em>;
        break;
      case 'strike':
        out = <s>{out}</s>;
        break;
      case 'underline':
        out = <u>{out}</u>;
        break;
      case 'code':
        out = <code>{out}</code>;
        break;
      case 'link': {
        const href = safeHref(m.attrs?.href);
        if (href) {
          out = (
            <a href={href} target="_blank" rel="noreferrer nofollow ugc">
              {out}
            </a>
          );
        }
        break;
      }
    }
  }
  return <span key={key}>{out}</span>;
}

function render(node: DocNode, key: number): ReactNode {
  const kids = () => node.content?.map((c, i) => render(c, i));
  switch (node.type) {
    case 'text':
      return withMarks(node.text ?? '', node.marks, key);
    case 'hardBreak':
      return <br key={key} />;
    case 'paragraph':
      return <p key={key}>{kids()}</p>;
    case 'heading':
      return node.attrs?.level === 3 ? <h4 key={key}>{kids()}</h4> : <h3 key={key}>{kids()}</h3>;
    case 'bulletList':
      return <ul key={key}>{kids()}</ul>;
    case 'orderedList':
      return <ol key={key}>{kids()}</ol>;
    case 'listItem':
      return <li key={key}>{kids()}</li>;
    case 'blockquote':
      return <blockquote key={key}>{kids()}</blockquote>;
    case 'horizontalRule':
      return <hr key={key} />;
    case 'image': {
      const src = node.attrs?.src;
      return src && TOURNAMENT_IMAGE_PATH.test(src) ? (
        <img key={key} src={src} alt={node.attrs?.alt ?? ''} loading="lazy" />
      ) : null;
    }
    default:
      return null;
  }
}

export function RichDoc({ doc }: { doc: DocNode | null }) {
  if (!doc?.content?.length) return null;
  return <div className="rich-doc">{doc.content.map((n, i) => render(n, i))}</div>;
}
