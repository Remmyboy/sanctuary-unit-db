// Confirms a ranked replay upload landed whole:
//   POST /api/v2/ranked/match/{id}/replay/done → { apiVersion, ok: true }

import { createFileRoute } from '@tanstack/react-router';
import { storageConfigured } from '../server/storage';
import { gamePlayer, isMatchId, notFound, v2, v2Error } from '../server/ranked/http';
import { completeRankedReplay } from '../server/ranked/uploads';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/replay_/done')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        if (!isMatchId(params.id)) return notFound();
        if (!storageConfigured())
          return v2Error(503, 'unavailable', 'Replay storage is not set up.', { retryAfterS: 3600 });
        const done = await completeRankedReplay(params.id, me.playerId);
        if (done.kind === 'none')
          return v2Error(404, 'not_found', 'No replay upload of yours is waiting for this match.');
        if (done.kind === 'mismatch')
          return v2Error(409, 'wrong_phase', `Upload incomplete — ${done.message} Start again.`);
        return v2(200, { ok: true });
      },
    },
  },
});
