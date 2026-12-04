// A tournament match, played by hand (docs/tournaments-plan.md): the two
// players agree a time, talk in the match thread, play, and one of them
// reports the series game by game. The other confirms or disputes; a report
// nobody answers stands after 24 hours (tournaments.ts tick). The director
// can do anything here, including in their own matches.
//
// Server only. Every write runs inside withTournament, so it is ordered with
// the director's moves on the same tournament.

import { sql, type Tx } from './db';
import { deleteObject, objectSize, presign } from './storage';
import {
  AUTO_CONFIRM_MS,
  finalizeMatch,
  isDirector,
  roundBestOf,
  withTournament,
  type MatchRow,
  type SyncOutcome,
  type TournamentRow,
} from './tournaments';
import { scoreSeries } from '../lib/tournament/lifecycle';
import { roundLabel } from '../lib/tournament/labels';
import { REPLAY_MAX_BYTES, safeReplayName } from '../lib/match-replay';
import type { Me } from '../lib/ladder-types';
import type { StageFormat, StageSettings } from '../lib/tournament/stage';
import type {
  GameView,
  MatchPageView,
  MatchPlayerView,
  MessageView,
  MyMatchView,
  PlayerRef,
  ProposalView,
  RoundMapView,
  TournamentReplayRow,
} from '../lib/tournament/views';

const OPEN = ['ready', 'reported', 'disputed'];
const UPLOAD_URL_TTL_S = 2 * 60 * 60;

export interface GameReport {
  winner: 'a' | 'b';
  aFaction: string | null;
  bFaction: string | null;
}

// What a write leaves to do after it commits: replay objects to delete.
export interface MatchOutcome {
  replayKeys: string[];
}

const fromSync = (o: SyncOutcome, more: string[] = []): MatchOutcome => ({
  replayKeys: [...more, ...o.replayKeys],
});

async function tournamentOfMatch(matchId: string): Promise<string> {
  const [row] = await sql()<{ tournament_id: string }[]>`
    select s.tournament_id from tournament_matches m join tournament_stages s on s.id = m.stage_id
    where m.id = ${matchId}`;
  if (!row) throw new Error('No such match.');
  return row.tournament_id;
}

// Runs `fn` with the match's tournament locked, the clock caught up (which
// may have auto-confirmed this very match) and the match row read fresh.
async function withMatch<T>(
  matchId: string,
  fn: (tx: Tx, t: TournamentRow, m: MatchRow) => Promise<T>,
): Promise<T> {
  return withTournament(await tournamentOfMatch(matchId), async (tx, t) => {
    const [m] = await tx<MatchRow[]>`select * from tournament_matches where id = ${matchId}`;
    return fn(tx, t, m);
  });
}

const sideOf = (me: Me | null, m: Pick<MatchRow, 'player_a' | 'player_b'>): 'a' | 'b' | null =>
  !me ? null : m.player_a === me.playerId ? 'a' : m.player_b === me.playerId ? 'b' : null;

function requireRunning(t: TournamentRow) {
  if (t.status !== 'active') throw new Error('This tournament isn’t running.');
}

// ---- reporting -------------------------------------------------------------------

