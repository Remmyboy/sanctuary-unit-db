// Tournaments, server side (docs/tournaments-plan.md). Everything that writes
// runs in one transaction with the tournament's row locked, so two directors'
// clicks (or a player's signup racing the cap) can't interleave.
//
// Server only: imported by tournament-fns.ts handlers, never by client code.

import { sql, transaction, type Tx } from './db';
import type postgres from 'postgres';
import {
  canDelete,
  canMoveTo,
  closeCheckin,
  defaultSeeding,
  directorCanEditEntries,
  isBestOf,
  playersCanSignUp,
  signupsOpen,
  promotions,
  scoreSeries,
  signupStatus,
  slugify,
  type Entry,
  type EntryStatus,
  type TournamentStatus,
} from '../lib/tournament/lifecycle';
import { advanceFromGroups } from '../lib/tournament/advance';
import { cleanDoc } from '../lib/tournament/rich-doc';
import { placeLabels, tournamentPlacements } from '../lib/tournament/results';
import type { Placement } from '../lib/tournament/types';
import {
  DECIDED_STATES,
  stagePlacements,
  stageProblem,
  stageRounds,
  stageStandings,
  stageTables,
  syncStage,
  type MatchState,
  type StageFormat,
  type StageMatch,
  type StageSettings,
} from '../lib/tournament/stage';
import type {
  EntryView,
  Json,
  MatchView,
  PlacementView,
  PlayerRef,
  RoundView,
  StageView,
  TournamentHistoryRow,
  TournamentSummary,
  TournamentView,
} from '../lib/tournament/views';
import type { Me } from '../lib/ladder-types';

// ---- rows ---------------------------------------------------------------------

export interface TournamentRow {
  id: string;
  slug: string;
  host_id: string;
  title: string;
  status: TournamentStatus;
  description: Json | null;
  banner_key: string | null;
  stream_url: string | null;
  starts_at: Date | null;
  signup_cap: number | null;
  signups_close_at: Date | null;
  checkin_enabled: boolean;
  checkin_opens_at: Date | null;
  checkin_closes_at: Date | null;
  finished_at: Date | null;
}

interface StageRow {
  id: string;
  stage_no: number;
  format: StageFormat;
  settings: StageSettings;
  status: StageView['status'];
  seeds: string[] | null;
}

export interface MatchRow {
  id: string;
  stage_id: string;
  key: string;
  side: string;
  round: number;
  ord: number;
  group_no: number | null;
  player_a: string | null;
  player_b: string | null;
  state: MatchState;
  winner_id: string | null;
  a_games: number;
  b_games: number;
  decided_by: 'players' | 'auto' | 'director' | null;
  reported_by: string | null;
  reported_at: Date | null;
  final_at: Date | null;
  scheduled_at: Date | null;
  extended_to: Date | null;
}

interface EntryRow {
  player_id: string;
  status: EntryStatus;
  signed_up_at: Date;
  checked_in_at: Date | null;
  seed: number | null;
}

const toStageMatch = (m: MatchRow): StageMatch => ({
  key: m.key,
  side: m.side,
  round: m.round,
  order: m.ord,
  group: m.group_no,
  a: m.player_a,
  b: m.player_b,
  state: m.state,
  winner: m.winner_id,
  aGames: m.a_games,
  bGames: m.b_games,
});

const toEntry = (e: EntryRow): Entry => ({
  player: e.player_id,
  status: e.status,
  signedUpAt: e.signed_up_at.getTime(),
  checkedIn: e.checked_in_at !== null,
});

export const isDirector = (
  me: Pick<Me, 'playerId' | 'isAdmin'> | null,
  t: Pick<TournamentRow, 'host_id'>,
): boolean => !!me && (me.isAdmin || me.playerId === t.host_id);

// ---- locking and the clock -----------------------------------------------------

async function lockTournament(tx: Tx, id: string): Promise<TournamentRow> {
  const rows = await tx<TournamentRow[]>`select * from tournaments where id = ${id} for update`;
  if (!rows[0]) throw new Error('No such tournament.');
  return rows[0];
}

async function setStatus(tx: Tx, t: TournamentRow, to: TournamentStatus): Promise<void> {
  await tx`
    update tournaments set status = ${to}, updated_at = now(),
      finished_at = case when ${to} = 'finished' then now() else finished_at end,
      cancelled_at = case when ${to} = 'cancelled' then now() else cancelled_at end
    where id = ${t.id}`;
  t.status = to;
}

async function loadEntries(tx: Tx, tournamentId: string): Promise<EntryRow[]> {
  return tx<EntryRow[]>`
    select player_id, status, signed_up_at, checked_in_at, seed
    from tournament_entries where tournament_id = ${tournamentId}`;
}

// Fills the seed column for the registered players, by overall rating
// (games-weighted across every mode, as the profile shows it).
async function seedByRating(tx: Tx, tournamentId: string): Promise<void> {
  const rows = await tx<{ player_id: string; signed_up_at: Date; rating: number | null }[]>`
    select e.player_id, e.signed_up_at,
           (select round(sum(pr.rating * pr.games_played)::numeric / nullif(sum(pr.games_played), 0))::int
              from player_ratings pr where pr.player_id = e.player_id) as rating
    from tournament_entries e
    where e.tournament_id = ${tournamentId} and e.status = 'registered'`;
  const order = defaultSeeding(
    rows.map((r) => ({ player: r.player_id, rating: r.rating, signedUpAt: r.signed_up_at.getTime() })),
  );
  await tx`update tournament_entries set seed = null where tournament_id = ${tournamentId}`;
  for (const [i, player] of order.entries()) {
    await tx`update tournament_entries set seed = ${i + 1} where tournament_id = ${tournamentId} and player_id = ${player}`;
  }
}

async function enterSeeding(tx: Tx, t: TournamentRow): Promise<void> {
  await setStatus(tx, t, 'seeding');
  await seedByRating(tx, t.id);
}

