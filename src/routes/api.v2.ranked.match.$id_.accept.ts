// The accept check: POST /api/v2/ranked/match/{id}/accept { accept: boolean } → { apiVersion, match }

import { createFileRoute } from '@tanstack/react-router';
import { badRequest, readBody } from '../server/ranked/http';
import { accept } from '../server/ranked/match';
import { runMatchAction } from '../server/ranked/match-http';

export const Route = createFileRoute('/api/v2/ranked/match/$id_/accept')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const body = await readBody(request);
        if (!body || typeof body.accept !== 'boolean') return badRequest('accept');
        const yes = body.accept;
        return runMatchAction(request, params.id, (tx, playerId) => accept(tx, params.id, playerId, yes));
      },
    },
  },
});