// Stores a series report: each game's winner and factions, replacing any
// earlier report (a correction, or a fresh report after a dispute). Replays
// already uploaded stay with their game number. A director's report is the
// result straight away.
export async function reportSeries(me: Me, matchId: string, games: GameReport[]): Promise<MatchOutcome> {
  return withMatch(matchId, async (tx, t, m) => {
    requireRunning(t);
    const side = sideOf(me, m);
    const director = isDirector(me, t);
    if (!side && !director) throw new Error('Only the two players or the director can report this match.');
    if (!OPEN.includes(m.state) || !m.player_a || !m.player_b) {
      throw new Error('This match isn’t waiting for a result.');
    }
    const winners = games.map((g) => (g.winner === 'a' ? m.player_a! : m.player_b!));
    const score = scoreSeries(
      await roundBestOf(tx, m.stage_id, m.side, m.round),
      m.player_a,
      m.player_b,
      winners,
    );
    if ('error' in score) throw new Error(score.error);

    for (const [i, g] of games.entries()) {
      await tx`
        insert into tournament_games (match_id, game_no, winner_id, a_faction, b_faction)
        values (${matchId}, ${i + 1}, ${winners[i]}, ${g.aFaction}, ${g.bFaction})
        on conflict (match_id, game_no) do update set
          winner_id = excluded.winner_id, a_faction = excluded.a_faction, b_faction = excluded.b_faction`;
    }
    const dropped = await tx<{ replay_key: string | null }[]>`
      delete from tournament_games where match_id = ${matchId} and game_no > ${games.length}
      returning replay_key`;
    const droppedKeys = dropped.flatMap((d) => (d.replay_key ? [d.replay_key] : []));
    await tx`
      update tournament_matches set state = 'reported', reported_by = ${me.playerId}, reported_at = now(),
        updated_at = now()
      where id = ${matchId}`;
    if (director) return fromSync(await finalizeMatch(tx, t, matchId, 'director'), droppedKeys);
    return { replayKeys: droppedKeys };
  });
}

// The opponent (or the director) accepts the report: it becomes the result.
export async function confirmReport(me: Me, matchId: string): Promise<MatchOutcome> {
  return withMatch(matchId, async (tx, t, m) => {
    requireRunning(t);
    const director = isDirector(me, t);
    const opponent = sideOf(me, m) !== null && m.reported_by !== me.playerId;
    if (director ? !['reported', 'disputed'].includes(m.state) : m.state !== 'reported') {
      throw new Error('There’s no report waiting here.');
    }
    if (!opponent && !director) throw new Error('Your opponent confirms your report, not you.');
    return fromSync(await finalizeMatch(tx, t, matchId, director && !opponent ? 'director' : 'players'));
  });
}

// The opponent disagrees: the director decides (or either player reports
// again). The reason goes into the match thread.
export async function disputeReport(me: Me, matchId: string, reason: string): Promise<void> {
  await withMatch(matchId, async (tx, t, m) => {
    requireRunning(t);
    if (m.state !== 'reported') throw new Error('There’s no report waiting here.');
    if (sideOf(me, m) === null || m.reported_by === me.playerId) {
      throw new Error('Only the reporter’s opponent can dispute a report.');
    }
    await tx`update tournament_matches set state = 'disputed', updated_at = now() where id = ${matchId}`;
    await tx`
      insert into tournament_messages (match_id, author_id, body)
      values (${matchId}, ${me.playerId}, ${`Disputed the reported result${reason ? `: ${reason}` : '.'}`})`;
  });
}

// ---- scheduling ------------------------------------------------------------------

// Offers the opponent one to five times. Replaces any open offer, from either
// player: a counter-proposal is just a new offer.
export async function proposeTimes(me: Me, matchId: string, slots: Date[]): Promise<void> {
  await withMatch(matchId, async (tx, t, m) => {
    requireRunning(t);
    if (!sideOf(me, m)) throw new Error('Only the two players can arrange this match.');
    if (m.state !== 'ready') throw new Error('This match isn’t waiting to be played.');
    const unique = [...new Set(slots.map((d) => d.getTime()))].sort((x, y) => x - y);
    if (unique.length < 1 || unique.length > 5) throw new Error('Offer between one and five times.');
    if (unique[0] < Date.now()) throw new Error('Times have to be in the future.');
    await tx`update tournament_proposals set status = 'superseded' where match_id = ${matchId} and status = 'open'`;
    await tx`
      insert into tournament_proposals (match_id, proposer_id, slots)
      values (${matchId}, ${me.playerId}, ${unique.map((ms) => new Date(ms).toISOString())}::timestamptz[])`;
  });
}