async function finishCheckin(tx: Tx, t: TournamentRow): Promise<void> {
  const entries = (await loadEntries(tx, t.id)).map(toEntry);
  const { dropped, promoted } = closeCheckin(entries, t.signup_cap);
  for (const p of dropped) {
    await tx`update tournament_entries set status = 'dropped' where tournament_id = ${t.id} and player_id = ${p}`;
  }
  for (const p of promoted) {
    await tx`update tournament_entries set status = 'registered' where tournament_id = ${t.id} and player_id = ${p}`;
  }
  await enterSeeding(tx, t);
}

// A report the opponent hasn't answered stands after this long.
export const AUTO_CONFIRM_MS = 24 * 60 * 60 * 1000;

// Time-driven moves, applied lazily whenever a tournament is touched: check-in
// opens and closes on the times the director set, and reports nobody answered
// are accepted.
async function tick(tx: Tx, t: TournamentRow, now = new Date()): Promise<void> {
  if (t.checkin_enabled && t.checkin_opens_at && t.checkin_closes_at) {
    if (t.status === 'signups' && now >= t.checkin_opens_at) await setStatus(tx, t, 'checkin');
    if (t.status === 'checkin' && now >= t.checkin_closes_at) await finishCheckin(tx, t);
  }
  if (t.status === 'active') await autoConfirm(tx, t, now);
}

async function autoConfirm(tx: Tx, t: TournamentRow, now: Date): Promise<void> {
  const due = await tx<{ id: string }[]>`
    select m.id from tournament_matches m join tournament_stages s on s.id = m.stage_id
    where s.tournament_id = ${t.id} and m.state = 'reported'
      and m.reported_at <= ${new Date(now.getTime() - AUTO_CONFIRM_MS)}
    order by m.reported_at`;
  for (const { id } of due) {
    // An earlier confirmation's re-sync can reset a later report.
    const [still] = await tx<{ state: MatchState }[]>`select state from tournament_matches where id = ${id}`;
    if (still?.state !== 'reported') continue;
    // Replays of anything that re-sync reset are left in R2: rare, and
    // harmless (nothing points at them).
    await finalizeMatch(tx, t, id, 'auto');
  }
}

// Runs `fn` with the tournament locked and its clock caught up.
export function withTournament<T>(id: string, fn: (tx: Tx, t: TournamentRow) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    const t = await lockTournament(tx, id);
    await tick(tx, t);
    return fn(tx, t);
  }, 'tournament');
}

// Readers call this first: a separate short write only when a clock move is
// actually due, so plain page views don't take the lock.
export async function catchUpClock(id: string): Promise<void> {
  const rows = await sql()<{ due: boolean }[]>`
    select (checkin_enabled and (
              (status = 'signups' and now() >= checkin_opens_at) or
              (status = 'checkin' and now() >= checkin_closes_at)))
        or (status = 'active' and exists (
              select 1 from tournament_matches m join tournament_stages s on s.id = m.stage_id
              where s.tournament_id = t.id and m.state = 'reported'
                and m.reported_at <= ${new Date(Date.now() - AUTO_CONFIRM_MS)})) as due
    from tournaments t where id = ${id}`;
  if (rows[0]?.due) await withTournament(id, async () => {});
}

// ---- stage sync ------------------------------------------------------------------

// Reverses and clears everything a match row held for players who are no
// longer in it: rated games, the report, proposals and the agreed time.
// Returns the replay objects to delete once the transaction commits.
export async function clearMatch(tx: Tx, matchId: string): Promise<string[]> {
  const games = await tx<{ game_no: number; replay_key: string | null }[]>`
    select game_no, replay_key from tournament_games where match_id = ${matchId}`;
  for (const g of games) await tx`select revert_tournament_game(${matchId}, ${g.game_no})`;
  await tx`delete from tournament_games where match_id = ${matchId}`;
  await tx`delete from tournament_proposals where match_id = ${matchId}`;
  await tx`
    update tournament_matches set winner_id = null, a_games = 0, b_games = 0, decided_by = null,
      reported_by = null, reported_at = null, final_at = null, scheduled_at = null, extended_to = null,
      updated_at = now()
    where id = ${matchId}`;
  return games.flatMap((g) => (g.replay_key ? [g.replay_key] : []));
}

const removedPlayers = async (tx: Tx, tournamentId: string): Promise<Set<string>> =>
  new Set(
    (
      await tx<{ player_id: string }[]>`
        select player_id from tournament_entries where tournament_id = ${tournamentId} and status = 'removed'`
    ).map((r) => r.player_id),
  );

export interface SyncOutcome {
  reset: string[]; // match keys whose results were cleared
  replayKeys: string[]; // R2 objects to delete after commit
  complete: boolean;
}

