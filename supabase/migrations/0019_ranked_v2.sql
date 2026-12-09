-- Ranked v2: the in-game ranked ladder (docs/ranked-v2-game-spec.md) and the
-- global rating. Entirely new tables beside the legacy ladder, which they
-- never read or write: identity (players) and the bearer sessions
-- (mm_sessions) are the only shared tables.
--
-- Nothing is live until the first season starts: that moment is the cutover
-- (src/lib/ranked/season.ts, rankedLaunched). Until then the new surfaces are
-- admin-only and the legacy ladder runs as before.
--
-- No SQL functions: the rules live in src/lib/ranked (unit tested) and the
-- server applies them in transactions (src/server/ranked).

-- ---- configuration ---------------------------------------------------------

-- One JSON document of tunables (src/lib/ranked/settings.ts); missing keys
-- fall back to the defaults in code.
create table ranked_settings (
  id         boolean primary key default true check (id),
  config     jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
insert into ranked_settings (id) values (true);

create table ranked_seasons (
  id                 serial primary key,
  name               text not null,
  starts_at          timestamptz not null,
  ends_at            timestamptz not null check (ends_at > starts_at),
  reset_strength     real not null default 0.5 check (reset_strength between 0 and 1),
  placement_games    smallint not null default 5 check (placement_games between 0 and 20),
  placement_cap_step smallint not null default 11 check (placement_cap_step between 0 and 18),
  decay_days         smallint not null default 14 check (decay_days between 1 and 365),
  min_build          bigint,
  created_at         timestamptz not null default now()
);

-- The season's map pool, by the game's own map path.
create table ranked_season_maps (
  season_id integer not null references ranked_seasons(id) on delete cascade,
  name      text not null,
  path      text not null,
  enabled   boolean not null default true,
  primary key (season_id, name)
);

-- ---- ranks -----------------------------------------------------------------

-- A player's standing in one season: hidden MMR (Glicko-2) and visible rank.
-- Created at their first queue of the season, soft-reset from their latest
-- earlier season. tier/division/lp are null until placements are done.
create table ranked_players (
  season_id         integer not null references ranked_seasons(id) on delete cascade,
  player_id         uuid not null references players(id) on delete cascade,
  mmr               double precision not null,
  rd                double precision not null,
  vol               double precision not null,
  tier              text,
  division          smallint check (division between 1 and 3),
  lp                integer,
  placements_played smallint not null default 0,
  protected_games   smallint not null default 0,
  wins              integer not null default 0,
  losses            integer not null default 0,
  peak_tier         text,
  peak_division     smallint,
  peak_lp           integer,
  last_played_at    timestamptz,
  decay_applied_at  timestamptz,
  created_at        timestamptz not null default now(),
  primary key (season_id, player_id)
);

create index ranked_players_board on ranked_players (season_id, tier);

-- ---- queue, dodges, bans ---------------------------------------------------

create table ranked_queue (
  player_id    uuid primary key references players(id) on delete cascade,
  season_id    integer not null references ranked_seasons(id) on delete cascade,
  faction      text not null check (faction in ('EDA', 'Chosen', 'Guard', 'Random')),
  build_id     bigint not null,
  region       text,
  mmr          double precision not null,
  joined_at    timestamptz not null default now(),
  heartbeat_at timestamptz not null default now()
);

create table ranked_dodges (
  player_id       uuid primary key references players(id) on delete cascade,
  offenses        smallint not null default 0,
  last_offense_at timestamptz,
  locked_until    timestamptz
);

create table ranked_bans (
  player_id  uuid primary key references players(id) on delete cascade,
  reason     text,
  until      timestamptz,             -- null: until lifted
  created_by uuid references players(id),
  created_at timestamptz not null default now()
);

-- ---- matches ---------------------------------------------------------------

create table ranked_matches (
  id              uuid primary key default gen_random_uuid(),
  season_id       integer not null references ranked_seasons(id),
  phase           text not null default 'accept' check (phase in (
                    'accept', 'lobby', 'joining', 'launching', 'playing', 'reporting',
                    'completed', 'disputed', 'voided', 'cancelled')),
  reason          text,
  map_name        text not null,
  map_path        text not null,
  host_player_id  uuid not null references players(id),
  build_id        bigint not null,
  deadline        timestamptz,        -- when the current phase times out
  lobby_id        text,
  started_at      timestamptz,
  confirm_at      timestamptz,        -- a lone claimed win completes at this time
  winner_id       uuid references players(id),
  duration_s      integer,
  settled_by      text,               -- reports | confirm | admin
  created_at      timestamptz not null default now(),
  settled_at      timestamptz
);

create index ranked_matches_open on ranked_matches (phase) where phase not in ('completed', 'voided', 'cancelled');
create index ranked_matches_season on ranked_matches (season_id, settled_at desc);

create table ranked_match_players (
  match_id      uuid not null references ranked_matches(id) on delete cascade,
  player_id     uuid not null references players(id),
  slot          smallint not null,
  faction       text not null check (faction in ('EDA', 'Chosen', 'Guard')),
  queued_faction text not null,
  region        text,
  joined_at     timestamptz not null, -- their original queue time, kept for a requeue
  accepted_at   timestamptz,
  joined_lobby_at timestamptz,
  started_at    timestamptz,
  -- Filled when the result is applied.
  outcome       text check (outcome in ('win', 'loss')),
  mmr_before    double precision,
  mmr_after     double precision,
  rank_before   text,                 -- label, e.g. "Leviathan II"; null in placements
  lp_before     integer,
  rank_after    text,
  lp_after      integer,
  lp_delta      integer,
  promoted      boolean not null default false,
  demoted       boolean not null default false,
  placement_no  smallint,             -- 1..N while placing
  placed_at     text,                 -- the rank the last placement game landed on
  primary key (match_id, player_id)
);

create index ranked_match_players_by_player on ranked_match_players (player_id, match_id);

create table ranked_reports (
  match_id    uuid not null references ranked_matches(id) on delete cascade,
  player_id   uuid not null references players(id),
  winner_id   uuid references players(id),
  duration_s  integer not null,
  end_reason  text not null,
  checksum    text,
  build_id    bigint,
  created_at  timestamptz not null default now(),
  primary key (match_id, player_id)
);

create table ranked_events (
  id         bigserial primary key,
  match_id   uuid not null references ranked_matches(id) on delete cascade,
  player_id  uuid references players(id),
  type       text not null,
  detail     text,
  created_at timestamptz not null default now()
);

create index ranked_events_by_match on ranked_events (match_id, id);

-- ---- uploads (same shape as match_stats / match_replays) -------------------

create table ranked_match_stats (
  match_id    uuid not null references ranked_matches(id) on delete cascade,
  uploader_id uuid not null references players(id),
  format      smallint not null,
  mod_version text,
  build_id    bigint,
  tick_rate   smallint not null,
  end_tick    integer not null,
  armies      jsonb not null,
  timeline    jsonb,
  created_at  timestamptz not null default now(),
  primary key (match_id, uploader_id)
);

create table ranked_replays (
  match_id      uuid primary key references ranked_matches(id) on delete cascade,
  uploader_id   uuid not null references players(id),
  object_key    text not null,
  sidecar_key   text,
  file_name     text not null,
  size_bytes    integer not null,
  sidecar_bytes integer not null default 0,
  sha256        text not null,
  game_version  text not null,
  build_id      bigint,
  map_path      text not null,
  status        text not null default 'pending' check (status in ('pending', 'ready', 'expired')),
  created_at    timestamptz not null default now(),
  ready_at      timestamptz
);

-- ---- the global rating ------------------------------------------------------

-- One OpenSkill rating per player across every eligible game, ranked included.
create table global_ratings (
  player_id  uuid primary key references players(id) on delete cascade,
  mu         double precision not null,
  sigma      double precision not null,
  games      integer not null default 0,
  wins       integer not null default 0,
  updated_at timestamptz not null default now()
);

-- A rated (or pending) non-ranked game, keyed by the host's gameId.
-- Ranked matches feed global_ratings directly and never appear here.
create table global_games (
  id          uuid primary key,
  status      text not null default 'pending' check (status in ('pending', 'rated', 'disputed', 'expired')),
  result_key  text not null,
  report      jsonb not null,          -- the first eligible report
  duration_s  integer not null,
  build_id    bigint,
  created_at  timestamptz not null default now(),
  rated_at    timestamptz
);

create table global_game_reports (
  game_id    uuid not null references global_games(id) on delete cascade,
  player_id  uuid not null references players(id) on delete cascade,
  result_key text not null,
  created_at timestamptz not null default now(),
  primary key (game_id, player_id)
);

create table global_game_players (
  game_id      uuid not null references global_games(id) on delete cascade,
  player_id    uuid not null references players(id) on delete cascade,
  team         smallint not null,
  place        smallint not null,
  rating_before integer not null,
  rating_after  integer not null,
  primary key (game_id, player_id)
);

alter table ranked_settings enable row level security;
alter table ranked_seasons enable row level security;
alter table ranked_season_maps enable row level security;
alter table ranked_players enable row level security;
alter table ranked_queue enable row level security;
alter table ranked_dodges enable row level security;
alter table ranked_bans enable row level security;
alter table ranked_matches enable row level security;
alter table ranked_match_players enable row level security;
alter table ranked_reports enable row level security;
alter table ranked_events enable row level security;
alter table ranked_match_stats enable row level security;
alter table ranked_replays enable row level security;
alter table global_ratings enable row level security;
alter table global_games enable row level security;
alter table global_game_reports enable row level security;
alter table global_game_players enable row level security;

insert into site_jobs (name) values ('ranked_hourly'), ('ranked_replay_prune') on conflict do nothing;
