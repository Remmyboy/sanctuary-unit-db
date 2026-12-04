// Tournament server functions (docs/tournaments-plan.md). Only server
// functions in this file: client code imports it for the RPC stubs. Each one
// validates its input here, checks who's asking, and hands off to
// tournaments.ts, which does the work in a locked transaction.

import { createServerFn } from '@tanstack/react-start';
import { sql } from './db';
import { loadSessionPlayer, requireAdmin, requireHost, requirePlayer } from './player';
import { deleteObject, storageConfigured } from './storage';
import {
  advanceStage,
  checkIn,
  createTournament,
  deleteDraft,
  directorAddPlayer,
  directorRemovePlayer,
  isTimezone,
  listTournaments,
  loadTournament,
  moveTournament,
  setHost,
  setRound,
  setSeeds,
  setStages,
  setTournamentProfile,
  signUp,
  startStage,
  tournamentIdBySlug,
  updateDetails,
  withdraw,
  type DirectorMove,
  type RoundConfig,
  type StageConfig,
  type SyncOutcome,
  type TournamentDetails,
} from './tournaments';
import { isBestOf } from '../lib/tournament/lifecycle';
import { STAGE_FORMATS, type StageFormat, type StageSettings } from '../lib/tournament/stage';
import type { EntryStatus } from '../lib/tournament/lifecycle';
import type { Json, TournamentSummary, TournamentView } from '../lib/tournament/views';

// ---- input helpers ------------------------------------------------------------

type Input = Record<string, unknown>;

const obj = (data: unknown): Input => {
  if (!data || typeof data !== 'object') throw new Error('Bad request.');
  return data as Input;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const uuid = (v: unknown, name = 'id'): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new Error(`${name} required`);
  return v;
};

const text = (v: unknown, name: string, min: number, max: number): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new Error(`${name} must be ${min}–${max} characters.`);
  return s;
};

const optionalDate = (v: unknown, name: string): Date | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(v as string);
  if (typeof v !== 'string' || Number.isNaN(d.getTime())) throw new Error(`${name} must be a date.`);
  return d;
};

const optionalInt = (v: unknown, name: string, min: number, max: number): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return v;
};

const idInput = (data: unknown): { id: string } => ({ id: uuid(obj(data).id) });

// Deletes replay objects a reset left behind, after the transaction
// committed. Best effort: a missed object is only wasted storage.
async function cleanUp(outcome: SyncOutcome | void): Promise<void> {
  if (!outcome || !storageConfigured()) return;
  await Promise.allSettled(outcome.replayKeys.map((k) => deleteObject(k)));
}

// ---- reading -------------------------------------------------------------------

export const tournamentsList = createServerFn({ method: 'POST' })
  .validator((data: unknown): { scope: 'open' | 'past' | 'mine' } => {
    const scope = obj(data).scope;
    if (scope !== 'open' && scope !== 'past' && scope !== 'mine') throw new Error('scope required');
    return { scope };
  })
  .handler(async ({ data }): Promise<TournamentSummary[]> => {
    const me = await loadSessionPlayer();
    if (data.scope === 'mine' && !me) return [];
    return listTournaments(data.scope, me);
  });

export const tournamentGet = createServerFn({ method: 'POST' })
  .validator((data: unknown): { slug: string } => {
    const slug = obj(data).slug;
    if (typeof slug !== 'string' || !/^[a-z0-9-]{1,60}$/.test(slug)) throw new Error('slug required');
    return { slug };
  })
  .handler(async ({ data }): Promise<TournamentView | null> => {
    const id = await tournamentIdBySlug(data.slug);
    if (!id) return null;
    return loadTournament(id, await loadSessionPlayer());
  });

// ---- hosts ---------------------------------------------------------------------

export const tournamentCreate = createServerFn({ method: 'POST' })
  .validator((data: unknown): { title: string } => ({ title: text(obj(data).title, 'Title', 3, 80) }))
  .handler(async ({ data }): Promise<{ id: string; slug: string }> => {
    const me = await requireHost();
    return createTournament(me, data.title);
  });