// Brings a stage's stored match rows in line with the engine.
export async function syncStageRows(tx: Tx, t: TournamentRow, stageId: string): Promise<SyncOutcome> {
  const [stage] = await tx<StageRow[]>`select * from tournament_stages where id = ${stageId}`;
  if (!stage?.seeds) throw new Error('This stage has not started.');
  const stored = await tx<MatchRow[]>`select * from tournament_matches where stage_id = ${stageId}`;
  const byKey = new Map(stored.map((m) => [m.key, m]));
  const sync = syncStage(
    stage.format,
    stage.settings,
    stage.seeds,
    stored.map(toStageMatch),
    await removedPlayers(tx, t.id),
  );

  const replayKeys: string[] = [];
  for (const key of sync.reset) {
    const old = byKey.get(key);
    if (old) replayKeys.push(...(await clearMatch(tx, old.id)));
  }

  for (const m of sync.rows) {
    const old = byKey.get(m.key);
    const unchanged =
      old &&
      !sync.reset.includes(m.key) &&
      old.player_a === m.a &&
      old.player_b === m.b &&
      old.state === m.state &&
      old.winner_id === m.winner &&
      old.a_games === m.aGames &&
      old.b_games === m.bGames;
    if (unchanged) continue;
    await tx`
      insert into tournament_matches
        (stage_id, key, side, round, ord, group_no, player_a, player_b, state, winner_id, a_games, b_games,
         final_at, updated_at)
      values
        (${stageId}, ${m.key}, ${m.side}, ${m.round}, ${m.order}, ${m.group}, ${m.a}, ${m.b}, ${m.state},
         ${m.winner}, ${m.aGames}, ${m.bGames},
         ${DECIDED_STATES.includes(m.state) ? new Date() : null}, now())
      on conflict (stage_id, key) do update set
        player_a = excluded.player_a, player_b = excluded.player_b, state = excluded.state,
        winner_id = excluded.winner_id, a_games = excluded.a_games, b_games = excluded.b_games,
        final_at = coalesce(tournament_matches.final_at, excluded.final_at), updated_at = now()`;
  }

  // Stage and tournament completion follow the matches, both ways: an
  // override can reopen a stage the director thought was done.
  await tx`
    update tournament_stages set status = ${sync.complete ? 'complete' : 'active'},
      completed_at = ${sync.complete ? new Date() : null}
    where id = ${stageId} and status in ('active', 'complete')`;
  const [{ last }] = await tx<{ last: boolean }[]>`
    select ${stage.stage_no} = max(stage_no) as last from tournament_stages where tournament_id = ${t.id}`;
  if (last && sync.complete && t.status === 'active') await setStatus(tx, t, 'finished');
  if (!sync.complete && t.status === 'finished') await setStatus(tx, t, 'active');

  return { reset: sync.reset, replayKeys, complete: sync.complete };
}

// Re-syncs every running stage: after a player is removed mid-tournament.
async function syncAllStages(tx: Tx, t: TournamentRow): Promise<SyncOutcome> {
  const stages = await tx<{ id: string }[]>`
    select id from tournament_stages where tournament_id = ${t.id} and status in ('active', 'complete')
    order by stage_no`;
  const out: SyncOutcome = { reset: [], replayKeys: [], complete: true };
  for (const s of stages) {
    const r = await syncStageRows(tx, t, s.id);
    out.reset.push(...r.reset);
    out.replayKeys.push(...r.replayKeys);
    out.complete &&= r.complete;
  }
  return out;
}

// ---- results ----------------------------------------------------------------------

// A round's best-of: as the director set it, else the stage default.
export async function roundBestOf(tx: Tx | postgres.Sql, stageId: string, side: string, round: number) {
  const [r] = await tx<{ best_of: number }[]>`
    select best_of from tournament_rounds where stage_id = ${stageId} and side = ${side} and round = ${round}`;
  if (r) return r.best_of;
  const [s] = await tx<
    { settings: StageSettings }[]
  >`select settings from tournament_stages where id = ${stageId}`;
  return s?.settings.bestOf ?? 1;
}

// Makes a match's reported games its result: the score worked out from the
// games, every game rated, and the stage re-synced (which opens the matches
// waiting on this one).
export async function finalizeMatch(
  tx: Tx,
  t: TournamentRow,
  matchId: string,
  decidedBy: 'players' | 'auto' | 'director',
): Promise<SyncOutcome> {
  const [m] = await tx<MatchRow[]>`select * from tournament_matches where id = ${matchId}`;
  if (!m?.player_a || !m.player_b) throw new Error('This match has no result to confirm.');
  const games = await tx<{ game_no: number; winner_id: string }[]>`
    select game_no, winner_id from tournament_games where match_id = ${matchId} order by game_no`;
  const bestOf = await roundBestOf(tx, m.stage_id, m.side, m.round);
  const score = scoreSeries(
    bestOf,
    m.player_a,
    m.player_b,
    games.map((g) => g.winner_id),
  );
  if ('error' in score) throw new Error(score.error);
  await tx`
    update tournament_matches set state = 'final', winner_id = ${score.winner}, a_games = ${score.aGames},
      b_games = ${score.bGames}, decided_by = ${decidedBy}, final_at = now(), updated_at = now()
    where id = ${matchId}`;
  for (const g of games) await tx`select apply_tournament_game(${matchId}, ${g.game_no})`;
  return syncStageRows(tx, t, m.stage_id);
}

// ---- creating and editing --------------------------------------------------------

export interface TournamentDetails {
  title: string;
  description: Json | null;
  streamUrl: string | null;
  startsAt: Date | null;
  signupCap: number | null;
  signupsCloseAt: Date | null;
  checkinEnabled: boolean;
  checkinOpensAt: Date | null;
  checkinClosesAt: Date | null;
}

export interface StageConfig {
  format: StageFormat;
  settings: StageSettings;
}

