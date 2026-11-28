// The picture a shared unit link unfurls with (src/lib/link-preview.ts):
//
//   GET /api/og/unit/<id>[?balance=remmy]   → 1200×630 PNG
//
// Any `v` param is ignored here; the embed adds one from the data's build so
// that Discord, which caches images by URL, fetches a fresh card when the
// numbers change.

import { createFileRoute } from '@tanstack/react-router';
import { parseBalance } from '../lib/balance-patch';
import { FACTION_EMBLEMS } from '../lib/art';
import { artFor, findUnit } from '../server/unit-data';
import { renderUnitCard, type CardArt } from '../server/unit-card';

/** A static file of this site as a data URL, or null if it can't be had. */
async function fetchDataUrl(origin: string, path: string): Promise<string | null> {
  try {
    const res = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const type = res.headers.get('content-type')?.split(';')[0] || 'image/png';
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
  } catch {
    return null;
  }
}

export const Route = createFileRoute('/api/og/unit/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const url = new URL(request.url);
        const balance = parseBalance(url.searchParams.get('balance'));
        const found = await findUnit(params.id, balance);
        if (!found) return new Response('No such unit', { status: 404 });
        const { unit } = found;

        const picture = await artFor(unit);
        const emblemPath = FACTION_EMBLEMS[unit.faction];
        const [artSrc, emblem] = await Promise.all([
          picture ? fetchDataUrl(url.origin, picture.path) : null,
          emblemPath ? fetchDataUrl(url.origin, emblemPath) : null,
        ]);
        const art: CardArt | null = picture && artSrc ? { src: artSrc, kind: picture.kind } : null;

        const png = await renderUnitCard({ unit, balance, art, emblem, host: url.host });
        return new Response(png, {
          headers: {
            'Content-Type': 'image/png',
            // Keyed on the data build by the `v` param, so it can live long.
            'Cache-Control': 'public, max-age=86400, s-maxage=2592000, stale-while-revalidate=86400',
          },
        });
      },
    },
  },
});
