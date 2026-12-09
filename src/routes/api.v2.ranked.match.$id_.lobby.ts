// The host's Steam lobby: POST /api/v2/ranked/match/{id}/lobby { lobbyId } → { apiVersion, match }

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, readBody } from '../server/ranked/http';
import { postLobby } from '../server/ranked/match';
import { runMatchAction } from '../server/ranked/match-http';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/lobby')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await readBody(request);
        const lobbyId = body?.lobbyId;
        if (typeof lobbyId !== 'string' || !/^\d{1,20}$/.test(lobbyId)) return badRequest('lobbyId');
        return runMatchAction(request, params.id, (tx, playerId) =>
          postLobby(tx, params.id, playerId, lobbyId),
        );
      },
    },
  },
});