async function uniqueSlug(tx: Tx, title: string): Promise<string> {
  const base = slugify(title);
  const taken = new Set(
    (await tx<{ slug: string }[]>`select slug from tournaments where slug like ${`${base}%`}`).map(
      (r) => r.slug,
    ),
  );
  // 'maps' is the map library's address, not a tournament's.
  if (base === 'maps') taken.add(base);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export async function createTournament(me: Me, title: string): Promise<{ id: string; slug: string }> {
  return transaction(async (tx) => {
    const slug = await uniqueSlug(tx, title);
    const [row] = await tx<{ id: string }[]>`
      insert into tournaments (slug, host_id, title) values (${slug}, ${me.playerId}, ${title}) returning id`;
    // Every tournament starts with one stage: single elimination, best of 1.
    await tx`
      insert into tournament_stages (tournament_id, stage_no, format, settings)
      values (${row.id}, 1, 'single', ${tx.json({ bestOf: 1 })})`;
    return { id: row.id, slug };
  });
}

const requireDirectorOf = (me: Me, t: TournamentRow): void => {
  if (!isDirector(me, t)) throw new Error('Only the tournament director can do that.');
};

export async function updateDetails(me: Me, id: string, d: TournamentDetails): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    if (t.status === 'finished' || t.status === 'cancelled') throw new Error('This tournament is closed.');
    // Only the allowlisted document shape is ever stored (lib/tournament/rich-doc.ts).
    const description = cleanDoc(d.description);
    if (
      d.signupCap !== null &&
      t.signup_cap !== d.signupCap &&
      !['draft', 'signups', 'checkin'].includes(t.status)
    ) {
      throw new Error('The cap can only change while signups are open.');
    }
    await tx`
      update tournaments set title = ${d.title}, description = ${description === null ? null : tx.json(description as never)},
        stream_url = ${d.streamUrl}, starts_at = ${d.startsAt}, signup_cap = ${d.signupCap},
        signups_close_at = ${d.signupsCloseAt}, checkin_enabled = ${d.checkinEnabled}, checkin_opens_at = ${d.checkinOpensAt},
        checkin_closes_at = ${d.checkinClosesAt}, updated_at = now()
      where id = ${id}`;
    // Raising the cap frees places for the waitlist.
    if (t.status === 'signups' || t.status === 'checkin')
      await promoteWaitlist(tx, { ...t, signup_cap: d.signupCap });
  });
}

// Replaces the stage plan. Only before the tournament starts.
export async function setStages(me: Me, id: string, stages: StageConfig[]): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    if (!['draft', 'signups', 'checkin', 'seeding'].includes(t.status)) {
      throw new Error('Stages can only change before the tournament starts.');
    }
    if (stages.length < 1 || stages.length > 4) throw new Error('A tournament has 1 to 4 stages.');
    const existing = await tx<{ id: string; stage_no: number; format: string; settings: StageSettings }[]>`
      select id, stage_no, format, settings from tournament_stages where tournament_id = ${id} order by stage_no`;
    for (const [i, s] of stages.entries()) {
      const old = existing[i];
      if (old) {
        // A changed format invalidates that stage's round setup.
        if (old.format !== s.format) await tx`delete from tournament_rounds where stage_id = ${old.id}`;
        await tx`update tournament_stages set format = ${s.format}, settings = ${tx.json(s.settings as never)} where id = ${old.id}`;
      } else {
        await tx`
          insert into tournament_stages (tournament_id, stage_no, format, settings)
          values (${id}, ${i + 1}, ${s.format}, ${tx.json(s.settings as never)})`;
      }
    }
    await tx`delete from tournament_stages where tournament_id = ${id} and stage_no > ${stages.length}`;
  });
}

export interface RoundConfig {
  side: string;
  round: number;
  bestOf: number;
  deadline: Date | null;
  maps: { officialMap: string | null; mapVersionId: string | null }[]; // one per game, in order
}

// Sets one round's best-of, deadline and maps. Deadlines can change at any
// time; best-of and maps only before the stage starts.
export async function setRound(me: Me, id: string, stageId: string, r: RoundConfig): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    const [stage] = await tx<StageRow[]>`
      select * from tournament_stages where id = ${stageId} and tournament_id = ${id}`;
    if (!stage) throw new Error('No such stage.');
    if (!isBestOf(r.bestOf)) throw new Error('Best-of must be 1, 3, 5, 7 or 9.');
    if (r.maps.length !== r.bestOf)
      throw new Error(`A best of ${r.bestOf} needs ${r.bestOf} maps, one per game.`);
    for (const m of r.maps) {
      if ((m.officialMap === null) === (m.mapVersionId === null))
        throw new Error('Each game needs exactly one map.');
    }
    const versionIds = [...new Set(r.maps.flatMap((m) => (m.mapVersionId ? [m.mapVersionId] : [])))];
    if (versionIds.length) {
      const ok = await tx<{ id: string }[]>`
        select v.id from tournament_map_versions v join tournament_maps m on m.id = v.map_id
        where v.id in ${tx(versionIds)} and v.status = 'ready' and not m.hidden`;
      if (ok.length !== versionIds.length)
        throw new Error('A chosen library map is hidden or no longer available.');
    }
    const started = stage.status === 'active' || stage.status === 'complete';
    if (started) {
      const [old] = await tx<{ best_of: number }[]>`
        select best_of from tournament_rounds where stage_id = ${stageId} and side = ${r.side} and round = ${r.round}`;
      if (!old || old.best_of !== r.bestOf)
        throw new Error('Only the deadline can change once a stage has started.');
      await tx`
        update tournament_rounds set deadline = ${r.deadline}
        where stage_id = ${stageId} and side = ${r.side} and round = ${r.round}`;
      return;
    }
    await tx`
      insert into tournament_rounds (stage_id, side, round, best_of, deadline)
      values (${stageId}, ${r.side}, ${r.round}, ${r.bestOf}, ${r.deadline})
      on conflict (stage_id, side, round) do update set best_of = excluded.best_of, deadline = excluded.deadline`;
    await tx`delete from tournament_round_maps where stage_id = ${stageId} and side = ${r.side} and round = ${r.round}`;
    for (const [i, m] of r.maps.entries()) {
      await tx`
        insert into tournament_round_maps (stage_id, side, round, game_no, official_map, map_version_id)
        values (${stageId}, ${r.side}, ${r.round}, ${i + 1}, ${m.officialMap}, ${m.mapVersionId})`;
    }
  });
}

// ---- status moves ---------------------------------------------------------------

export type DirectorMove =
  'open-signups' | 'back-to-draft' | 'open-checkin' | 'close-signups' | 'reopen-signups' | 'cancel';

