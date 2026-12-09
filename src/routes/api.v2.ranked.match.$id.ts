// A ranked match as the caller sees it, for the game's result screen.
//
//   GET /api/v2/ranked/match/{id} → { apiVersion, match }

import { createFileRoute } from '@tanstack/react-router';
import { rankedTx } from '../server/ranked/core';
import { gamePlayer, isMatchId, notFound } from '../server/ranked/http';
import { tick } from '../server/ranked/match';
import { matchResponse } from '../server/ranked/match-http';

export const Route = createFileRoute('/api/v2/ranked/match/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        if (!isMatchId(params.id)) return notFound();
        return rankedTx(async (tx) => {
          await tick(tx);
          return matchResponse(tx, params.id, me.playerId);
        }, 'ranked match get');
      },
    },
  },
});
