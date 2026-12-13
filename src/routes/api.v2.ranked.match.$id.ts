// A ranked match as the caller sees it, for the game's result screen. With
// ?since=<stateKey> the request is held open until the match changes
// (src/server/ranked/long-poll.ts).
//
//   GET /api/v2/ranked/match/{id}[?since=…] → { apiVersion, match, stateKey, pollMs }

import { createFileRoute } from '@tanstack/react-router';
import { loadSettings, rankedState, rankedTx } from '../server/ranked/core';
import { sql } from '../server/db';
import { gamePlayer, isMatchId, notFound, v2 } from '../server/ranked/http';
import { gameMatchView, loadMatch, tick } from '../server/ranked/match';
import { holdWhileUnchanged, isStateKey, stateKey } from '../server/ranked/long-poll';
import type { GameMatchView } from '../lib/ranked/types';

export const Route = createFileRoute('/api/v2/ranked/match/$id')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        if (!isMatchId(params.id)) return notFound();
        const settings = await loadSettings(sql());
        const since = new URL(request.url).searchParams.get('since');
        const match = await holdWhileUnchanged<GameMatchView | null>({
          since: isStateKey(since) ? since : null,
          holdMs: settings.longPollS * 1000,
          read: () =>
            rankedTx(async (tx) => {
              await tick(tx);
              const m = await loadMatch(tx, params.id);
              if (!m || !m.players.some((p) => p.player_id === me.playerId)) return null;
              const season = (await rankedState(tx)).seasons.find((s) => s.id === m.match.season_id) ?? null;
              return gameMatchView(m, me.playerId, season);
            }, 'ranked match get'),
          key: (m) => (m ? stateKey(m) : null),
          signal: request.signal,
        });
        if (!match) return notFound();
        return v2(200, {
          match,
          stateKey: stateKey(match),
          pollMs: settings.longPollS > 0 ? 0 : settings.pollMs,
        });
      },
    },
  },
});