export async function moveTournament(me: Me, id: string, move: DirectorMove): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    const target: Record<DirectorMove, TournamentStatus> = {
      'open-signups': 'signups',
      'back-to-draft': 'draft',
      'open-checkin': 'checkin',
      'close-signups': 'seeding',
      'reopen-signups': 'signups',
      cancel: 'cancelled',
    };
    const to = target[move];
    if (!canMoveTo(t.status, to)) throw new Error(`Can't go from ${t.status} to ${to}.`);
    if (move === 'back-to-draft') {
      const [{ n }] = await tx<{ n: number }[]>`
        select count(*)::int as n from tournament_entries where tournament_id = ${id}`;
      if (n > 0) throw new Error('Players have already signed up: cancel it instead.');
    }
    if (move === 'open-checkin' && !t.checkin_enabled)
      throw new Error('Check-in is turned off for this tournament.');
    if (to === 'seeding') {
      // Closing early from check-in still drops the no-shows.
      if (t.status === 'checkin') await finishCheckin(tx, t);
      else await enterSeeding(tx, t);
      return;
    }
    if (to === 'signups' && t.status === 'seeding') {
      await tx`update tournament_entries set seed = null where tournament_id = ${id}`;
    }
    await setStatus(tx, t, to);
  });
}

export async function deleteDraft(me: Me, id: string): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    if (!canDelete(t.status)) throw new Error('Only drafts can be deleted: cancel it instead.');
    await tx`delete from tournaments where id = ${id}`;
  });
}

// The director's seed order: the full list of registered players, best first.
export async function setSeeds(me: Me, id: string, order: string[]): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    const stage = await seedingStage(tx, t);
    if (!stage) throw new Error('Nothing is being seeded right now.');
    if (stage.stage_no === 1) {
      const registered = (await loadEntries(tx, id))
        .filter((e) => e.status === 'registered')
        .map((e) => e.player_id);
      if (order.length !== registered.length || !registered.every((p) => order.includes(p))) {
        throw new Error('The seed order must list every registered player once.');
      }
      for (const [i, p] of order.entries()) {
        await tx`update tournament_entries set seed = ${i + 1} where tournament_id = ${id} and player_id = ${p}`;
      }
    } else {
      const current = stage.seeds ?? [];
      if (order.length !== current.length || !current.every((p) => order.includes(p))) {
        throw new Error('The seed order must list every advancing player once.');
      }
      await tx`update tournament_stages set seeds = ${tx.array(order)}::uuid[] where id = ${stage.id}`;
    }
  });
}

// The stage being seeded: stage 1 while the tournament is in seeding, or a
// later stage the director has advanced to but not started.
async function seedingStage(tx: Tx, t: TournamentRow): Promise<StageRow | null> {
  if (t.status === 'seeding') {
    const [s] = await tx<
      StageRow[]
    >`select * from tournament_stages where tournament_id = ${t.id} and stage_no = 1`;
    return s ?? null;
  }
  if (t.status === 'active') {
    const [s] = await tx<StageRow[]>`
      select * from tournament_stages where tournament_id = ${t.id} and status = 'seeding'`;
    return s ?? null;
  }
  return null;
}

// What still needs setting before a stage can start: every round needs a
// best-of and a map for each game.
async function roundsMissing(tx: Tx, stage: StageRow, players: number): Promise<string[]> {
  const needed = stageRounds(stage.format, stage.settings, players);
  const rounds = await tx<{ side: string; round: number; best_of: number; maps: number }[]>`
    select r.side, r.round, r.best_of,
           (select count(*)::int from tournament_round_maps m
             where m.stage_id = r.stage_id and m.side = r.side and m.round = r.round) as maps
    from tournament_rounds r where r.stage_id = ${stage.id}`;
  const missing: string[] = [];
  for (const slot of needed) {
    const r = rounds.find((x) => x.side === slot.side && x.round === slot.round);
    if (!r) missing.push(`${slot.side} round ${slot.round}: not set up`);
    else if (r.maps !== r.best_of)
      missing.push(`${slot.side} round ${slot.round}: ${r.maps} of ${r.best_of} maps`);
  }
  return missing;
}

// Confirms the seeding and starts the stage being seeded: stage 1 starts the
// tournament; a later stage starts after the director advanced to it.
export async function startStage(me: Me, id: string): Promise<SyncOutcome> {
  return withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    const stage = await seedingStage(tx, t);
    if (!stage) throw new Error('Nothing is waiting to start.');

    let seeds: string[];
    if (stage.stage_no === 1) {
      const entries = (await loadEntries(tx, id))
        .filter((e) => e.status === 'registered')
        .sort((x, y) => (x.seed ?? Infinity) - (y.seed ?? Infinity));
      seeds = entries.map((e) => e.player_id);
    } else {
      seeds = stage.seeds ?? [];
    }
    const problem = stageProblem(stage.format, stage.settings, seeds.length);
    if (problem) throw new Error(problem);
    const missing = await roundsMissing(tx, stage, seeds.length);
    if (missing.length > 0) throw new Error(`Set up every round first. ${missing.join('; ')}.`);

    await tx`
      update tournament_stages set status = 'active', seeds = ${tx.array(seeds)}::uuid[], started_at = now()
      where id = ${stage.id}`;
    if (stage.stage_no === 1) await setStatus(tx, t, 'active');
    return syncStageRows(tx, t, stage.id);
  });
}

// After a stage completes: puts the next stage into seeding with the
// advancing players in cross-group order, for the director to review.
export async function advanceStage(me: Me, id: string): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    if (t.status !== 'active') throw new Error('The tournament is not running.');
    const stages = await tx<StageRow[]>`
      select * from tournament_stages where tournament_id = ${id} order by stage_no`;
    const current = [...stages].reverse().find((s) => s.status === 'complete');
    const next = current && stages.find((s) => s.stage_no === current.stage_no + 1);
    if (!current || !next || next.status !== 'pending')
      throw new Error('No completed stage to advance from.');
    if (stages.some((s) => s.status === 'active')) throw new Error('A stage is still being played.');

    const rows = await tx<MatchRow[]>`select * from tournament_matches where stage_id = ${current.id}`;
    const removed = await removedPlayers(tx, id);
    const tables = stageTables(
      current.format,
      current.settings,
      current.seeds ?? [],
      rows.map(toStageMatch),
      removed,
    ).map((table) => table.filter((p) => !removed.has(p)));
    const perGroup = current.settings.advance ?? Math.max(2, Math.ceil(tables[0].length / 2));
    const seeds = advanceFromGroups(tables, perGroup, next.format === 'single' || next.format === 'double');
    await tx`
      update tournament_stages set status = 'seeding', seeds = ${tx.array(seeds)}::uuid[] where id = ${next.id}`;
  });
}

