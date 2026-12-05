// Shared shapes for the tournament engine (docs/tournaments-plan.md).
//
// The engine is pure: a stage's structure is generated once from its player
// count, and every view of it (who plays whom, what's open, who's out,
// standings) is DERIVED from the stored results each time. Nothing here
// mutates. That's what makes director overrides safe: change a result,
// re-derive, and any later result whose players no longer match comes back
// as stale for the server to reset.

export type PlayerId = string;

// Where a match slot's player comes from. Seeds are 1-based; a seed beyond
// the player count is an empty slot (a bye).
export type Slot =
  { from: 'seed'; seed: number } | { from: 'winner'; match: string } | { from: 'loser'; match: string };

export type BracketSide = 'winners' | 'losers' | 'grand-final' | 'third-place';

export interface EliminationMatch {
  id: string;
  side: BracketSide;
  round: number; // 1-based within its side
  order: number; // 1-based within its round, top to bottom
  a: Slot;
  b: Slot;
  // The grand-final reset: only played when the lower-bracket player (slot b
  // of `resetOf`) wins it.
  resetOf?: string;
  // Placement tiers: a player who finishes in this match gets this tier;
  // final places count the players on higher tiers. Unset = this match's
  // loser plays on (drops to the losers bracket, or to the 3rd-place match).
  loserTier?: number;
  winnerTier?: number;
}

export interface EliminationBracket {
  format: 'single' | 'double';
  size: number; // bracket size, a power of 2 ≥ player count
  players: number;
  matches: EliminationMatch[]; // in dependency order: sources before users
}

// A stored series result. Carries the two players it was played between, so a
// result left behind by an override (the slot now holds someone else) is
// detectable as stale rather than silently applied to the wrong pairing.
// winner null = double disqualification: both players are out.
export interface MatchResult {
  a: PlayerId;
  b: PlayerId;
  winner: PlayerId | null;
  aGames: number;
  bGames: number;
}

export type Results = Readonly<Record<string, MatchResult>>;

// pending:  a slot still waits on an earlier match
// ready:    both players known, no (valid) result yet: to be played
// done:     played (or forfeited) and recorded
// bye:      one slot empty: the other player goes through unplayed
// void:     both slots empty: nobody comes out of it
// skipped:  a grand-final reset that wasn't needed
export type MatchStatus = 'pending' | 'ready' | 'done' | 'bye' | 'void' | 'skipped';

// undefined = not known yet; null = known to be nobody (bye/void/dq).
export type Occupant = PlayerId | null | undefined;

export interface ResolvedMatch {
  match: EliminationMatch;
  a: Occupant;
  b: Occupant;
  status: MatchStatus;
  winner: Occupant;
  loser: Occupant;
  result?: MatchResult;
  // Set when the match went through unplayed because this player withdrew.
  forfeitedBy?: PlayerId;
}

export interface Placement {
  player: PlayerId;
  place: number; // shared by tied players: 1, 2, 3, 3, 5, 5, 5, 5…
}

// One pairing of a round-robin or Swiss round. b null = a bye.
export interface Pairing {
  id: string;
  round: number;
  a: PlayerId;
  b: PlayerId | null;
}

export interface StandingRow {
  player: PlayerId;
  played: number;
  wins: number;
  losses: number;
  gamesWon: number;
  gamesLost: number;
  // Swiss only: points (match wins incl. byes) and Buchholz.
  points?: number;
  buchholz?: number;
}
