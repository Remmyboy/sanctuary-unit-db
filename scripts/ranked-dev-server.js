// A local SanctuaryDB with ranked v2 open, for testing the game side.
//
//   npm run dev:ranked            → http://localhost:5180/api/v2
//   PORT=5190 npm run dev:ranked  → another port
//
// An in-memory Postgres (PGlite) with every migration, a running test season
// on the test map pool, no minimum build, short timers, and dev sign-in on:
// POST /api/v2/session {"devSteamId":"76561190000000001","devName":"Host"}
// mints a token without Steam, so two editors on one Steam account can be two
// players. Everything is forgotten when the server stops.
//
// Never point this at a real database: it sets RANKED_DEV_LOGIN=1.

import { createRequire } from 'node:module';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const req = createRequire(join(root, 'package.json'));
const imp = (m) => import(pathToFileURL(req.resolve(m)).href);
const { PGlite } = await imp('@electric-sql/pglite');
const { PGLiteSocketServer } = await imp('@electric-sql/pglite-socket');

const PORT = Number(process.env.PORT ?? 5180);
const DB_PORT = Number(process.env.DB_PORT ?? 54330);

const MAPS = [
  ['The Forge', 'Maps/The_Forge/The_Forge.sanmap'],
  ['White Desert', 'Maps/White_Desert/White_Desert.sanmap'],
  ['There Is Time', 'Maps/There_Is_Time/There_Is_Time.sanmap'],
  ['Two Step Shuffle', 'Maps/Two_Step_Shuffle/Two_Step_Shuffle.sanmap'],
];

// Short enough to test timeouts without waiting; see src/lib/ranked/settings.ts.
const SETTINGS = {
  acceptS: 10,
  lobbyS: 30,
  joinS: 60,
  startS: 120,
  confirmMin: 1,
  voidUnderS: 10,
  abandonH: 1,
  freeDodges: 20,
  searchStart: 2000,
  searchMax: 3000,
};

const pg = await PGlite.create();
const dir = join(root, 'supabase', 'migrations');
for (const f of readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()) {
  await pg.exec(readFileSync(join(dir, f), 'utf8'));
}
const {
  rows: [season],
} = await pg.query(
  `insert into ranked_seasons (name, starts_at, ends_at, placement_games, min_build)
   values ('Test season', now() - interval '1 minute', now() + interval '365 days', 5, null) returning id`,
);
for (const [name, path] of MAPS) {
  await pg.query(`insert into ranked_season_maps (season_id, name, path) values ($1, $2, $3)`, [
    season.id,
    name,
    path,
  ]);
}
await pg.query(`update ranked_settings set config = $1`, [JSON.stringify(SETTINGS)]);

const server = new PGLiteSocketServer({ db: pg, port: DB_PORT, host: '127.0.0.1', maxConnections: 20 });
await server.start();

console.log(`\n  Ranked v2 test server: http://localhost:${PORT}/api/v2`);
console.log(`  Season "Test season" is open; maps: ${MAPS.map((m) => m[0]).join(', ')}.`);
console.log(`  Dev sign-in: POST /api/v2/session {"devSteamId":"<17 digits>","devName":"..."}\n`);

const vite = spawn('npx', ['vite', 'dev', '--port', String(PORT), '--strictPort'], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${DB_PORT}/postgres`,
    SITE_URL: `http://localhost:${PORT}`,
    SESSION_SECRET: process.env.SESSION_SECRET ?? randomBytes(32).toString('hex'),
    RANKED_DEV_LOGIN: '1',
  },
});
vite.on('exit', (code) => process.exit(code ?? 0));