// ---- entries ----------------------------------------------------------------------

async function promoteWaitlist(tx: Tx, t: TournamentRow): Promise<void> {
  const entries = (await loadEntries(tx, t.id)).map(toEntry);
  for (const p of promotions(entries, t.signup_cap)) {
    await tx`update tournament_entries set status = 'registered' where tournament_id = ${t.id} and player_id = ${p}`;
  }
}

export async function signUp(me: Me, id: string): Promise<EntryStatus> {
  return withTournament(id, async (tx, t) => {
    if (!signupsOpen(t.status, t.signups_close_at)) throw new Error('Signups are closed.');
    const [profile] = await tx<{ discord_handle: string | null; timezone: string | null }[]>`
      select discord_handle, timezone from players where id = ${me.playerId}`;
    if (!profile?.discord_handle || !profile.timezone) {
      throw new Error('Add your Discord handle and timezone before signing up.');
    }
    const entries = await loadEntries(tx, id);
    const mine = entries.find((e) => e.player_id === me.playerId);
    if (mine && (mine.status === 'registered' || mine.status === 'waitlisted')) return mine.status;
    if (mine?.status === 'removed') throw new Error('The director removed you from this tournament.');
    const status = signupStatus(entries.map(toEntry), t.signup_cap);
    await tx`
      insert into tournament_entries (tournament_id, player_id, status)
      values (${id}, ${me.playerId}, ${status})
      on conflict (tournament_id, player_id) do update set
        status = excluded.status, signed_up_at = now(), checked_in_at = null, seed = null`;
    return status;
  });
}

export async function withdraw(me: Me, id: string): Promise<void> {
  await withTournament(id, async (tx, t) => {
    if (!playersCanSignUp(t.status)) {
      throw new Error('Signups are closed: ask the director if you can no longer play.');
    }
    await tx`
      update tournament_entries set status = 'withdrawn', checked_in_at = null
      where tournament_id = ${id} and player_id = ${me.playerId} and status in ('registered', 'waitlisted')`;
    await promoteWaitlist(tx, t);
  });
}

export async function checkIn(me: Me, id: string): Promise<void> {
  await withTournament(id, async (tx, t) => {
    if (t.status !== 'checkin') throw new Error('Check-in is not open.');
    const rows = await tx`
      update tournament_entries set checked_in_at = coalesce(checked_in_at, now())
      where tournament_id = ${id} and player_id = ${me.playerId} and status in ('registered', 'waitlisted')
      returning player_id`;
    if (rows.length === 0) throw new Error("You're not signed up for this tournament.");
  });
}

// The director adds a player by hand (before the start), straight into a
// place: the cap is the director's to bend.
export async function directorAddPlayer(me: Me, id: string, playerId: string): Promise<void> {
  await withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    if (!directorCanEditEntries(t.status)) throw new Error('Players can only be added before the start.');
    const [p] = await tx<{ banned_at: Date | null }[]>`select banned_at from players where id = ${playerId}`;
    if (!p) throw new Error('No such player.');
    if (p.banned_at) throw new Error('That player is banned.');
    const [{ next }] = await tx<{ next: number }[]>`
      select coalesce(max(seed), 0) + 1 as next from tournament_entries where tournament_id = ${id}`;
    await tx`
      insert into tournament_entries (tournament_id, player_id, status, checked_in_at, seed)
      values (${id}, ${playerId}, 'registered', now(), ${t.status === 'seeding' ? next : null})
      on conflict (tournament_id, player_id) do update set status = 'registered',
        checked_in_at = coalesce(tournament_entries.checked_in_at, now()), seed = excluded.seed`;
  });
}

// The director removes a player. Before the start they're simply out; once
// it's running their open matches become forfeits (see syncStage).
export async function directorRemovePlayer(me: Me, id: string, playerId: string): Promise<SyncOutcome> {
  return withTournament(id, async (tx, t) => {
    requireDirectorOf(me, t);
    if (t.status === 'finished' || t.status === 'cancelled') throw new Error('This tournament is closed.');
    const rows = await tx`
      update tournament_entries set status = 'removed', seed = null
      where tournament_id = ${id} and player_id = ${playerId} returning player_id`;
    if (rows.length === 0) throw new Error("That player isn't in this tournament.");
    if (t.status === 'active') return syncAllStages(tx, t);
    if (t.status === 'signups' || t.status === 'checkin') await promoteWaitlist(tx, t);
    if (t.status === 'seeding') {
      // Close the gap in the seed order.
      await tx`
        update tournament_entries e set seed = s.n
        from (select player_id, row_number() over (order by seed) as n
                from tournament_entries where tournament_id = ${id} and status = 'registered') s
        where e.tournament_id = ${id} and e.player_id = s.player_id`;
    }
    return { reset: [], replayKeys: [], complete: false };
  });
}

// ---- player profile ---------------------------------------------------------------

export const isTimezone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export async function setTournamentProfile(me: Me, discordHandle: string, timezone: string): Promise<void> {
  await sql()`
    update players set discord_handle = ${discordHandle}, timezone = ${timezone} where id = ${me.playerId}`;
}

export async function setHost(playerId: string, isHost: boolean): Promise<void> {
  const rows = await sql()`update players set is_host = ${isHost} where id = ${playerId} returning id`;
  if (rows.length === 0) throw new Error('No such player.');
}

// ---- reading ------------------------------------------------------------------------

