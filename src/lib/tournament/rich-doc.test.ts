import { describe, expect, it } from 'vitest';
import { cleanDoc, docText, safeHref } from './rich-doc';
import type { Json } from './views';

const doc = (...content: Json[]): Json => ({ type: 'doc', content });
const p = (...content: Json[]): Json => ({ type: 'paragraph', content });
const text = (t: string, marks?: Json[]): Json =>
  marks ? { type: 'text', text: t, marks } : { type: 'text', text: t };

describe('cleanDoc', () => {
  it('keeps the allowed structure as it is', () => {
    const input = doc(
      { type: 'heading', attrs: { level: 2 }, content: [text('Rules')] },
      p(text('Best of '), text('three', [{ type: 'bold' }])),
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('No cheese'))] }] },
      { type: 'image', attrs: { src: '/api/tournament-images/abc-123/def-456.png', alt: 'map' } },
    );
    expect(cleanDoc(input)).toEqual(input);
  });

  it('rejects something that is not a document', () => {
    expect(cleanDoc(null)).toBeNull();
    expect(cleanDoc({ type: 'paragraph' })).toBeNull();
    expect(cleanDoc('<script>')).toBeNull();
  });

  it('drops unsafe links but keeps their text', () => {
    const out = cleanDoc(doc(p(text('click', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]))));
    expect(out).toEqual(doc(p(text('click'))));
    const ok = cleanDoc(
      doc(p(text('rules', [{ type: 'link', attrs: { href: 'https://example.com/r', onclick: 'x' } }]))),
    );
    expect(ok).toEqual(doc(p(text('rules', [{ type: 'link', attrs: { href: 'https://example.com/r' } }]))));
  });

  it('drops images that are not tournament uploads', () => {
    expect(cleanDoc(doc({ type: 'image', attrs: { src: 'https://evil.example/x.png' } }))).toEqual(doc());
    expect(cleanDoc(doc({ type: 'image', attrs: { src: '/api/tournament-images/a/b.svg' } }))).toEqual(doc());
  });

  it('strips unknown marks, attributes and node types', () => {
    const out = cleanDoc(
      doc(
        { type: 'paragraph', attrs: { style: 'color:red' }, content: [text('hi', [{ type: 'textStyle' }])] },
        { type: 'iframe', attrs: { src: 'https://x' } },
        { type: 'table', content: [p(text('cell'))] },
      ),
    );
    expect(out).toEqual(doc(p(text('hi')), p(text('cell'))));
  });

  it('clamps heading levels', () => {
    expect(cleanDoc(doc({ type: 'heading', attrs: { level: 1 }, content: [text('Big')] }))).toEqual(
      doc({ type: 'heading', attrs: { level: 2 }, content: [text('Big')] }),
    );
  });
});

describe('safeHref', () => {
  it('allows web and mail links only', () => {
    expect(safeHref('https://discord.gg/x')).toBe('https://discord.gg/x');
    expect(safeHref('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(safeHref('javascript:void(0)')).toBeNull();
    expect(safeHref('data:text/html,hi')).toBeNull();
    expect(safeHref('/relative')).toBeNull();
  });
});

describe('docText', () => {
  it('flattens a document to plain text', () => {
    const d = cleanDoc(
      doc({ type: 'heading', attrs: { level: 2 }, content: [text('Rules')] }, p(text('Play nice.'))),
    );
    expect(docText(d)).toBe('Rules Play nice.');
  });
});