const detailsInput = (data: unknown): { id: string; details: TournamentDetails } => {
  const d = obj(data);
  const streamUrl = typeof d.streamUrl === 'string' && d.streamUrl.trim() !== '' ? d.streamUrl.trim() : null;
  if (streamUrl !== null && (!/^https:\/\/\S+$/.test(streamUrl) || streamUrl.length > 300)) {
    throw new Error('The stream link must be an https:// address.');
  }
  const description = (d.description ?? null) as Json | null;
  if (description !== null && JSON.stringify(description).length > 100_000) {
    throw new Error('The description is too long.');
  }
  const checkinEnabled = d.checkinEnabled === true;
  const checkinOpensAt = optionalDate(d.checkinOpensAt, 'Check-in opening');
  const checkinClosesAt = optionalDate(d.checkinClosesAt, 'Check-in closing');
  if (checkinEnabled && (!checkinOpensAt || !checkinClosesAt || checkinClosesAt <= checkinOpensAt)) {
    throw new Error('Check-in needs an opening time and a later closing time.');
  }
  return {
    id: uuid(d.id),
    details: {
      title: text(d.title, 'Title', 3, 80),
      description,
      streamUrl,
      startsAt: optionalDate(d.startsAt, 'Start time'),
      signupCap: optionalInt(d.signupCap, 'The player cap', 2, 1024) ?? null,
      checkinEnabled,
      checkinOpensAt,
      checkinClosesAt,
    },
  };
};

export const tournamentUpdate = createServerFn({ method: 'POST' })
  .validator(detailsInput)
  .handler(async ({ data }): Promise<void> => {
    await updateDetails(await requirePlayer(), data.id, data.details);
  });

const settingsInput = (format: StageFormat, v: unknown): StageSettings => {
  const s = (v && typeof v === 'object' ? v : {}) as Input;
  const settings: StageSettings = {};
  const bestOf = s.bestOf ?? 1;
  if (!isBestOf(bestOf)) throw new Error('Best-of must be 1, 3, 5, 7 or 9.');
  settings.bestOf = bestOf;
  const advance = optionalInt(s.advance, 'Players advancing', 1, 512);
  if (advance !== undefined) settings.advance = advance;
  if (format === 'single') settings.thirdPlaceMatch = s.thirdPlaceMatch === true;
  if (format === 'double') settings.grandFinalReset = s.grandFinalReset !== false;
  if (format === 'round_robin') settings.groups = optionalInt(s.groups, 'Groups', 1, 32) ?? 1;
  if (format === 'swiss') {
    const rounds = optionalInt(s.swissRounds, 'Swiss rounds', 1, 15);
    if (rounds !== undefined) settings.swissRounds = rounds;
  }
  return settings;
};

export const tournamentSetStages = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: string; stages: StageConfig[] } => {
    const d = obj(data);
    if (!Array.isArray(d.stages)) throw new Error('stages required');
    const stages = d.stages.map((raw: unknown): StageConfig => {
      const s = obj(raw);
      if (!STAGE_FORMATS.includes(s.format as StageFormat)) throw new Error('Unknown format.');
      const format = s.format as StageFormat;
      return { format, settings: settingsInput(format, s.settings) };
    });
    return { id: uuid(d.id), stages };
  })
  .handler(async ({ data }): Promise<void> => {
    await setStages(await requirePlayer(), data.id, data.stages);
  });

const SIDES = ['winners', 'losers', 'grand-final', 'third-place', 'main'];

export const tournamentSetRound = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: string; stageId: string; round: RoundConfig } => {
    const d = obj(data);
    const r = obj(d.round);
    if (typeof r.side !== 'string' || !SIDES.includes(r.side)) throw new Error('side required');
    const round = optionalInt(r.round, 'Round', 1, 64);
    if (round === undefined) throw new Error('round required');
    if (!isBestOf(r.bestOf)) throw new Error('Best-of must be 1, 3, 5, 7 or 9.');
    if (!Array.isArray(r.maps)) throw new Error('maps required');
    const maps = r.maps.map((raw: unknown) => {
      const m = obj(raw);
      const official =
        typeof m.officialMap === 'string' && m.officialMap.trim() !== '' ? m.officialMap.trim() : null;
      if (official !== null && official.length > 80) throw new Error('Map names are at most 80 characters.');
      const version = m.mapVersionId == null ? null : uuid(m.mapVersionId, 'mapVersionId');
      return { officialMap: official, mapVersionId: version };
    });
    return {
      id: uuid(d.id),
      stageId: uuid(d.stageId, 'stageId'),
      round: { side: r.side, round, bestOf: r.bestOf, deadline: optionalDate(r.deadline, 'Deadline'), maps },
    };
  })
  .handler(async ({ data }): Promise<void> => {
    await setRound(await requirePlayer(), data.id, data.stageId, data.round);
  });

const MOVES: DirectorMove[] = [
  'open-signups',
  'back-to-draft',
  'open-checkin',
  'close-signups',
  'reopen-signups',
  'cancel',
];

