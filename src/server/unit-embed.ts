// The page a link-preview crawler gets for /?unit=<id>: see lib/link-preview.

import { parseBalance } from '../lib/balance-patch';
import { embedHtml, unitClass, unitName, unitPreview } from '../lib/link-preview';
import { findUnit } from './unit-data';

/** The embed page for this board URL, or null when its unit isn't one. */
export async function unitEmbedResponse(url: URL): Promise<Response | null> {
  const id = url.searchParams.get('unit');
  const balance = parseBalance(url.searchParams.get('balance'));
  const found = id ? await findUnit(id, balance) : null;
  if (!found) return null;
  const { unit, meta } = found;

  // Only the params that change what's shown: the shared link minus filters.
  const page = new URL('/', url.origin);
  page.searchParams.set('unit', unit.id);
  if (balance) page.searchParams.set('balance', balance);

  const image = new URL(`/api/og/unit/${unit.id}`, url.origin);
  if (balance) image.searchParams.set('balance', balance);
  image.searchParams.set('v', String(meta.game?.buildId ?? Date.parse(meta.generatedAt)));

  const preview = unitPreview(unit, balance);
  const html = embedHtml({
    url: page.href,
    ...preview,
    image: image.href,
    imageAlt: `${unitName(unit)}, ${unitClass(unit)}, on SanctuaryDB`,
  });
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // Safe to cache by URL alone: the Vercel route that sends a request here
      // is matched on the user agent first, so people never reach this cache.
      'Cache-Control': 'public, max-age=300, s-maxage=3600',
    },
  });
}