async function withProposal<T>(
  proposalId: string,
  fn: (
    tx: Tx,
    t: TournamentRow,
    m: MatchRow,
    p: { proposer_id: string; slots: Date[]; status: string },
  ) => Promise<T>,
): Promise<T> {
  const [row] = await sql()<
    { match_id: string }[]
  >`select match_id from tournament_proposals where id = ${proposalId}`;
  if (!row) throw new Error('No such proposal.');
  return withMatch(row.match_id, async (tx, t, m) => {
    const [p] = await tx<{ proposer_id: string; slots: Date[]; status: string }[]>`
      select proposer_id, slots, status from tournament_proposals where id = ${proposalId}`;
    return fn(tx, t, m, p);
  });
}

// The opponent takes one of the offered times: the match's agreed time.
export async function acceptTime(me: Me, proposalId: string, slot: Date): Promise<void> {
  await withProposal(proposalId, async (tx, t, m, p) => {
    requireRunning(t);
    if (!sideOf(me, m) || p.proposer_id === me.playerId) {
      throw new Error('Your opponent answers your offer, not you.');
    }
    if (p.status !== 'open') throw new Error('That offer has been replaced.');
    const chosen = p.slots.find((s) => s.getTime() === slot.getTime());
    if (!chosen) throw new Error('That time wasn’t offered.');
    await tx`update tournament_proposals set status = 'accepted', accepted_slot = ${chosen} where id = ${proposalId}`;
    await tx`update tournament_matches set scheduled_at = ${chosen}, updated_at = now() where id = ${m.id}`;
  });
}

export async function withdrawProposal(me: Me, proposalId: string): Promise<void> {
  await withProposal(proposalId, async (tx, _t, _m, p) => {
    if (p.proposer_id !== me.playerId) throw new Error('Only who offered the times can take them back.');
    if (p.status !== 'open') return;
    await tx`update tournament_proposals set status = 'superseded' where id = ${proposalId}`;
  });
}

// ---- the thread ------------------------------------------------------------------

export async function postMessage(me: Me, matchId: string, body: string): Promise<void> {
  await withMatch(matchId, async (tx, t, m) => {
    if (!sideOf(me, m) && !isDirector(me, t))
      throw new Error('Only the two players and the director can post here.');
    if (t.status === 'cancelled') throw new Error('This tournament was cancelled.');
    await tx`insert into tournament_messages (match_id, author_id, body) values (${matchId}, ${me.playerId}, ${body})`;
  });
}

// Authors can take back their own messages; the director can remove anyone's.
export async function deleteMessage(me: Me, messageId: string): Promise<void> {
  const [row] = await sql()<
    { match_id: string }[]
  >`select match_id from tournament_messages where id = ${messageId}`;
  if (!row) throw new Error('No such message.');
  await withMatch(row.match_id, async (tx, t) => {
    const [msg] = await tx<
      { author_id: string }[]
    >`select author_id from tournament_messages where id = ${messageId}`;
    if (msg.author_id !== me.playerId && !isDirector(me, t)) throw new Error('That isn’t your message.');
    await tx`
      update tournament_messages set deleted_at = now(), deleted_by = ${me.playerId}
      where id = ${messageId} and deleted_at is null`;
  });
}

// ---- replays ---------------------------------------------------------------------

// One object per game, overwritten by a new upload, so nothing is orphaned.
const replayKey = (matchId: string, gameNo: number) =>
  `tournament-replays/${matchId}/game-${gameNo}.sanreplay`;

async function requireReplayTarget(me: Me, matchId: string, gameNo: number): Promise<void> {
  const [row] = await sql()<
    { host_id: string; player_a: string | null; player_b: string | null; has_game: boolean }[]
  >`
    select t.host_id, m.player_a, m.player_b,
           exists (select 1 from tournament_games g where g.match_id = m.id and g.game_no = ${gameNo}) as has_game
    from tournament_matches m
    join tournament_stages s on s.id = m.stage_id join tournaments t on t.id = s.tournament_id
    where m.id = ${matchId}`;
  if (!row) throw new Error('No such match.');
  if (!sideOf(me, row) && !isDirector(me, row))
    throw new Error('Only the two players or the director can add replays.');
  if (!row.has_game) throw new Error('Report the result before adding its replays.');
}

