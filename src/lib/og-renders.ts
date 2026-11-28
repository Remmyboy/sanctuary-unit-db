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
import zlib from 'node:zlib';
import type { Plugin } from 'vite';
import decode, { init } from '@jsquash/webp/decode.js';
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

// The build may only use src/ and public/ (Vercel's upload and the CI's
// fixture build both leave scripts/ out), so this is its own small RGBA PNG
// writer rather than scripts/png.js: each row Sub-filtered, then deflated.
function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const at = y * (stride + 1);
    raw[at] = 1; // Sub
    for (let i = 0; i < stride; i++) {
      const p = y * stride + i;
      raw[at + 1 + i] = (rgba[p] - (i >= 4 ? rgba[p - 4] : 0)) & 0xff;
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function toPng(id: string): Promise<Buffer> {
  await initDecoder();
  const webp = await fs.readFile(resolve(RENDERS_DIR, `${id}.webp`));
  const img = await decode(
    webp.buffer.slice(webp.byteOffset, webp.byteOffset + webp.byteLength) as ArrayBuffer,
  );
  return encodePng(
    img.width,
    img.height,
    new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength),
  );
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
