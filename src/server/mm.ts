// Server side of the mod-facing matchmaking API (src/routes/api.mm.*):
// bearer sessions minted from Steam tickets, the lazy sweep, and the match
// object the mod acts on. Server only — touches the database and node:crypto.
//
// Written for round trips: the match object is one query, the sweep is one
// statement.

import { createHash, randomBytes } from 'node:crypto';
import { sql } from './db';
import { fetchPersona, verifyWebApiTicket } from './steam';
import {
  deriveMmStatus,
  SESSION_TTL_H,
  TICKET_IDENTITY,
  type Faction,
  type MmMode,
  type ModMatch,
} from '../lib/mm';

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const bad = (status: number, message: string) => json(status, { error: message });

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export interface ModPlayer {
  playerId: string;
  steamId: string;
  personaName: string;
}

// Verifies the ticket with Steam, makes sure the player exists (a mod user
// may play a match before ever signing in on the site) and mints a token.
// `identity` is the string the ticket was minted with: the mod's, or the
// game's own for ranked v2 (RANKED_TICKET_IDENTITY).
export async function mintSession(
  ticket: string,
  identity: string = TICKET_IDENTITY,
): Promise<{ token: string; player: ModPlayer; expiresAt: Date } | null> {
  const steamId = await verifyWebApiTicket(ticket, identity);
  if (!steamId) return null;

  const persona = await fetchPersona(steamId);
  const [player] = await sql()<{ id: string; persona_name: string; banned_at: Date | null }[]>`
    insert into players (steam_id, persona_name, avatar_url)
    values (${steamId}, ${persona.personaName}, ${persona.avatarUrl})
    on conflict (steam_id) do update set last_seen_at = now()
    returning id, coalesce(display_name, persona_name) as persona_name, banned_at`;
  if (!player || player.banned_at) return null;
  return issueToken({ playerId: player.id, steamId, personaName: player.persona_name });
}

async function issueToken(player: ModPlayer): Promise<{ token: string; player: ModPlayer; expiresAt: Date }> {
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_H * 3_600_000);
  await sql()`
    with tidy as (delete from mm_sessions where expires_at < now())
    insert into mm_sessions (token_hash, player_id, expires_at)
    values (${hash(token)}, ${player.playerId}, ${expiresAt})`;
  return { token, player, expiresAt };
}

// Test environments only: lets one machine and one Steam account play both
// sides of a ranked match. On when RANKED_DEV_LOGIN=1, and never on a
// production deployment whatever the flag says.
export function devLoginEnabled(): boolean {
  return process.env.RANKED_DEV_LOGIN === '1' && process.env.VERCEL_ENV !== 'production';
}

// A session for a made-up player (no Steam check). Callers check
// devLoginEnabled() first.
export async function mintDevSession(
  steamId: string,
  name: string,
): Promise<{ token: string; player: ModPlayer; expiresAt: Date } | null> {
  if (!devLoginEnabled()) return null;
  const [player] = await sql()<{ id: string; persona_name: string; banned_at: Date | null }[]>`
    insert into players (steam_id, persona_name)
    values (${steamId}, ${name})
    on conflict (steam_id) do update set persona_name = excluded.persona_name, last_seen_at = now()
    returning id, coalesce(display_name, persona_name) as persona_name, banned_at`;
  if (!player || player.banned_at) return null;
  return issueToken({ playerId: player.id, steamId, personaName: player.persona_name });
}

// The player behind `Authorization: Bearer <token>`, or null (→ 401, and the
// mod re-mints).
export async function authenticate(request: Request): Promise<ModPlayer | null> {
  const header = request.headers.get('authorization') ?? '';
  const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(header);
  if (!m) return null;
  const [row] = await sql()<{ id: string; steam_id: string; persona_name: string }[]>`
    select p.id, p.steam_id, coalesce(p.display_name, p.persona_name) as persona_name
    from mm_sessions s join players p on p.id = s.player_id
    where s.token_hash = ${hash(m[1])} and s.expires_at > now() and p.banned_at is null`;
  return row ? { playerId: row.id, steamId: row.steam_id, personaName: row.persona_name } : null;
}

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// readJson with a size cap, for the upload endpoints: a declared length over
// the cap is refused before reading, and a body without one is measured.
export async function readJsonCapped(
  request: Request,
  maxBytes: number,
): Promise<{ body: Record<string, unknown> } | { status: 400 | 413 }> {
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) return { status: 413 };
  const text = await request.text().catch(() => null);
  if (text === null) return { status: 400 };
  if (Buffer.byteLength(text) > maxBytes) return { status: 413 };
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' ? { body: body as Record<string, unknown> } : { status: 400 };
  } catch {
    return { status: 400 };
  }
}