interface PlayerRefRow {
  id: string;
  steam_id: string;
  name: string;
  avatar_url: string | null;
}

const toRef = (p: PlayerRefRow): PlayerRef => ({
  id: p.id,
  steamId: p.steam_id,
  name: p.name,
  avatarUrl: p.avatar_url,
});

export async function listTournaments(
  scope: 'open' | 'past' | 'mine',
  me: Me | null,
): Promise<TournamentSummary[]> {
  const rows = await sql()<
    (Omit<TournamentRow, 'description'> & PlayerRefRow & { players: number; formats: StageFormat[] })[]
  >`
    select t.*, p.steam_id, coalesce(p.display_name, p.persona_name) as name, p.avatar_url,
           (select count(*)::int from tournament_entries e
             where e.tournament_id = t.id and e.status = 'registered') as players,
           (select array_agg(s.format order by s.stage_no) from tournament_stages s
             where s.tournament_id = t.id) as formats
    from tournaments t join players p on p.id = t.host_id
    -- Plain parameters, not nested sql fragments: the guarded client runs
    -- every tagged template as a query of its own.
    where (${scope}::text = 'open' and t.status in ('signups', 'checkin', 'seeding', 'active'))
       or (${scope}::text = 'past' and t.status = 'finished')
       or (${scope}::text = 'mine' and t.host_id = ${me?.playerId ?? null}::uuid)
    order by case when ${scope}::text = 'past' then coalesce(t.finished_at, t.starts_at, t.created_at) end desc,
             coalesce(t.starts_at, t.created_at)
    limit 100`;
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    status: r.status,
    host: toRef({ ...r, id: r.host_id }),
    startsAt: r.starts_at?.toISOString() ?? null,
    finishedAt: r.finished_at?.toISOString() ?? null,
    players: r.players,
    signupCap: r.signup_cap,
    signupsCloseAt: r.signups_close_at?.toISOString() ?? null,
    formats: r.formats ?? [],
  }));
}

export async function tournamentIdBySlug(slug: string): Promise<string | null> {
  const rows = await sql()<{ id: string }[]>`select id from tournaments where slug = ${slug}`;
  return rows[0]?.id ?? null;
}

// The whole tournament as its page shows it. Drafts are visible only to their
// director; contact details only to the director.
export async function loadTournament(id: string, me: Me | null): Promise<TournamentView | null> {
  await catchUpClock(id);
  const db = sql();
  const [t] = await db<(TournamentRow & PlayerRefRow)[]>`
    select t.*, p.steam_id, coalesce(p.display_name, p.persona_name) as name, p.avatar_url
    from tournaments t join players p on p.id = t.host_id where t.id = ${id}`;
  if (!t) return null;
  const director = isDirector(me, t);
  if (t.status === 'draft' && !director) return null;

  const entries = await db<
    (EntryRow & PlayerRefRow & { discord_handle: string | null; timezone: string | null })[]
  >`
    select e.*, p.id, p.steam_id, coalesce(p.display_name, p.persona_name) as name, p.avatar_url,
           p.discord_handle, p.timezone
    from tournament_entries e join players p on p.id = e.player_id
    where e.tournament_id = ${id}
    order by e.seed nulls last, e.signed_up_at`;
  const stageRows = await db<StageRow[]>`
    select * from tournament_stages where tournament_id = ${id} order by stage_no`;
  const stageIds = stageRows.map((s) => s.id);
  const rounds = stageIds.length
    ? await db<{ stage_id: string; side: string; round: number; best_of: number; deadline: Date | null }[]>`
        select * from tournament_rounds where stage_id in ${db(stageIds)}`
    : [];
  const maps = stageIds.length
    ? await db<
        {
          stage_id: string;
          side: string;
          round: number;
          game_no: number;
          official_map: string | null;
          map_version_id: string | null;
          map_name: string | null;
        }[]
      >`
        select rm.*, tm.name as map_name
        from tournament_round_maps rm
        left join tournament_map_versions v on v.id = rm.map_version_id
        left join tournament_maps tm on tm.id = v.map_id
        where rm.stage_id in ${db(stageIds)} order by rm.game_no`
    : [];
  const matches = stageIds.length
    ? await db<(MatchRow & { stage_id: string; scheduled_at: Date | null })[]>`
        select * from tournament_matches where stage_id in ${db(stageIds)} order by side, round, ord`
    : [];

  const playerIds = new Set<string>();
  for (const m of matches) for (const p of [m.player_a, m.player_b]) if (p) playerIds.add(p);
  const refs = new Map<string, PlayerRef>(
    entries.map((e) => [e.player_id, toRef({ ...e, id: e.player_id })]),
  );
  const unknown = [...playerIds].filter((p) => !refs.has(p));
  if (unknown.length) {
    for (const p of await db<PlayerRefRow[]>`
      select id, steam_id, coalesce(display_name, persona_name) as name, avatar_url
      from players where id in ${db(unknown)}`) {
      refs.set(p.id, toRef(p));
    }
  }

  const removed = new Set(entries.filter((e) => e.status === 'removed').map((e) => e.player_id));
  const stages: StageView[] = stageRows.map((s) => {
    const stageRounds: RoundView[] = rounds
      .filter((r) => r.stage_id === s.id)
      .map((r) => ({
        side: r.side,
        round: r.round,
        bestOf: r.best_of,
        deadline: r.deadline?.toISOString() ?? null,
        maps: maps
          .filter((m) => m.stage_id === s.id && m.side === r.side && m.round === r.round)
          .map((m) => ({
            gameNo: m.game_no,
            officialMap: m.official_map,
            mapVersionId: m.map_version_id,
            mapName: m.official_map ?? m.map_name,
          })),
      }));
    const stageMatches = matches.filter((m) => m.stage_id === s.id);
    const deadlineOf = (side: string, round: number) =>
      stageRounds.find((r) => r.side === side && r.round === round)?.deadline ?? null;
    const views: MatchView[] = stageMatches.map((m) => ({
      id: m.id,
      key: m.key,
      side: m.side,
      round: m.round,
      order: m.ord,
      group: m.group_no,
      a: m.player_a ? (refs.get(m.player_a) ?? null) : null,
      b: m.player_b ? (refs.get(m.player_b) ?? null) : null,
      state: m.state,
      winnerId: m.winner_id,
      aGames: m.a_games,
      bGames: m.b_games,
      scheduledAt: m.scheduled_at?.toISOString() ?? null,
      deadline: m.extended_to?.toISOString() ?? deadlineOf(m.side, m.round),
    }));
    return {
      id: s.id,
      stageNo: s.stage_no,
      format: s.format,
      settings: s.settings,
      status: s.status,
      seeds: s.seeds,
      rounds: stageRounds,
      matches: views,
      tables:
        s.status === 'complete' && s.seeds
          ? stageTables(s.format, s.settings, s.seeds, stageMatches.map(toStageMatch), removed)
          : [],
      standings: s.seeds
        ? stageStandings(s.format, s.settings, s.seeds, stageMatches.map(toStageMatch), removed)
        : [],
    };
  });

  let placements: PlacementView[] = [];
  if (t.status === 'finished') {
    const places = finalPlaces(stageRows, matches, removed);
    const labels = placeLabels(places);
    placements = places.map((p) => ({ playerId: p.player, place: p.place, label: labels.get(p.player)! }));
  }

  const entryViews: EntryView[] = entries.map((e) => ({
    player: refs.get(e.player_id)!,
    status: e.status,
    signedUpAt: e.signed_up_at.toISOString(),
    checkedIn: e.checked_in_at !== null,
    seed: e.seed,
    discordHandle: director ? e.discord_handle : null,
    timezone: director ? e.timezone : null,
  }));

  let mine: TournamentView['me'] = null;
  if (me) {
    const entry = entries.find((e) => e.player_id === me.playerId);
    const [profile] = await db<{ discord_handle: string | null; timezone: string | null }[]>`
      select discord_handle, timezone from players where id = ${me.playerId}`;
    mine = {
      isDirector: director,
      entry: entry?.status ?? null,
      checkedIn: entry?.checked_in_at != null,
      canSignUp:
        signupsOpen(t.status, t.signups_close_at) &&
        entry?.status !== 'registered' &&
        entry?.status !== 'waitlisted' &&
        entry?.status !== 'removed',
      needsProfile: !profile?.discord_handle || !profile.timezone,
    };
  }

  return {
    id: t.id,
    slug: t.slug,
    title: t.title,
    status: t.status,
    host: toRef({ ...t, id: t.host_id }),
    startsAt: t.starts_at?.toISOString() ?? null,
    finishedAt: t.finished_at?.toISOString() ?? null,
    players: entries.filter((e) => e.status === 'registered').length,
    signupCap: t.signup_cap,
    signupsCloseAt: t.signups_close_at?.toISOString() ?? null,
    formats: stageRows.map((s) => s.format),
    description: t.description,
    bannerUrl: t.banner_key ? `/api/${t.banner_key}` : null, // served by api.tournament-images
    streamUrl: t.stream_url,
    checkinEnabled: t.checkin_enabled,
    checkinOpensAt: t.checkin_opens_at?.toISOString() ?? null,
    checkinClosesAt: t.checkin_closes_at?.toISOString() ?? null,
    stages,
    entries: entryViews,
    placements,
    me: mine,
  };
}