export async function startReplayUpload(
  me: Me,
  matchId: string,
  gameNo: number,
  sizeBytes: number,
): Promise<{ putUrl: string }> {
  await requireReplayTarget(me, matchId, gameNo);
  if (sizeBytes > REPLAY_MAX_BYTES) throw new Error('Replays can be at most 30 MB.');
  const key = replayKey(matchId, gameNo);
  await sql()`
    update tournament_games set replay_key = ${key}, replay_uploader = ${me.playerId},
      replay_status = coalesce(replay_status, 'pending')
    where match_id = ${matchId} and game_no = ${gameNo}`;
  return { putUrl: await presign('PUT', key, UPLOAD_URL_TTL_S) };
}

export async function finishReplayUpload(
  me: Me,
  matchId: string,
  gameNo: number,
  fileName: string,
): Promise<void> {
  await requireReplayTarget(me, matchId, gameNo);
  const key = replayKey(matchId, gameNo);
  const size = await objectSize(key);
  if (!size) throw new Error('The upload didn’t arrive. Try again.');
  if (size > REPLAY_MAX_BYTES) {
    await deleteObject(key);
    throw new Error('Replays can be at most 30 MB.');
  }
  await sql()`
    update tournament_games set replay_status = 'ready', replay_bytes = ${size},
      replay_name = ${safeReplayName(fileName)}
    where match_id = ${matchId} and game_no = ${gameNo} and replay_key = ${key}`;
}

// A replay to download, for anyone once the match is decided; before that,
// for the two players and the director.
export async function replayDownload(
  me: Me | null,
  matchId: string,
  gameNo: number,
): Promise<{ key: string; fileName: string } | null> {
  const [row] = await sql()<
    {
      host_id: string;
      player_a: string | null;
      player_b: string | null;
      state: string;
      replay_key: string | null;
      replay_name: string | null;
      replay_status: string | null;
    }[]
  >`
    select t.host_id, m.player_a, m.player_b, m.state, g.replay_key, g.replay_name, g.replay_status
    from tournament_games g join tournament_matches m on m.id = g.match_id
    join tournament_stages s on s.id = m.stage_id join tournaments t on t.id = s.tournament_id
    where g.match_id = ${matchId} and g.game_no = ${gameNo}`;
  if (!row?.replay_key || row.replay_status !== 'ready') return null;
  if (row.state !== 'final' && !sideOf(me, row) && !isDirector(me, row)) return null;
  return { key: row.replay_key, fileName: row.replay_name ?? `game-${gameNo}.sanreplay` };
}

// ---- reading -----------------------------------------------------------------------

interface PlayerRow {
  id: string;
  steam_id: string;
  name: string;
  avatar_url: string | null;
  discord_handle: string | null;
  timezone: string | null;
}

const ref = (p: PlayerRow): PlayerRef => ({
  id: p.id,
  steamId: p.steam_id,
  name: p.name,
  avatarUrl: p.avatar_url,
});

