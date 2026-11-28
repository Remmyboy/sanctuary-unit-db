// PNG copies of the unit renders, for the link-preview card.
//
// The card (src/server/unit-card.tsx) is drawn by satori and resvg, and resvg
// can't read WebP, which is what public/renders/ holds. Committing a PNG of
// each would add ~17 MB to the repo, so this plugin decodes them as the site
// builds and emits them beside the rest of the static files — and under
// `vite dev` decodes one when it's asked for. They're only ever fetched by the
// card route, never by a page.

import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import decode, { init } from '@jsquash/webp/decode.js';
import { encodePng } from '../../scripts/png.js';
import { RENDER_PNG_BASE, renderPngPath } from './art.ts';

const RENDERS_DIR = resolve('public/renders');

let ready: Promise<void> | undefined;
function initDecoder(): Promise<void> {
  ready ??= (async () => {
    const wasm = createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm');
    await init(await WebAssembly.compile(await fs.readFile(wasm)));
  })();
  return ready;
}

async function toPng(id: string): Promise<Buffer> {
  await initDecoder();
  const webp = await fs.readFile(resolve(RENDERS_DIR, `${id}.webp`));
  const img = await decode(
    webp.buffer.slice(webp.byteOffset, webp.byteOffset + webp.byteLength) as ArrayBuffer,
  );
  return encodePng({
    width: img.width,
    height: img.height,
    channels: 4,
    colorType: 6,
    pixels: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength),
  });
}

async function renderIds(): Promise<string[]> {
  return JSON.parse(await fs.readFile(resolve(RENDERS_DIR, 'manifest.json'), 'utf8'));
}

export function ogRenders(): Plugin {
  return {
    name: 'sanctuary-og-renders',
    configureServer(server) {
      server.middlewares.use(RENDER_PNG_BASE, (req, res, next) => {
        const id = /^\/([a-z0-9]+)\.png$/i.exec(req.url ?? '')?.[1];
        if (!id) return next();
        renderIds()
          .then((ids) => (ids.includes(id) ? toPng(id) : null))
          .then((png) => {
            if (!png) return next();
            res.setHeader('Content-Type', 'image/png');
            res.end(png);
          }, next);
      });
    },
    async generateBundle() {
      if (this.environment.name !== 'client') return;
      for (const id of await renderIds()) {
        this.emitFile({ type: 'asset', fileName: renderPngPath(id).slice(1), source: await toPng(id) });
      }
    },
  };
}
