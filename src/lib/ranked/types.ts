// The shapes ranked v2 hands out: to the game (docs/ranked-v2-game-spec.md)
// and to the site's own pages. Client-safe.

import type { Faction } from '../mm';
import type { TierId } from './tiers';

export const API_VERSION = 1;

// The identity the game mints its Steam web-API tickets with for /api/v2.
export const RANKED_TICKET_IDENTITY = 'sanctuarydb-ranked';

export const QUEUE_FACTIONS = ['EDA', 'Chosen', 'Guard', 'Random'] as const;
export type QueueFaction = (typeof QUEUE_FACTIONS)[number];
export const isQueueFaction = (v: unknown): v is QueueFaction =>
  typeof v === 'string' && (QUEUE_FACTIONS as readonly string[]).includes(v);

export interface SeasonView {
  id: number;
  name: string;
  startsAt: string;
  endsAt: string;
  minBuild: number | null;
  placementGames: number;
}

export interface RankView {
  tier: TierId | null;
  tierName: string | null;
  division: number | null;
  label: string | null;
  lp: number | null;
  placed: boolean;
  placementsLeft: number;
  wins: number;
  losses: number;
  position: number | null; // on the season leaderboard, 1-based
  protectedGames: number;
}

export interface GlobalView {
  rating: number;
  games: number;
  provisional: boolean;
}

export interface LockoutView {
  until: string;
  offenses: number;
}

export const MATCH_PHASES = [
  'accept',
  'lobby',
  'joining',
  'launching',
  'playing',
  'reporting',
  'completed',
  'disputed',
  'voided',
  'cancelled',
] as const;
export type MatchPhase = (typeof MATCH_PHASES)[number];
export const FINAL_PHASES: readonly MatchPhase[] = ['completed', 'voided', 'cancelled'];
export const PRE_PLAY_PHASES: readonly MatchPhase[] = ['accept', 'lobby', 'joining', 'launching'];

export interface MatchResultView {
  won: boolean;
  lpDelta: number | null;
  before: { label: string; lp: number } | null;
  after: { label: string; lp: number } | null;
  promoted: boolean;
  demoted: boolean;
  placement: { played: number; of: number; placedAt?: string } | null;
}

export interface MatchPlayerView {
  steamId: string;
  name: string;
  faction: Faction;
  slot: number;
  accepted: boolean;
  isHost: boolean;
}

// The match as the game sees it.
export interface GameMatchView {
  id: string;
  phase: MatchPhase;
  deadline: string | null;
  map: { name: string; path: string };
  lobbyId: string | null;
  you: { steamId: string; isHost: boolean; accepted: boolean };
  players: MatchPlayerView[];
  reason: string | null;
  result: MatchResultView | null;
}

export interface QueueStateView {
  apiVersion: number;
  state: 'idle' | 'queued' | 'match';
  queue: { joinedAt: string; faction: QueueFaction; inQueue: number } | null;
  match: GameMatchView | null;
  lockout: LockoutView | null;
}

// ---- the site's pages --------------------------------------------------------

export interface RankedStatusView {
  launched: boolean; // any season has started: the cutover has happened
  open: boolean; // a season is running now
  season: SeasonView | null; // the running season, else the latest ended one
  nextSeason: SeasonView | null;
  inQueue: number;
  canPreview: boolean; // the viewer is an admin (sees everything before launch)
}

export interface LeaderboardEntry {
  position: number;
  steamId: string;
  name: string;
  avatarUrl: string | null;
  tier: TierId;
  division: number | null;
  label: string;
  lp: number;
  wins: number;
  losses: number;
}

export interface SeasonHistoryEntry {
  seasonId: number;
  seasonName: string;
  final: { label: string; lp: number; tier: TierId } | null;
  peak: { label: string; lp: number; tier: TierId } | null;
  wins: number;
  losses: number;
}

export interface PlayerMatchEntry {
  matchId: string;
  at: string;
  seasonId: number;
  phase: MatchPhase;
  won: boolean | null;
  faction: Faction;
  opponent: { steamId: string; name: string; faction: Faction };
  mapName: string;
  lpDelta: number | null;
  rankAfter: string | null;
  durationS: number | null;
  hasReplay: boolean;
}

export interface RankedProfileView {
  steamId: string;
  name: string;
  avatarUrl: string | null;
  season: SeasonView | null;
  rank: RankView | null;
  global: GlobalView | null;
  history: SeasonHistoryEntry[];
  lpHistory: { at: string; position: number; label: string; lp: number }[]; // this season, oldest first
  matches: PlayerMatchEntry[];
}

export interface SiteMatchPlayer {
  steamId: string;
  name: string;
  avatarUrl: string | null;
  faction: Faction;
  slot: number;
  isHost: boolean;
  outcome: 'win' | 'loss' | null;
  rankBefore: string | null;
  lpBefore: number | null;
  rankAfter: string | null;
  lpAfter: number | null;
  lpDelta: number | null;
  promoted: boolean;
  demoted: boolean;
  placementNo: number | null;
  placedAt: string | null;
}

export interface SiteMatchView {
  id: string;
  seasonId: number;
  seasonName: string;
  phase: MatchPhase;
  reason: string | null;
  mapName: string;
  createdAt: string;
  startedAt: string | null;
  settledAt: string | null;
  durationS: number | null;
  settledBy: string | null;
  players: SiteMatchPlayer[];
  replay: { status: 'pending' | 'ready' | 'expired'; sizeBytes: number; fileName: string } | null;
  reports: {
    steamId: string;
    winnerSteamId: string | null;
    durationS: number;
    endReason: string;
    checksum: string | null;
  }[];
}