// Everything time-driven, in one round trip: overdue auto-confirms and the
// auto-launch countdowns/timeouts. Called from every poll-shaped entry point.
export async function sweepAll(): Promise<void> {
  await sql()`select sweep_all()`;
}

// ---- the match object the mod sees -----------------------------------------
// The shape itself (ModMatch) lives in src/lib/mm.ts: the match room carries
// one too, to push over the local bridge.

// The columns toModMatch reads — a subset of both the poll query below and
// match-data's MatchRow, so either can feed it.
export interface ModMatchSource {
  id: string;
  status: 'in_progress' | 'reported' | 'completed' | 'disputed' | 'cancelled';
  mm_mode: MmMode;
  mm_status: 'countdown' | 'launch' | 'cancelled' | 'failed' | null;
  map_name: string;
  map_path: string | null;
  host_player_id: string;
  session_id: string | null;
  countdown_ends_at: Date | string | null;
  cancelled_by: string | null;
  mm_reason: string | null;
}

export interface ModMatchPlayer {
  player_id: string;
  steam_id: string;
  persona_name: string;
  faction: Faction | null;
  slot: number | null;
}

interface ModMatchRow extends ModMatchSource {
  players: ModMatchPlayer[]; // json_agg
}

// The match row with its players folded in, so one query answers a poll.
const MATCH_SELECT = `
  select m.id, m.status, m.mm_mode, m.mm_status, m.map_name, m.map_path, m.host_player_id,
         m.session_id, m.countdown_ends_at, m.cancelled_by, m.mm_reason,
         (select json_agg(json_build_object(
            'player_id', mp.player_id, 'steam_id', p.steam_id,
            'persona_name', coalesce(p.display_name, p.persona_name),
            'faction', mp.faction, 'slot', mp.slot))
          from match_participants mp join players p on p.id = mp.player_id
          where mp.match_id = m.id) as players
  from matches m`;

export async function loadModMatch(matchId: string, mySteamId: string): Promise<ModMatch | null> {
  const [m] = await sql().unsafe<ModMatchRow[]>(`${MATCH_SELECT} where m.id = $1`, [matchId]);
  return m ? toModMatch(m, m.players ?? [], mySteamId) : null;
}

// Only ever a 1v1 with both players present; anything else is null.
export function toModMatch(m: ModMatchSource, players: ModMatchPlayer[], mySteamId: string): ModMatch | null {
  const host = players.find((p) => p.player_id === m.host_player_id);
  const joiner = players.find((p) => p.player_id !== m.host_player_id);
  if (!host || !joiner || players.length !== 2) return null;

  const factions: Record<string, Faction> = {};
  const slots: Record<string, number> = {};
  for (const p of players) {
    if (p.faction) factions[p.steam_id] = p.faction;
    if (p.slot) slots[p.steam_id] = p.slot;
  }
  const cancelledBy = players.find((p) => p.player_id === m.cancelled_by);
  const opponent = players.find((p) => p.steam_id !== mySteamId) ?? joiner;

  return {
    id: m.id,
    mode: m.mm_mode,
    status: deriveMmStatus({ status: m.status, mmMode: m.mm_mode, mmStatus: m.mm_status }),
    host: host.steam_id,
    joiner: joiner.steam_id,
    opponent: { steamId: opponent.steam_id, name: opponent.persona_name },
    map: m.map_path,
    mapName: m.map_name,
    factions,
    slots,
    sessionId: m.session_id,
    countdownEndsAt: m.countdown_ends_at ? new Date(m.countdown_ends_at).toISOString() : null,
    cancelledBy: cancelledBy?.steam_id ?? null,
    reason: m.mm_reason,
  };
}

export async function isParticipant(matchId: string, playerId: string): Promise<boolean> {
  const rows = await sql()`
    select 1 from match_participants where match_id = ${matchId} and player_id = ${playerId}`;
  return rows.length > 0;
}

export const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v);

// Vercel logs: a poll that took long enough to matter to a 5 s poller.
export function logSlow(what: string, startedAt: number, extra = ''): void {
  const ms = Date.now() - startedAt;
  if (ms > 1500) console.warn(`[mm] slow ${what}: ${ms} ms ${extra}`.trim());
}
