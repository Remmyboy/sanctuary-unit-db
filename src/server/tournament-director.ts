// The director's tools for a running tournament (docs/tournaments-plan.md,
// "Director tools"): deciding a match outright, overriding a result that
// already stands, extending a match's deadline, and the queue of matches that
// need a look.
//
// An override can undo later matches: changing who won a bracket match
// changes who played the next one, and the engine resets those (reversing
// their ratings). previewDecision shows that list before anything is saved,
// by making the change for real inside the transaction and rolling it back,
// so the preview and the real thing can never disagree.
//
// Server only.

import { sql, type Tx } from './db';
import {
  clearMatch,
  finalizeMatch,
  isDirector,
  roundBestOf,
  syncStageRows,
  withTournament,
  type MatchRow,
  type SyncOutcome,
  type TournamentRow,
} from './tournaments';
import type { MatchOutcome } from './tournament-matches';
import { scoreSeries } from '../lib/tournament/lifecycle';
import { roundLabel } from '../lib/tournament/labels';
import type { MatchState, StageFormat } from '../lib/tournament/stage';
import type { Me } from '../lib/ladder-types';
import type {
  AttentionView,
  DecisionPreview,
  DirectorDecision,
  PlayerRef,
  UndoneMatchView,
} from '../lib/tournament/views';

const OPEN: MatchState[] = ['ready', 'reported', 'disputed'];
// A match the director can decide: open, or already played (an override).
// Byes, voids and withdrawal forfeits follow from the bracket, not a result.
const DECIDABLE: MatchState[] = [...OPEN, 'final'];
const UNSCHEDULED_WARNING_MS = 48 * 60 * 60 * 1000;
const SIDE_ORDER = ['main', 'winners', 'losers', 'grand-final', 'third-place'];
const sideRank = (side: string) => SIDE_ORDER.indexOf(side);

interface StageInfo {
  id: string;
  stage_no: number;
  format: StageFormat;
  status: string;
}

async function tournamentOfMatch(matchId: string): Promise<string> {
  const [row] = await sql()<{ tournament_id: string }[]>`
    select s.tournament_id from tournament_matches m join tournament_stages s on s.id = m.stage_id
    where m.id = ${matchId}`;
  if (!row) throw new Error('No such match.');
  return row.tournament_id;
}

function requireDirector(me: Me, t: TournamentRow) {
  if (!isDirector(me, t)) throw new Error('Only this tournament’s director can do that.');
}

// "Stage 2 · Group 1 · Round 3", "Upper bracket · Semi-finals"…
function labelFor(
  stage: Pick<StageInfo, 'stage_no' | 'format'>,
  stages: number,
  m: Pick<MatchRow, 'side' | 'round' | 'group_no'>,
  rounds: number,
): string {
  const parts: string[] = [];
  if (stages > 1) parts.push(`Stage ${stage.stage_no}`);
  if (m.group_no !== null) parts.push(`Group ${m.group_no}`);
  parts.push(roundLabel(stage.format, m.side, m.round, rounds));
  return parts.join(' · ');
}

async function playerRefs(
  tx: ReturnType<typeof sql>,
  ids: (string | null)[],
): Promise<Map<string, PlayerRef>> {
  const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
  const out = new Map<string, PlayerRef>();
  if (!wanted.length) return out;
  for (const p of await tx<{ id: string; steam_id: string; name: string; avatar_url: string | null }[]>`
    select id, steam_id, coalesce(display_name, persona_name) as name, avatar_url
    from players where id in ${tx(wanted)}`) {
    out.set(p.id, { id: p.id, steamId: p.steam_id, name: p.name, avatarUrl: p.avatar_url });
  }
  return out;
}

// ---- deciding a match --------------------------------------------------------------

