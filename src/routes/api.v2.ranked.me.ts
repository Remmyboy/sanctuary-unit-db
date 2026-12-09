// The player's own rank card for the game's ranked menu.
//
//   GET /api/v2/ranked/me → { apiVersion, season, rank, global, lockout }

import { createFileRoute } from '@tanstack/react-router';
import { sql } from '../server/db';
import { lockoutView } from '../server/ranked/core';
import { closedBeforeLaunch, gamePlayer, v2 } from '../server/ranked/http';
import { rankCard } from '../server/ranked/read';

export const Route = createFileRoute('/api/v2/ranked/me')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        const closed = await closedBeforeLaunch();
        if (closed) return closed;
        const card = await rankCard(me.playerId);
        return v2(200, { ...card, lockout: await lockoutView(sql(), me.playerId) });
      },
    },
  },
});
