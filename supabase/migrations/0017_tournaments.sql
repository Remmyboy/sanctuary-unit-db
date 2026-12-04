-- Tournaments (docs/tournaments-plan.md): hosts, signups, stages, matches
-- played and reported by hand, a shared map library, and a `tournament`
-- rating that feeds the overall rating like any mode does.
--
-- Additive only: nothing the ladder reads changes shape. The engine that
-- turns stages into matches is TypeScript (src/lib/tournament); the database
-- stores its inputs (seeds, results) and the match rows it last derived.

-- ---- people -----------------------------------------------------------------

alter table players add column is_host boolean not null default false;
-- Required to sign up for a tournament; kept on the player so it's asked once.
alter table players add column discord_handle text
  check (discord_handle is null or char_length(discord_handle) between 2 and 40);
alter table players add column timezone text -- IANA, e.g. Europe/London
  check (timezone is null or char_length(timezone) between 1 and 64);

-- ---- the tournament rating ----------------------------------------------------

-- Not a queue: just a row per player, so the games-weighted overall rating
-- (profile, overall leaderboard) takes tournament games in with no changes.
alter table player_ratings drop constraint player_ratings_mode_check;
alter table player_ratings add constraint player_ratings_mode_check
  check (mode in ('1v1', '2v2', '3v3', 'tournament'));

-- ---- map library --------------------------------------------------------------

-- Shared by every host. A map is hidden, never deleted, once a tournament
-- has used it; each re-upload is a new version and tournaments keep the
-- version they picked.
create table tournament_maps (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 80),
  uploader_id uuid not null references players(id),
  hidden      boolean not null default false,
  created_at  timestamptz not null default now()
);

create table tournament_map_versions (
  id          uuid primary key default gen_random_uuid(),
  map_id      uuid not null references tournament_maps(id) on delete cascade,
  version     integer not null,
  object_key  text not null,
  file_name   text not null,
  size_bytes  integer not null,
  sha256      text,
  status      text not null default 'pending' check (status in ('pending', 'ready')),
  created_at  timestamptz not null default now(),
  unique (map_id, version)
);

alter table tournament_maps enable row level security;
alter table tournament_map_versions enable row level security;

-- ---- tournaments --------------------------------------------------------------

create table tournaments (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  host_id          uuid not null references players(id),
  title            text not null check (char_length(title) between 3 and 80),
  status           text not null default 'draft'
                   check (status in ('draft', 'signups', 'checkin', 'seeding', 'active', 'finished', 'cancelled')),
  description      jsonb,          -- the page editor's document (structured, never raw HTML)
  banner_key       text,           -- R2 object for the banner image
  stream_url       text check (stream_url is null or stream_url ~ '^https://'),
  starts_at        timestamptz,    -- advertised only: nothing starts on its own
  signup_cap       integer check (signup_cap is null or signup_cap >= 2),
  checkin_enabled  boolean not null default false,
  checkin_opens_at timestamptz,
  checkin_closes_at timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  finished_at      timestamptz,
  cancelled_at     timestamptz,
  check (not checkin_enabled or (checkin_opens_at is not null and checkin_closes_at > checkin_opens_at))
);

create index tournaments_by_status on tournaments (status, starts_at);
create index tournaments_by_host on tournaments (host_id);

alter table tournaments enable row level security;

-- One row per player who ever signed up. `seed` is the director's working
-- order while the tournament is being seeded (1 = top).
create table tournament_entries (
  tournament_id uuid not null references tournaments(id) on delete cascade,
  player_id     uuid not null references players(id),
  status        text not null default 'registered'
                check (status in ('registered', 'waitlisted', 'withdrawn', 'dropped', 'removed')),
  signed_up_at  timestamptz not null default now(),
  checked_in_at timestamptz,
  seed          integer,
  primary key (tournament_id, player_id)
);

create index tournament_entries_by_player on tournament_entries (player_id);

alter table tournament_entries enable row level security;

-- ---- stages, rounds, maps -----------------------------------------------------

-- settings (jsonb): { thirdPlaceMatch, grandFinalReset, groups, swissRounds,
-- advance (players per group going through), bestOf (default) }.
-- seeds: player ids, best first, fixed when the stage starts.
create table tournament_stages (
  id            uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments(id) on delete cascade,
  stage_no      integer not null check (stage_no >= 1),
  format        text not null check (format in ('single', 'double', 'round_robin', 'swiss')),
  settings      jsonb not null default '{}',
  status        text not null default 'pending' check (status in ('pending', 'seeding', 'active', 'complete')),
  seeds         uuid[],
  started_at    timestamptz,
  completed_at  timestamptz,
  unique (tournament_id, stage_no)
);

