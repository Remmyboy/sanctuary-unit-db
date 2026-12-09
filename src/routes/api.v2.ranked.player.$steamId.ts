// A player's public rank card: GET /api/v2/ranked/player/{steamId} → { apiVersion, steamId, name, rank, global }

import { createFileRoute } from '@tanstack/react-router';
import { closedBeforeLaunch, isSteamId, v2, v2Error } from '../server/ranked/http';
import { playerBySteamId, rankCard } from '../server/ranked/read';

export const Route = createFileRoute('/api/v2/ranked/player/$steamId')({
  server: {
    handlers: {
      GET: async ({ params }) => {
        const closed = await closedBeforeLaunch();
        if (closed) return closed;
        const p = isSteamId(params.steamId) ? await playerBySteamId(params.steamId) : null;
        if (!p) return v2Error(404, 'not_found', 'No such player.');
        const card = await rankCard(p.id);
        return v2(200, { steamId: params.steamId, name: p.name, rank: card.rank, global: card.global });
      },
    },
  },
});
