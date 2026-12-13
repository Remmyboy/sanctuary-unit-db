import { createRequire } from 'node:module';
import { defineConfig, loadEnv } from 'vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import { nitro } from 'nitro/vite';
import viteReact from '@vitejs/plugin-react';
import { fumadocsMdx } from 'fumadocs-mdx/vite';
import { readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { MODDING_SNAPSHOTS } from './src/content/modding/registry.ts';
import { siteOrigin } from './src/lib/site-origin.ts';
import { modBundle } from './src/lib/mod-bundle.ts';
import { ogRenders } from './src/lib/og-renders.ts';
import { PREVIEW_BOT_UA_PATTERN } from './src/lib/preview-bots.ts';

// Where npm actually put the dependencies. Normally that's `node_modules`
// right here and this is a no-op — but a git worktree has none of its own, so
// they resolve to the main checkout, outside the dev server's root. Vite
// refuses to read outside the root unless the directory is listed in
// `server.fs.allow`, and the failure looks like a missing file ("Failed to
// load url ...nitro/dist/runtime/internal/vite/dev-entry.mjs. Does the file
// exist?") rather than a permission error, so it is worth naming here.
// `npm run build` is unaffected either way.
const DEPS_DIR = dirname(dirname(createRequire(import.meta.url).resolve('vite/package.json')));

// See the nitro() plugin below. Nitro's type for a route leaves out `has`,
// which Vercel's Build Output API supports, hence a const rather than inline.
const PREVIEW_CRAWLER_ROUTE = {
  src: '^/$',
  has: [
    { type: 'query', key: 'unit' },
    { type: 'header', key: 'user-agent', value: PREVIEW_BOT_UA_PATTERN },
  ],
  dest: '/__server',
};

const contentRoot = resolve('src/content/modding/docs');

function findMdxFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return findMdxFiles(path);
    return entry.isFile() && entry.name.endsWith('.mdx') ? [path] : [];
  });
}

function moddingPrerenderPages(): { path: string }[] {
  return MODDING_SNAPSHOTS.flatMap((snapshot) =>
    findMdxFiles(resolve(contentRoot, snapshot.id)).map((file) => ({
      path: `/modding/${snapshot.id}/${relative(resolve(contentRoot, snapshot.id), file)
        .replace(/\\/g, '/')
        .replace(/\.mdx$/, '')}`,
    })),
  );
}

// Content routes are prerendered where possible, while the ladder and modding
// reference retain server handlers for authenticated data, redirects, and
// proper 404 responses. Nitro packages both the static output and Node server.
export default defineConfig(({ mode, command }) => {
  // Server functions read process.env (DATABASE_URL or POSTGRES_URL,
  // STEAM_API_KEY, SESSION_SECRET...), which plain Vite only fills from the
  // shell — so surface .env files there too, without letting them shadow
  // anything the shell already set.
  const env = loadEnv(mode, process.cwd(), '');
  for (const [key, value] of Object.entries(env)) {
    process.env[key] ??= value;
  }
  const site = siteOrigin(process.env.SITE_URL, command === 'build');
  process.env.SITE_URL = site;

  return {
    server: { port: 5173, fs: { allow: [process.cwd(), DEPS_DIR] } },
    // The link-preview card's renderer is native code, used only on the
    // server; the dev pre-bundler can't (and needn't) bundle it.
    optimizeDeps: { exclude: ['@resvg/resvg-js'] },
    plugins: [
      ...fumadocsMdx(),
      tanstackStart({
        pages: [{ path: '/' }, ...moddingPrerenderPages()],
        prerender: {
          enabled: true,
          crawlLinks: true,
          // /downloads/ holds the everything zip, already in the output: the
          // crawler follows the link to it and would write it back as text.
          // A query string is the same page with other state (the balance
          // patch page links every unit as /?unit=…), so it's never worth a
          // render of its own.
          filter: ({ path }) =>
            !path.includes('?') &&
            path !== '/modding' &&
            path !== '/zone-control' &&
            !path.startsWith('/downloads/') &&
            !MODDING_SNAPSHOTS.some((snapshot) => path === `/modding/${snapshot.id}`),
        },
      }),
      // Nitro packages the server for the deployment target: on Vercel it
      // emits the Build Output API layout (.vercel/output) their platform
      // serves — without it the build has no shape Vercel recognises and
      // every route 404s.
      //
      // `/` is a prerendered file, and Vercel serves files before functions,
      // so a crawler unfurling a shared /?unit= link would only ever get the
      // generic page. This route, which Nitro puts ahead of the file check,
      // sends those requests (and only those) to the server, where the `/`
      // route answers with a page about the unit (src/lib/link-preview.ts).
      // The function sees the original URL, so the query comes through.
      //
      // The game's ranked polls are held open for up to `longPollS` (50 s at
      // most, src/lib/ranked/settings.ts), so functions may run for a minute:
      // the most a Hobby plan allows without Fluid compute.
      nitro({
        vercel: {
          config: { version: 3, routes: [PREVIEW_CRAWLER_ROUTE] },
          functions: { maxDuration: 60 },
        },
      }),
      viteReact(),
      // The mods page's "Download everything" zip, merged from the mod releases.
      modBundle(site),
      // PNG copies of the unit renders for the link-preview card.
      ogRenders(),
    ],
  };
});