export const tournamentMove = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: string; move: DirectorMove } => {
    const d = obj(data);
    if (!MOVES.includes(d.move as DirectorMove)) throw new Error('move required');
    return { id: uuid(d.id), move: d.move as DirectorMove };
  })
  .handler(async ({ data }): Promise<void> => {
    await moveTournament(await requirePlayer(), data.id, data.move);
  });

export const tournamentDelete = createServerFn({ method: 'POST' })
  .validator(idInput)
  .handler(async ({ data }): Promise<void> => {
    await deleteDraft(await requirePlayer(), data.id);
  });

export const tournamentSetSeeds = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: string; order: string[] } => {
    const d = obj(data);
    if (!Array.isArray(d.order) || d.order.length > 1024) throw new Error('order required');
    const order = d.order.map((p) => uuid(p, 'player'));
    if (new Set(order).size !== order.length) throw new Error('A player is listed twice.');
    return { id: uuid(d.id), order };
  })
  .handler(async ({ data }): Promise<void> => {
    await setSeeds(await requirePlayer(), data.id, data.order);
  });

export const tournamentStartStage = createServerFn({ method: 'POST' })
  .validator(idInput)
  .handler(async ({ data }): Promise<void> => {
    await cleanUp(await startStage(await requirePlayer(), data.id));
  });

export const tournamentAdvance = createServerFn({ method: 'POST' })
  .validator(idInput)
  .handler(async ({ data }): Promise<void> => {
    await advanceStage(await requirePlayer(), data.id);
  });

// The director adds a player by their Steam ID; they must have signed in to
// the site at least once.
export const tournamentAddPlayer = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: string; steamId: string } => {
    const d = obj(data);
    if (typeof d.steamId !== 'string' || !/^\d{17}$/.test(d.steamId))
      throw new Error('A 17-digit Steam ID is required.');
    return { id: uuid(d.id), steamId: d.steamId };
  })
  .handler(async ({ data }): Promise<void> => {
    const me = await requirePlayer();
    const [p] = await sql()<{ id: string }[]>`select id from players where steam_id = ${data.steamId}`;
    if (!p) throw new Error("That player hasn't signed in to the site yet.");
    await directorAddPlayer(me, data.id, p.id);
  });

export const tournamentRemovePlayer = createServerFn({ method: 'POST' })
  .validator((data: unknown): { id: string; playerId: string } => {
    const d = obj(data);
    return { id: uuid(d.id), playerId: uuid(d.playerId, 'playerId') };
  })
  .handler(async ({ data }): Promise<void> => {
    await cleanUp(await directorRemovePlayer(await requirePlayer(), data.id, data.playerId));
  });

// ---- players -------------------------------------------------------------------

export const tournamentSignUp = createServerFn({ method: 'POST' })
  .validator(idInput)
  .handler(async ({ data }): Promise<EntryStatus> => signUp(await requirePlayer(), data.id));

export const tournamentWithdraw = createServerFn({ method: 'POST' })
  .validator(idInput)
  .handler(async ({ data }): Promise<void> => {
    await withdraw(await requirePlayer(), data.id);
  });

export const tournamentCheckIn = createServerFn({ method: 'POST' })
  .validator(idInput)
  .handler(async ({ data }): Promise<void> => {
    await checkIn(await requirePlayer(), data.id);
  });

// Discord handle and timezone: required to sign up, asked once.
export const tournamentProfile = createServerFn({ method: 'POST' })
  .validator((data: unknown): { discordHandle: string; timezone: string } => {
    const d = obj(data);
    const discordHandle = text(d.discordHandle, 'Discord handle', 2, 40);
    const timezone = text(d.timezone, 'Timezone', 1, 64);
    if (!isTimezone(timezone)) throw new Error("That isn't a timezone we know.");
    return { discordHandle, timezone };
  })
  .handler(async ({ data }): Promise<void> => {
    await setTournamentProfile(await requirePlayer(), data.discordHandle, data.timezone);
  });

// ---- admin ---------------------------------------------------------------------

export const adminSetHost = createServerFn({ method: 'POST' })
  .validator((data: unknown): { playerId: string; isHost: boolean } => {
    const d = obj(data);
    if (typeof d.isHost !== 'boolean') throw new Error('isHost required');
    return { playerId: uuid(d.playerId, 'playerId'), isHost: d.isHost };
  })
  .handler(async ({ data }): Promise<void> => {
    await requireAdmin();
    await setHost(data.playerId, data.isHost);
  });
