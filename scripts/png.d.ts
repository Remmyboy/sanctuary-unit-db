// Types for png.js, so the TypeScript side (src/lib/og-renders.ts) can use it.

export interface PngImage {
  width: number;
  height: number;
  /** Samples per pixel: 1 grey, 2 grey+alpha, 3 RGB, 4 RGBA. */
  channels: number;
  /** PNG colour type: 0 grey, 2 RGB, 4 grey+alpha, 6 RGBA. */
  colorType: number;
  pixels: Buffer;
}

export function decodePng(buf: Buffer): PngImage;
export function encodePng(image: PngImage, options?: { filter?: 'sub' | 'none-or-up' }): Buffer;