export async function loadMatch(me: Me | null, matchId: string): Promise<MatchPageView | null> {
  const db = sql();
  const [m] = await db<
    (MatchRow & {
      tournament_id: string;
      slug: string;
      title: string;
      status: TournamentRow['status'];
      host_id: string;
      stage_no: number;
      format: StageFormat;
      settings: StageSettings;
    })[]
  >`
    select m.*, t.id as tournament_id, t.slug, t.title, t.status, t.host_id,
           s.stage_no, s.format, s.settings
    from tournament_matches m
    join tournament_stages s on s.id = m.stage_id join tournaments t on t.id = s.tournament_id
    where m.id = ${matchId}`;
  if (!m) return null;
  const director = isDirector(me, m);
  if (m.status === 'draft' && !director) return null;
  const side = sideOf(me, m);
  const insider = side !== null || director;

  const [{ stages }] = await db<{ stages: number }[]>`
    select count(*)::int as stages from tournament_stages where tournament_id = ${m.tournament_id}`;
  const [{ rounds }] = await db<{ rounds: number }[]>`
    select max(round)::int as rounds from tournament_matches where stage_id = ${m.stage_id} and side = ${m.side}`;
  const [round] = await db<{ best_of: number; deadline: Date | null }[]>`
    select best_of, deadline from tournament_rounds where stage_id = ${m.stage_id} and side = ${m.side}
      and round = ${m.round}`;
  const maps = await db<
    { game_no: number; official_map: string | null; map_version_id: string | null; map_name: string | null }[]
  >`
    select rm.game_no, rm.official_map, rm.map_version_id, tm.name as map_name
    from tournament_round_maps rm
    left join tournament_map_versions v on v.id = rm.map_version_id
    left join tournament_maps tm on tm.id = v.map_id
    where rm.stage_id = ${m.stage_id} and rm.side = ${m.side} and rm.round = ${m.round}
    order by rm.game_no`;

  const players = new Map<string, PlayerRow>();
  const ids = [m.player_a, m.player_b].filter((x): x is string => x !== null);
  const games = await db<
    {
      game_no: number;
      winner_id: string;
      a_faction: string | null;
      b_faction: string | null;
      replay_status: 'pending' | 'ready' | null;
      replay_bytes: number | null;
      replay_name: string | null;
    }[]
  >`
    select game_no, winner_id, a_faction, b_faction, replay_status, replay_bytes, replay_name
    from tournament_games where match_id = ${matchId} order by game_no`;
  const proposals = insider
    ? await db<
        {
          id: string;
          proposer_id: string;
          slots: Date[];
          status: ProposalView['status'];
          accepted_slot: Date | null;
          created_at: Date;
        }[]
      >`
        select * from tournament_proposals where match_id = ${matchId} order by created_at`
    : [];
  const messages = insider
    ? await db<
        {
          id: string;
          author_id: string;
          body: string;
          created_at: Date;
          deleted_at: Date | null;
          deleted_by: string | null;
        }[]
      >`
        select * from tournament_messages where match_id = ${matchId} order by created_at`
    : [];
  for (const msg of messages) ids.push(msg.author_id);
  if (ids.length) {
    for (const p of await db<PlayerRow[]>`
      select id, steam_id, coalesce(display_name, persona_name) as name, avatar_url, discord_handle, timezone
      from players where id in ${db([...new Set(ids)])}`) {
      players.set(p.id, p);
    }
  }
  const playerView = (id: string | null): MatchPlayerView | null => {
    const p = id ? players.get(id) : undefined;
    if (!p) return null;
    return {
      ...ref(p),
      discordHandle: insider ? p.discord_handle : null,
      timezone: insider ? p.timezone : null,
    };
  };

  const running = m.status === 'active';
  const open = OPEN.includes(m.state) && m.player_a !== null && m.player_b !== null;
  // A report waiting on confirmation shows to everyone; it isn't secret, and
  // a dispute is about it.
  const gameViews: GameView[] = games.map((g) => ({
    gameNo: g.game_no,
    winnerId: g.winner_id,
    aFaction: g.a_faction,
    bFaction: g.b_faction,
    replay: g.replay_status
      ? { status: g.replay_status, sizeBytes: g.replay_bytes, fileName: g.replay_name }
      : null,
  }));
  const messageViews: MessageView[] = messages.map((msg) => ({
    id: msg.id,
    author: ref(players.get(msg.author_id)!),
    body: msg.deleted_at ? null : msg.body,
    createdAt: msg.created_at.toISOString(),
    deletedByDirector: msg.deleted_at !== null && msg.deleted_by !== msg.author_id,
  }));
  const mapViews: RoundMapView[] = maps.map((x) => ({
    gameNo: x.game_no,
    officialMap: x.official_map,
    mapVersionId: x.map_version_id,
    mapName: x.official_map ?? x.map_name,
  }));

  return {
    tournament: { id: m.tournament_id, slug: m.slug, title: m.title, status: m.status },
    stage: { stageNo: m.stage_no, format: m.format, stages },
    match: {
      id: m.id,
      key: m.key,
      side: m.side,
      round: m.round,
      order: m.ord,
      group: m.group_no,
      a: playerView(m.player_a),
      b: playerView(m.player_b),
      state: m.state,
      winnerId: m.winner_id,
      aGames: m.a_games,
      bGames: m.b_games,
      scheduledAt: m.scheduled_at?.toISOString() ?? null,
      deadline: (m.extended_to ?? round?.deadline)?.toISOString() ?? null,
    },
    roundsInSide: rounds ?? m.round,
    bestOf: round?.best_of ?? m.settings.bestOf ?? 1,
    maps: mapViews,
    a: playerView(m.player_a),
    b: playerView(m.player_b),
    games: gameViews,
    reportedBy: m.reported_by,
    reportedAt: m.reported_at?.toISOString() ?? null,
    autoConfirmAt:
      m.state === 'reported' && m.reported_at
        ? new Date(m.reported_at.getTime() + AUTO_CONFIRM_MS).toISOString()
        : null,
    decidedBy: m.decided_by,
    finalAt: m.final_at?.toISOString() ?? null,
    extended: m.extended_to !== null,
    proposals: proposals.map((p) => ({
      id: p.id,
      proposerId: p.proposer_id,
      slots: p.slots.map((s) => s.toISOString()),
      status: p.status,
      acceptedSlot: p.accepted_slot?.toISOString() ?? null,
      createdAt: p.created_at.toISOString(),
    })),
    messages: messageViews,
    me: {
      side,
      isDirector: director,
      canReport: running && open && (side !== null || director),
      canConfirm:
        running &&
        ((m.state === 'reported' && side !== null && m.reported_by !== me?.playerId) ||
          (director && (m.state === 'reported' || m.state === 'disputed'))),
      canDispute: running && m.state === 'reported' && side !== null && m.reported_by !== me?.playerId,
      canSchedule: running && m.state === 'ready' && side !== null,
      canTalk: insider && m.status !== 'cancelled',
      canUploadReplays: insider && games.length > 0,
      canDecide:
        director &&
        (running || m.status === 'finished') &&
        [...OPEN, 'final'].includes(m.state) &&
        m.player_a !== null &&
        m.player_b !== null,
      canExtend: director && running && open,
    },
  };
}