// Makes the decision in `tx`. The match's own rated games are reversed first;
// a played result is then rated afresh. Returns the stage re-sync (which
// lists the later matches it reset) and the replays no longer attached.
async function applyDecision(
  tx: Tx,
  t: TournamentRow,
  m: MatchRow,
  me: Me,
  d: DirectorDecision,
): Promise<SyncOutcome> {
  if (t.status !== 'active' && t.status !== 'finished') throw new Error('This tournament isn’t running.');
  if (!m.player_a || !m.player_b) throw new Error('This match doesn’t have both players yet.');
  if (!DECIDABLE.includes(m.state)) {
    throw new Error(
      'This match was settled by the bracket (a bye or a withdrawal); there’s no result to change.',
    );
  }
  const [stage] = await tx<
    { status: string }[]
  >`select status from tournament_stages where id = ${m.stage_id}`;
  if (stage?.status !== 'active' && stage?.status !== 'complete')
    throw new Error('This stage isn’t running.');

  if (d.kind === 'series') {
    const winners = d.games.map((g) => (g.winner === 'a' ? m.player_a! : m.player_b!));
    const score = scoreSeries(
      await roundBestOf(tx, m.stage_id, m.side, m.round),
      m.player_a,
      m.player_b,
      winners,
    );
    if ('error' in score) throw new Error(score.error);
    const rated = await tx<{ game_no: number }[]>`
      select game_no from tournament_games where match_id = ${m.id} and rated_at is not null`;
    for (const g of rated) await tx`select revert_tournament_game(${m.id}, ${g.game_no})`;
    // Replays stay with their game number, as with a player's corrected report.
    for (const [i, g] of d.games.entries()) {
      await tx`
        insert into tournament_games (match_id, game_no, winner_id, a_faction, b_faction)
        values (${m.id}, ${i + 1}, ${winners[i]}, ${g.aFaction}, ${g.bFaction})
        on conflict (match_id, game_no) do update set
          winner_id = excluded.winner_id, a_faction = excluded.a_faction, b_faction = excluded.b_faction`;
    }
    const dropped = await tx<{ replay_key: string | null }[]>`
      delete from tournament_games where match_id = ${m.id} and game_no > ${d.games.length}
      returning replay_key`;
    await tx`
      update tournament_matches set reported_by = ${me.playerId}, reported_at = now(), updated_at = now()
      where id = ${m.id}`;
    const out = await finalizeMatch(tx, t, m.id, 'director');
    return {
      ...out,
      replayKeys: [...dropped.flatMap((x) => (x.replay_key ? [x.replay_key] : [])), ...out.replayKeys],
    };
  }

  // Everything else starts from a clean match: no games, no ratings.
  const cleared = await clearMatch(tx, m.id);
  if (d.kind === 'replay') {
    await tx`update tournament_matches set state = 'ready', updated_at = now() where id = ${m.id}`;
  } else {
    const winner = d.kind === 'double-dq' ? null : d.winner === 'a' ? m.player_a : m.player_b;
    await tx`
      update tournament_matches set state = 'final', winner_id = ${winner}, a_games = 0, b_games = 0,
        decided_by = 'director', final_at = now(), updated_at = now()
      where id = ${m.id}`;
  }
  const out = await syncStageRows(tx, t, m.stage_id);
  return { ...out, replayKeys: [...cleared, ...out.replayKeys] };
}

function checkDecision(m: MatchRow, d: DirectorDecision) {
  if (d.kind === 'replay' && m.state === 'ready') {
    throw new Error('This match hasn’t been played yet.');
  }
}

export async function decideMatch(me: Me, matchId: string, d: DirectorDecision): Promise<MatchOutcome> {
  return withTournament(await tournamentOfMatch(matchId), async (tx, t) => {
    requireDirector(me, t);
    const [m] = await tx<MatchRow[]>`select * from tournament_matches where id = ${matchId}`;
    checkDecision(m, d);
    const out = await applyDecision(tx, t, m, me, d);
    return { replayKeys: out.replayKeys };
  });
}

class Rollback extends Error {
  constructor(readonly preview: DecisionPreview) {
    super('preview');
  }
}

// What decideMatch would undo, without keeping anything.
export async function previewDecision(
  me: Me,
  matchId: string,
  d: DirectorDecision,
): Promise<DecisionPreview> {
  try {
    await withTournament(await tournamentOfMatch(matchId), async (tx, t) => {
      requireDirector(me, t);
      const [m] = await tx<MatchRow[]>`select * from tournament_matches where id = ${matchId}`;
      checkDecision(m, d);
      const before = await tx<MatchRow[]>`select * from tournament_matches where stage_id = ${m.stage_id}`;
      const stages = await tx<StageInfo[]>`
        select id, stage_no, format, status from tournament_stages where tournament_id = ${t.id}
        order by stage_no`;
      const stage = stages.find((s) => s.id === m.stage_id)!;

      const finished = t.status === 'finished'; // the decision may reopen it
      const out = await applyDecision(tx, t, m, me, d);

      // On the transaction: a second connection would wait behind it in tests.
      const refs = await playerRefs(
        tx as unknown as ReturnType<typeof sql>,
        before.flatMap((x) => [x.player_a, x.player_b]),
      );
      const roundsIn = (side: string) =>
        Math.max(...before.filter((x) => x.side === side).map((x) => x.round));
      const undone: UndoneMatchView[] = before
        .filter((x) => out.reset.includes(x.key) && x.id !== m.id)
        .sort((x, y) => sideRank(x.side) - sideRank(y.side) || x.round - y.round || x.ord - y.ord)
        .map((x) => ({
          matchId: x.id,
          label: labelFor(stage, stages.length, x, roundsIn(x.side)),
          a: x.player_a ? (refs.get(x.player_a) ?? null) : null,
          b: x.player_b ? (refs.get(x.player_b) ?? null) : null,
          state: x.state,
          aGames: x.a_games,
          bGames: x.b_games,
          winnerId: x.winner_id,
        }));

      const warnings: string[] = [];
      if (stage.format === 'swiss' && before.some((x) => x.round > m.round)) {
        warnings.push('Later Swiss rounds were paired using the old result. They stay as they are.');
      }
      const later = stages.filter(
        (s) => s.stage_no > stage.stage_no && s.status !== 'pending' && s.status !== 'seeding',
      );
      if (later.length) {
        warnings.push(
          `Stage ${later[0].stage_no} has already started with the players this stage sent through. It won’t be re-seeded.`,
        );
      }
      if (finished) warnings.push('The tournament has finished: its final standings will change.');
      throw new Rollback({ undone, warnings });
    });
  } catch (e) {
    if (e instanceof Rollback) return e.preview;
    throw e;
  }
  throw new Error('Preview did not run.');
}