alter table tournament_stages enable row level security;

-- Per round: best-of and deadline. `side` separates the two halves of a
-- double-elimination bracket ('winners', 'losers', 'grand-final',
-- 'third-place'); round robin and Swiss use 'main'.
create table tournament_rounds (
  stage_id  uuid not null references tournament_stages(id) on delete cascade,
  side      text not null,
  round     integer not null check (round >= 1),
  best_of   integer not null check (best_of between 1 and 9 and best_of % 2 = 1),
  deadline  timestamptz,
  primary key (stage_id, side, round)
);

-- One map per game of the round, in order: exactly one of an official map
-- (named as the game's lobby shows it) or a library version.
create table tournament_round_maps (
  stage_id       uuid not null,
  side           text not null,
  round          integer not null,
  game_no        integer not null check (game_no >= 1),
  official_map   text check (official_map is null or char_length(official_map) between 1 and 80),
  map_version_id uuid references tournament_map_versions(id),
  primary key (stage_id, side, round, game_no),
  foreign key (stage_id, side, round) references tournament_rounds(stage_id, side, round) on delete cascade,
  check ((official_map is null) <> (map_version_id is null))
);

alter table tournament_rounds enable row level security;
alter table tournament_round_maps enable row level security;

-- ---- matches ------------------------------------------------------------------

-- The engine's view of each match, as last derived, plus the series result.
--   pending   waiting on an earlier match
--   ready     both players known; to be scheduled and played
--   reported  one player reported; the other confirms, or it auto-confirms
--   disputed  the other player disagreed: the director decides
--   final     the result stands (confirmed, auto-confirmed or decided)
--   bye / void / skipped / forfeit   decided without a game
create table tournament_matches (
  id           uuid primary key default gen_random_uuid(),
  stage_id     uuid not null references tournament_stages(id) on delete cascade,
  key          text not null,    -- the engine's id, e.g. 'W2-1', 'L3-2', 'GF1', 'G1-R2-1', 'S3-4'
  side         text not null,
  round        integer not null,
  ord          integer not null,
  group_no     integer,
  player_a     uuid references players(id),
  player_b     uuid references players(id),
  state        text not null default 'pending'
               check (state in ('pending', 'ready', 'reported', 'disputed', 'final', 'bye', 'void', 'skipped', 'forfeit')),
  winner_id    uuid references players(id), -- null with state 'final' = double DQ
  a_games      integer not null default 0,
  b_games      integer not null default 0,
  decided_by   text check (decided_by in ('players', 'auto', 'director')),
  reported_by  uuid references players(id),
  reported_at  timestamptz,
  final_at     timestamptz,
  scheduled_at timestamptz,      -- the agreed time, UTC
  extended_to  timestamptz,      -- the director's extension; null = the round's deadline
  updated_at   timestamptz not null default now(),
  unique (stage_id, key)
);

create index tournament_matches_by_player_a on tournament_matches (player_a) where state in ('ready', 'reported', 'disputed');
create index tournament_matches_by_player_b on tournament_matches (player_b) where state in ('ready', 'reported', 'disputed');

alter table tournament_matches enable row level security;

-- The games of a series as reported. Rating deltas are recorded when the
-- game is rated, so a reset can reverse exactly what was applied.
create table tournament_games (
  match_id        uuid not null references tournament_matches(id) on delete cascade,
  game_no         integer not null check (game_no >= 1),
  winner_id       uuid not null references players(id),
  a_faction       text,
  b_faction       text,
  rated_at        timestamptz,
  a_rating_delta  integer,
  b_rating_delta  integer,
  replay_key      text,
  replay_name     text,
  replay_bytes    integer,
  replay_status   text check (replay_status in ('pending', 'ready')),
  replay_uploader uuid references players(id),
  primary key (match_id, game_no)
);

alter table tournament_games enable row level security;

-- Time proposals: up to five slots; the opponent accepts one or counters
-- (which supersedes this one).
create table tournament_proposals (
  id            uuid primary key default gen_random_uuid(),
  match_id      uuid not null references tournament_matches(id) on delete cascade,
  proposer_id   uuid not null references players(id),
  slots         timestamptz[] not null check (cardinality(slots) between 1 and 5),
  status        text not null default 'open' check (status in ('open', 'accepted', 'superseded')),
  accepted_slot timestamptz,
  created_at    timestamptz not null default now()
);

create index tournament_proposals_by_match on tournament_proposals (match_id, created_at);

alter table tournament_proposals enable row level security;

create table tournament_messages (
  id         uuid primary key default gen_random_uuid(),
  match_id   uuid not null references tournament_matches(id) on delete cascade,
  author_id  uuid not null references players(id),
  body       text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references players(id)
);

create index tournament_messages_by_match on tournament_messages (match_id, created_at);

alter table tournament_messages enable row level security;

-- ---- rating -------------------------------------------------------------------

-- Rates one reported game on the `tournament` rating: plain 1v1 Elo, the
-- same constants as apply_match_result (src/lib/elo.ts applyResult). Rated
-- once: a game with rated_at set is left alone.
create or replace function apply_tournament_game(p_match_id uuid, p_game_no integer)
returns void
language plpgsql
as $$
declare
  v_match  tournament_matches%rowtype;
  v_game   tournament_games%rowtype;
  v_winner record;
  v_loser  record;
  v_expected numeric;
  v_w_after  integer;
  v_l_after  integer;
  v_loser_id uuid;
begin
  select * into v_match from tournament_matches where id = p_match_id;
  select * into v_game from tournament_games where match_id = p_match_id and game_no = p_game_no for update;
  if not found or v_game.rated_at is not null or v_match.player_a is null or v_match.player_b is null then
    return;
  end if;
  v_loser_id := case when v_game.winner_id = v_match.player_a then v_match.player_b else v_match.player_a end;

  insert into player_ratings (player_id, mode) values (v_game.winner_id, 'tournament'), (v_loser_id, 'tournament')
  on conflict do nothing;

  select rating, games_played into v_winner from player_ratings
   where player_id = v_game.winner_id and mode = 'tournament' for update;
  select rating, games_played into v_loser from player_ratings
   where player_id = v_loser_id and mode = 'tournament' for update;

  v_expected := 1 / (1 + power(10, (v_loser.rating - v_winner.rating) / 400.0));
  v_w_after := greatest(100, v_winner.rating
    + round((case when v_winner.games_played < 10 then 40 else 20 end) * (1 - v_expected))::integer);
  v_l_after := greatest(100, v_loser.rating
    - round((case when v_loser.games_played < 10 then 40 else 20 end) * (1 - v_expected))::integer);

  update player_ratings set rating = v_w_after, games_played = games_played + 1, wins = wins + 1
   where player_id = v_game.winner_id and mode = 'tournament';
  update player_ratings set rating = v_l_after, games_played = games_played + 1, losses = losses + 1
   where player_id = v_loser_id and mode = 'tournament';

  update tournament_games set
    rated_at       = now(),
    a_rating_delta = case when v_game.winner_id = v_match.player_a then v_w_after - v_winner.rating else v_l_after - v_loser.rating end,
    b_rating_delta = case when v_game.winner_id = v_match.player_b then v_w_after - v_winner.rating else v_l_after - v_loser.rating end
  where match_id = p_match_id and game_no = p_game_no;
end;
$$;

-- Reverses a rated game exactly as recorded (like admin_delete_match: later
-- games are not recomputed). Used when an override resets a series.
create or replace function revert_tournament_game(p_match_id uuid, p_game_no integer)
returns void
language plpgsql
as $$
declare
  v_match tournament_matches%rowtype;
  v_game  tournament_games%rowtype;
begin
  select * into v_match from tournament_matches where id = p_match_id;
  select * into v_game from tournament_games where match_id = p_match_id and game_no = p_game_no for update;
  if not found or v_game.rated_at is null then
    return;
  end if;
  update player_ratings set
    rating       = rating - coalesce(v_game.a_rating_delta, 0),
    games_played = greatest(0, games_played - 1),
    wins         = greatest(0, wins - case when v_game.winner_id = v_match.player_a then 1 else 0 end),
    losses       = greatest(0, losses - case when v_game.winner_id = v_match.player_a then 0 else 1 end)
  where player_id = v_match.player_a and mode = 'tournament';
  update player_ratings set
    rating       = rating - coalesce(v_game.b_rating_delta, 0),
    games_played = greatest(0, games_played - 1),
    wins         = greatest(0, wins - case when v_game.winner_id = v_match.player_b then 1 else 0 end),
    losses       = greatest(0, losses - case when v_game.winner_id = v_match.player_b then 0 else 1 end)
  where player_id = v_match.player_b and mode = 'tournament';
  update tournament_games set rated_at = null, a_rating_delta = null, b_rating_delta = null
   where match_id = p_match_id and game_no = p_game_no;
end;
$$;