// The signed-in player's open matches in running tournaments, and what each
// is waiting on.
export async function myMatches(me: Me): Promise<MyMatchView[]> {
  const db = sql();
  const rows = await db<
    (MatchRow & {
      slug: string;
      title: string;
      deadline: Date | null;
      open_offer_from: string | null;
    })[]
  >`
    select m.*, t.slug, t.title, coalesce(m.extended_to, r.deadline) as deadline,
           (select p.proposer_id from tournament_proposals p
             where p.match_id = m.id and p.status = 'open' limit 1) as open_offer_from
    from tournament_matches m
    join tournament_stages s on s.id = m.stage_id join tournaments t on t.id = s.tournament_id
    left join tournament_rounds r on r.stage_id = m.stage_id and r.side = m.side and r.round = m.round
    where t.status = 'active' and m.state in ('ready', 'reported', 'disputed')
      and (m.player_a = ${me.playerId} or m.player_b = ${me.playerId})
    order by coalesce(m.extended_to, r.deadline) nulls last, m.updated_at`;
  const opponentIds = rows.map((m) => (m.player_a === me.playerId ? m.player_b : m.player_a)).filter(Boolean);
  const opponents = new Map<string, PlayerRef>();
  if (opponentIds.length) {
    for (const p of await db<PlayerRow[]>`
      select id, steam_id, coalesce(display_name, persona_name) as name, avatar_url, null as discord_handle,
             null as timezone
      from players where id in ${db(opponentIds as string[])}`) {
      opponents.set(p.id, ref(p));
    }
  }
  return rows.map((m) => {
    const opponentId = m.player_a === me.playerId ? m.player_b : m.player_a;
    const waitingOnMe: MyMatchView['waitingOnMe'] =
      m.state === 'reported' && m.reported_by !== me.playerId
        ? 'confirm'
        : m.state === 'ready' && m.open_offer_from && m.open_offer_from !== me.playerId
          ? 'schedule'
          : m.state === 'ready' && m.scheduled_at && m.scheduled_at.getTime() < Date.now()
            ? 'report'
            : null;
    return {
      matchId: m.id,
      tournament: { slug: m.slug, title: m.title },
      opponent: opponentId ? (opponents.get(opponentId) ?? null) : null,
      state: m.state,
      deadline: m.deadline?.toISOString() ?? null,
      scheduledAt: m.scheduled_at?.toISOString() ?? null,
      waitingOnMe,
    };
  });
}

