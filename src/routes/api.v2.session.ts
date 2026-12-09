// Ranked v2 sign-in (docs/ranked-v2-game-spec.md, "Authentication"): the
// game's Steam web-API ticket, minted with identity "sanctuarydb-ranked",
// exchanged for a 6-hour bearer token. Same sessions as the mod's.
//
//   POST /api/v2/session  { ticket, buildId?, gameVersion? }
//   → { apiVersion, token, steamId, name, expiresAt }
//
// Test environments (RANKED_DEV_LOGIN=1, never production) also take
// { devSteamId, devName } instead of a ticket, so two editors on one Steam
// account can be two players.

import { createFileRoute } from '@tanstack/react-router';
import { devLoginEnabled, mintDevSession, mintSession } from '../server/mm';
import { badRequest, readBody, v2, v2Error } from '../server/ranked/http';
import { RANKED_TICKET_IDENTITY } from '../lib/ranked/types';

export const Route = createFileRoute('/api/v2/session')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await readBody(request);
        if (!body) return badRequest('body');
        if (body.devSteamId !== undefined) {
          if (!devLoginEnabled()) return v2Error(403, 'forbidden', 'Dev sign-in is off on this server.');
          if (typeof body.devSteamId !== 'string' || !/^\d{17}$/.test(body.devSteamId))
            return badRequest('devSteamId');
          const name =
            typeof body.devName === 'string' && body.devName.trim()
              ? body.devName.trim().slice(0, 32)
              : `Dev ${body.devSteamId.slice(-4)}`;
          const dev = await mintDevSession(body.devSteamId, name);
          if (!dev) return v2Error(403, 'forbidden', 'That account is banned.');
          return v2(200, {
            token: dev.token,
            steamId: dev.player.steamId,
            name: dev.player.personaName,
            expiresAt: dev.expiresAt.toISOString(),
          });
        }
        if (typeof body.ticket !== 'string') return badRequest('ticket');
        const session = await mintSession(body.ticket, RANKED_TICKET_IDENTITY);
        if (!session)
          return v2Error(403, 'forbidden', 'Steam did not vouch for this ticket, or the account is banned.');
        return v2(200, {
          token: session.token,
          steamId: session.player.steamId,
          name: session.player.personaName,
          expiresAt: session.expiresAt.toISOString(),
        });
      },
    },
  },
});
