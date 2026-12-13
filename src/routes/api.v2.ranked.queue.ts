// The in-game ranked queue: join, leave, and the poll that is also the
// heartbeat (and runs the sweep and the matchmaker). A poll that sends back
// the last answer's stateKey as `since` is held open until something changes
// (src/server/ranked/long-poll.ts).
//
//   POST /api/v2/ranked/queue
//     { action: 'join', faction, buildId, region? } | { action: 'leave' } | { action: 'poll', since? }
//   → { apiVersion, state, queue, match, lockout, stateKey, pollMs }

import { createFileRoute } from '@tanstack/react-router';
import { queueAction, type QueueError } from '../server/ranked/queue';
import { loadSettings } from '../server/ranked/core';
import { sql } from '../server/db';
import { holdWhileUnchanged, isStateKey, stateKey } from '../server/ranked/long-poll';
import type { QueueStateView } from '../lib/ranked/types';
import { devLoginEnabled } from '../server/mm';
import { badRequest, gamePlayer, posInt, readBody, v2, v2Error } from '../server/ranked/http';
import { isQueueFaction } from '../lib/ranked/types';

const ACTIONS = ['join', 'leave', 'poll'] as const;
type Action = (typeof ACTIONS)[number];

// The queue size moves all the time and isn't worth waking a held poll for.
const queueKey = (out: QueueStateView | QueueError) =>
  'error' in out ? null : stateKey({ ...out, queue: out.queue && { ...out.queue, inQueue: 0 } });

export const Route = createFileRoute('/api/v2/ranked/queue')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const me = await gamePlayer(request);
        if (me instanceof Response) return me;
        const body = await readBody(request);
        if (!body) return badRequest('body');
        const action = body.action as Action;
        if (!ACTIONS.includes(action)) return badRequest('action');

        let join = null;
        if (action === 'join') {
          if (!isQueueFaction(body.faction)) return badRequest('faction');
          // 0 is an editor build: only test servers take it.
          const editor = body.buildId === 0 && devLoginEnabled();
          if (!editor && !posInt(body.buildId)) return badRequest('buildId');
          const region =
            typeof body.region === 'string' && /^[a-z0-9-]{1,16}$/i.test(body.region)
              ? body.region.toLowerCase()
              : null;
          join = { faction: body.faction, buildId: body.buildId as number, region };
        }

        const settings = await loadSettings(sql());
        const since = action === 'poll' && isStateKey(body.since) ? body.since : null;
        const out = await holdWhileUnchanged({
          since,
          holdMs: settings.longPollS * 1000,
          read: () => queueAction(me.playerId, action, join),
          key: queueKey,
          signal: request.signal,
        });
        if (!('error' in out)) {
          const pollMs = settings.longPollS > 0 ? 0 : settings.pollMs;
          return v2(200, { ...out, stateKey: queueKey(out), pollMs });
        }
        switch (out.error) {
          case 'ranked_not_open':
            return v2Error(403, out.error, 'No ranked season is running.', { opensAt: out.opensAt });
          case 'forbidden':
            return v2Error(403, out.error, out.message);
          case 'locked_out':
            return v2Error(409, out.error, 'Queue locked after repeated dodges.', { lockout: out.lockout });
          case 'build_too_old':
            return v2Error(409, out.error, 'Update the game to play ranked.', { minBuild: out.minBuild });
          case 'in_match':
            return v2Error(409, out.error, 'Finish your current match first.', { matchId: out.matchId });
        }
      },
    },
  },
});
