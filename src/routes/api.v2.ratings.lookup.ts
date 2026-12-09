// Global ratings for a lobby, for auto-balance:
//   POST /api/v2/ratings/lookup { steamIds: string[] (≤ 16) } → { apiVersion, ratings }

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, closedBeforeLaunch, gamePlayer, isSteamId, readBody, v2 } from '../server/ranked/http';
import { lookupGlobal } from '../server/ranked/global';

export const Route = createFileRoute('/api/v2/ratings/lookup')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        const closed = await closedBeforeLaunch();
        if (closed) return closed;
        const body = await readBody(request);
        const ids = body?.steamIds;
        if (!Array.isArray(ids) || ids.length > 16 || !ids.every(isSteamId)) return badRequest('steamIds');
        return v2(200, { ratings: await lookupGlobal([...new Set(ids)]) });
      },
    },
  },
});