// ---- deadlines ----------------------------------------------------------------------

// Gives one match more time (or, with null, puts it back on its round's
// deadline).
export async function extendDeadline(me: Me, matchId: string, until: Date | null): Promise<void> {
  await withTournament(await tournamentOfMatch(matchId), async (tx, t) => {
    requireDirector(me, t);
    if (t.status !== 'active') throw new Error('This tournament isn’t running.');
    const [m] = await tx<MatchRow[]>`select * from tournament_matches where id = ${matchId}`;
    if (!OPEN.includes(m.state)) throw new Error('This match is already decided.');
    if (until && until.getTime() <= Date.now()) throw new Error('The new deadline must be in the future.');
    await tx`update tournament_matches set extended_to = ${until}, updated_at = now() where id = ${matchId}`;
  });
}

// ---- the queue ----------------------------------------------------------------------

// Open matches that need the director: disputes, matches past their deadline,
// and matches under 48 hours from it with no agreed time and no offer.
export async function attentionQueue(
  me: Me,
  tournamentId: string,
  now = new Date(),
): Promise<AttentionView[]> {
  const db = sql();
  const [t] = await db<TournamentRow[]>`select * from tournaments where id = ${tournamentId}`;
  if (!t || !isDirector(me, t)) throw new Error('Only this tournament’s director can see this.');
  if (t.status !== 'active') return [];
  const rows = await db<
    (MatchRow & {
      stage_no: number;
      format: StageFormat;
      deadline: Date | null;
      rounds: number;
      has_offer: boolean;
    })[]
  >`
    select m.*, s.stage_no, s.format, coalesce(m.extended_to, r.deadline) as deadline,
           (select max(x.round) from tournament_matches x where x.stage_id = m.stage_id and x.side = m.side)::int
             as rounds,
           exists (select 1 from tournament_proposals p where p.match_id = m.id and p.status = 'open') as has_offer
    from tournament_matches m
    join tournament_stages s on s.id = m.stage_id
    left join tournament_rounds r on r.stage_id = m.stage_id and r.side = m.side and r.round = m.round
    where s.tournament_id = ${tournamentId} and s.status = 'active'
      and m.state in ('ready', 'reported', 'disputed')
      and m.player_a is not null and m.player_b is not null
    order by coalesce(m.extended_to, r.deadline) nulls last, s.stage_no, m.round, m.ord`;
  const [{ stages }] = await db<{ stages: number }[]>`
    select count(*)::int as stages from tournament_stages where tournament_id = ${tournamentId}`;
  const refs = await playerRefs(
    db,
    rows.flatMap((m) => [m.player_a, m.player_b]),
  );
  const out: AttentionView[] = [];
  for (const m of rows) {
    const left = m.deadline ? m.deadline.getTime() - now.getTime() : null;
    const reason: AttentionView['reason'] | null =
      m.state === 'disputed'
        ? 'disputed'
        : left !== null && left <= 0
          ? 'overdue'
          : m.state === 'ready' &&
              !m.scheduled_at &&
              !m.has_offer &&
              left !== null &&
              left < UNSCHEDULED_WARNING_MS
            ? 'unscheduled'
            : null;
    if (!reason) continue;
    out.push({
      matchId: m.id,
      label: labelFor(m, stages, m, m.rounds),
      a: refs.get(m.player_a!) ?? null,
      b: refs.get(m.player_b!) ?? null,
      state: m.state,
      deadline: m.deadline?.toISOString() ?? null,
      extended: m.extended_to !== null,
      scheduledAt: m.scheduled_at?.toISOString() ?? null,
      reason,
    });
  }
  const rank = { disputed: 0, overdue: 1, unscheduled: 2 };
  return out.sort((x, y) => rank[x.reason] - rank[y.reason]);
}
