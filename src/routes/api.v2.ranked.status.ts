// Whether ranked is open and which season: public and cheap, for the game's
// ranked menu and the site's nav.
//
//   GET /api/v2/ranked/status → { apiVersion, open, launched, season, nextSeason, inQueue }

import { createFileRoute } from '@tanstack/react-router';
import { statusView } from '../server/ranked/queue';
import { v2 } from '../server/ranked/http';
import { hasDatabase } from '../server/ranked/core';

export const Route = createFileRoute('/api/v2/ranked/status')({
  server: {
    handlers: {
      GET: async () => {
        const s = hasDatabase() ? await statusView() : null;
        // Before the cutover nothing about the seasons is public.
        if (!s?.launched)
          return v2(200, { open: false, launched: false, season: null, nextSeason: null, inQueue: 0 });
        return v2(200, { ...s });
      },
    },
  },
});