// Decided matches with replays, newest first, for /replays: public once the
// result stands, like the download route.
const REPLAY_PAGE = 30;
export async function tournamentReplays(
  page: number,
): Promise<{ rows: TournamentReplayRow[]; hasMore: boolean }> {
  const db = sql();
  const matches = await db<
    (MatchRow & {
      slug: string;
      title: string;
      stage_no: number;
      stages: number;
      format: StageFormat;
      rounds: number;
    })[]
  >`
    select m.*, t.slug, t.title, s.stage_no, s.format,
           (select count(*) from tournament_stages x where x.tournament_id = t.id)::int as stages,
           (select max(x.round) from tournament_matches x where x.stage_id = m.stage_id and x.side = m.side)::int
             as rounds
    from tournament_matches m
    join tournament_stages s on s.id = m.stage_id join tournaments t on t.id = s.tournament_id
    where m.state = 'final' and t.status in ('active', 'finished')
      and exists (select 1 from tournament_games g where g.match_id = m.id and g.replay_status = 'ready')
    order by m.final_at desc nulls last, m.id
    limit ${REPLAY_PAGE + 1} offset ${page * REPLAY_PAGE}`;
  const shown = matches.slice(0, REPLAY_PAGE);
  if (!shown.length) return { rows: [], hasMore: false };

  const ids = shown.map((m) => m.id);
  const games = await db<
    {
      match_id: string;
      game_no: number;
      replay_name: string | null;
      replay_bytes: number | null;
      map_name: string | null;
    }[]
  >`
    select g.match_id, g.game_no, g.replay_name, g.replay_bytes,
           coalesce(rm.official_map, tm.name) as map_name
    from tournament_games g
    join tournament_matches m on m.id = g.match_id
    left join tournament_round_maps rm
      on rm.stage_id = m.stage_id and rm.side = m.side and rm.round = m.round and rm.game_no = g.game_no
    left join tournament_map_versions v on v.id = rm.map_version_id
    left join tournament_maps tm on tm.id = v.map_id
    where g.match_id in ${db(ids)} and g.replay_status = 'ready'
    order by g.game_no`;
  const players = new Map<string, PlayerRef>();
  for (const p of await db<PlayerRow[]>`
    select id, steam_id, coalesce(display_name, persona_name) as name, avatar_url, null as discord_handle,
           null as timezone
    from players where id in ${db([...new Set(shown.flatMap((m) => [m.player_a!, m.player_b!]))])}`) {
    players.set(p.id, ref(p));
  }

  const rows = shown.flatMap((m): TournamentReplayRow[] => {
    const a = players.get(m.player_a!);
    const b = players.get(m.player_b!);
    if (!a || !b) return [];
    const parts = [
      ...(m.stages > 1 ? [`Stage ${m.stage_no}`] : []),
      ...(m.group_no !== null ? [`Group ${m.group_no}`] : []),
      roundLabel(m.format, m.side, m.round, m.rounds),
    ];
    return [
      {
        matchId: m.id,
        tournament: { slug: m.slug, title: m.title },
        label: parts.join(' · '),
        a,
        b,
        playedAt: (m.final_at ?? new Date()).toISOString(),
        games: games
          .filter((g) => g.match_id === m.id)
          .map((g) => ({
            gameNo: g.game_no,
            mapName: g.map_name,
            fileName: g.replay_name ?? `game-${g.game_no}.sanreplay`,
            sizeBytes: g.replay_bytes,
          })),
      },
    ];
  });
  return { rows, hasMore: matches.length > REPLAY_PAGE };
}
