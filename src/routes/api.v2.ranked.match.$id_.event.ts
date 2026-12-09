// Launch progress from the game:
//   POST /api/v2/ranked/match/{id}/event { type: 'joined'|'started'|'failed'|'left', detail? } → { apiVersion, match }

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, readBody } from '../server/ranked/http';
import { GAME_EVENTS, postEvent, type GameEvent } from '../server/ranked/match';
import { runMatchAction } from '../server/ranked/match-http';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/event')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await readBody(request);
        const type = body?.type as GameEvent;
        if (!GAME_EVENTS.includes(type)) return badRequest('type');
        const detail = typeof body?.detail === 'string' ? body.detail.slice(0, 200) : null;
        return runMatchAction(request, params.id, (tx, playerId) =>
          postEvent(tx, params.id, playerId, type, detail),
        );
      },
    },
  },
});