// A finished tournament's final places, from its stages' rows.
function finalPlaces(
  stages: readonly StageRow[],
  matches: readonly MatchRow[],
  removed: ReadonlySet<string>,
): Placement[] {
  return tournamentPlacements(
    stages.flatMap((s) =>
      s.seeds
        ? [
            {
              seeds: s.seeds,
              placements: stagePlacements(
                s.format,
                s.settings,
                s.seeds,
                matches.filter((m) => m.stage_id === s.id).map(toStageMatch),
                removed,
              ),
            },
          ]
        : [],
    ),
  );
}

// A player's tournaments, newest first, with their final place in the
// finished ones. Drafts, and tournaments they left before the start, don't
// count.
export async function playerHistory(playerId: string): Promise<TournamentHistoryRow[]> {
  const db = sql();
  const ts = await db<(TournamentRow & { players: number })[]>`
    select t.*, (select count(*)::int from tournament_entries x
                  where x.tournament_id = t.id and x.status in ('registered', 'removed')) as players
    from tournaments t join tournament_entries e on e.tournament_id = t.id
    where e.player_id = ${playerId} and e.status in ('registered', 'removed')
      and t.status in ('active', 'finished')
    order by coalesce(t.finished_at, t.starts_at, t.created_at) desc
    limit 50`;
  const out: TournamentHistoryRow[] = [];
  for (const t of ts) {
    let place: Placement | undefined;
    let label: string | null = null;
    if (t.status === 'finished') {
      const stages = await db<StageRow[]>`select * from tournament_stages where tournament_id = ${t.id}
                                           order by stage_no`;
      const matches = await db<MatchRow[]>`
        select m.* from tournament_matches m join tournament_stages s on s.id = m.stage_id
        where s.tournament_id = ${t.id}`;
      const removed = await db<{ player_id: string }[]>`
        select player_id from tournament_entries where tournament_id = ${t.id} and status = 'removed'`;
      const places = finalPlaces(stages, matches, new Set(removed.map((r) => r.player_id)));
      place = places.find((p) => p.player === playerId);
      label = place ? (placeLabels(places).get(playerId) ?? null) : null;
    }
    out.push({
      slug: t.slug,
      title: t.title,
      status: t.status,
      finishedAt: t.finished_at?.toISOString() ?? null,
      place: place?.place ?? null,
      label,
      players: t.players,
    });
  }
  return out;
}
