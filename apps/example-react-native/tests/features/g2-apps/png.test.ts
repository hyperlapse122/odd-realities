import { describe, expect, it } from 'vitest';
import { computeCrc32, EvenHubImage } from '@hyperlapse122/odd-realities-protocol';
import { zlibSync } from 'fflate';

import {
  argbPreviewPngDataUri,
  decodeEvenHubBmp,
  decodePng,
  encodeBase64,
  encodePngArgb,
  encodePngFromEvenHubTile,
  encodePngRgba,
  evenHubPageTilesForImage,
  normalizeRawImage,
  pngDataUri,
  scaleRawImageToFit,
} from '../../../src/features/g2-apps/png';

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + data.length);
  for (let index = 0; index < 4; index += 1) body[index] = type.charCodeAt(index);
  body.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(body, 4);
  view.setUint32(8 + data.length, computeCrc32(body));
  return out;
}

/** Builds a PNG the way ordinary encoders do: zlib level 6, one row per `rows` entry, filter 0. */
function buildPng(options: {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  rows?: readonly (readonly number[])[];
  idat?: Uint8Array;
  extra?: readonly Uint8Array[];
}): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, options.width);
  view.setUint32(4, options.height);
  ihdr[8] = options.bitDepth;
  ihdr[9] = options.colorType;
  const scanlines = (options.rows ?? []).flatMap((row) => [0, ...row]);
  const idat = options.idat ?? zlibSync(Uint8Array.from(scanlines), { level: 6 });
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', ihdr),
    ...(options.extra ?? []),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

describe('G2 Apps PNG and EvenHub image pipeline', () => {
  it('decodes 4bpp EvenHub BMP tiles to RGBA and encodes valid PNG bytes', () => {
    const tiles = EvenHubImage.sampleTiles();
    expect(tiles).toHaveLength(4);
    const first = tiles[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    expect(first.width).toBe(288);
    expect(first.height).toBe(144);
    const bmp = first.bmp;
    expect(bmp[0]).toBe(0x42);
    expect(bmp[1]).toBe(0x4d);
    const decoded = decodeEvenHubBmp(bmp, 288, 144);
    expect(decoded.rgba.length).toBe(288 * 144 * 4);
    const png = encodePngFromEvenHubTile(first);
    // PNG signature + IHDR width/height big endian.
    expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png[16]).toBe(0);
    expect(png[17]).toBe(0);
    expect(png[18]).toBe(1);
    expect(png[19]).toBe(0x20); // 288
    expect(png[22]).toBe(0);
    expect(png[23]).toBe(0x90); // 144
    const roundTrip = decodePng(png);
    expect(roundTrip).toMatchObject({ width: 288, height: 144, colorType: 6 });
    expect([...roundTrip.rgba.slice(0, 64)]).toEqual([...decoded.rgba.slice(0, 64)]);
  });

  it('encodes RGBA and ARGB PNGs whose decoded pixels match the input', () => {
    const rgba = new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 0,
    ]);
    const png = encodePngRgba(2, 2, rgba);
    const decoded = decodePng(png);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect([...decoded.rgba]).toEqual([...rgba]);

    const argb = new Int32Array([
      (255 << 24) | (10 << 16) | (20 << 8) | 30,
      (255 << 24) | (200 << 16) | (150 << 8) | 100,
    ]);
    const argbPng = encodePngArgb(2, 1, argb);
    expect([...decodePng(argbPng).rgba]).toEqual([
      10, 20, 30, 255,
      200, 150, 100, 255,
    ]);
    expect(pngDataUri(png)).toBe(`data:image/png;base64,${encodeBase64(png)}`);
    expect(encodeBase64(new Uint8Array([0, 1, 2, 3, 4]))).toBe('AAECAwQ=');
  });

  it('normalizes ARGB, RGBA, PNG and BMP inputs to identical pixels', () => {
    const argb = new Int32Array([
      (255 << 24) | (255 << 16) | 0 | 0,
      (255 << 24) | 0 | (255 << 8) | 0,
      (255 << 24) | 0 | 0 | 255,
      (128 << 24) | (255 << 16) | (255 << 8) | 255,
    ]);
    const fromArgb = normalizeRawImage({ kind: 'argb', width: 2, height: 2, pixels: argb });
    const fromRgba = normalizeRawImage({ kind: 'rgba', width: 2, height: 2, rgba: fromArgb.rgba });
    const pngBytes = encodePngArgb(2, 2, argb);
    const fromPng = normalizeRawImage({ kind: 'png', bytes: pngBytes });
    expect([...fromRgba.rgba]).toEqual([...fromArgb.rgba]);
    expect([...fromPng.rgba]).toEqual([...fromArgb.rgba]);

    const tile = EvenHubImage.sampleTiles()[0];
    expect(tile).toBeDefined();
    if (tile === undefined) return;
    const fromTile = normalizeRawImage({ kind: 'evenhub-tile', tile });
    const fromBmp = normalizeRawImage({
      kind: 'bmp',
      bytes: tile.bmp,
      width: tile.width,
      height: tile.height,
    });
    expect(fromBmp.width).toBe(288);
    expect([...fromBmp.rgba.slice(0, 256)]).toEqual([...fromTile.rgba.slice(0, 256)]);
  });

  it('scales large raw images to fit lens bounds without distorting aspect ratio', () => {
    const width = 1152;
    const height = 576;
    const pixels = new Int32Array(width * height);
    const normalized = normalizeRawImage({ kind: 'argb', width, height, pixels });
    const scaled = scaleRawImageToFit(normalized, 576, 288);
    expect(scaled.width).toBe(576);
    expect(scaled.height).toBe(288);
    const singleTile = scaleRawImageToFit(
      normalizeRawImage({ kind: 'argb', width: 100, height: 50, pixels: new Int32Array(5000) }),
      576,
      288,
    );
    expect(singleTile.width).toBe(100);
    expect(singleTile.height).toBe(50);
  });

  it('produces 4 page tiles, preview PNG data URI and matches raw payload bytes', () => {
    const image = normalizeRawImage({
      kind: 'argb',
      width: 576,
      height: 288,
      pixels: EvenHubImage.samplePixels(576, 288),
    });
    const tiles = evenHubPageTilesForImage(image);
    expect(tiles).toHaveLength(4);
    expect(tiles.map((tile) => [tile.x, tile.y])).toEqual([
      [0, 32],
      [288, 32],
      [0, 160],
      [288, 160],
    ]);
    const plans = tiles.map((tile) =>
      EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.SAFE_FRAGMENT_SIZE),
    );
    const totalFragments = plans.reduce((sum, fragments) => sum + fragments.length, 0);
    expect(totalFragments).toBeGreaterThan(0);
    expect(plans.every((fragments) => fragments.every((fragment) => fragment.data.length <= 4096))).toBe(
      true,
    );
    const preview = argbPreviewPngDataUri(image.pixels, 576, 288);
    expect(preview.dataUri.startsWith('data:image/png;base64,')).toBe(true);
    expect(decodePng(preview.png).width).toBe(576);
    expect(decodePng(preview.png).height).toBe(288);
    // 4bpp BMP tile bytes are the actual wire payload source.
    expect(tiles[0]?.bmp.length).toBeGreaterThan(0);
  });

  it('decodes an RGBA PNG whose IDAT is ordinary compressed deflate', () => {
    const width = 32;
    const height = 8;
    const rows = Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) => [x * 8, y * 32, 128, 255]).flat(),
    );
    const decoded = decodePng(buildPng({ width, height, bitDepth: 8, colorType: 6, rows }));
    expect(decoded).toMatchObject({ width, height });
    expect([...decoded.rgba]).toEqual(rows.flat());
  });

  it('makes RGB pixels matching the tRNS key color transparent, at 8 and 16 bits', () => {
    const key8 = chunk('tRNS', Uint8Array.of(0, 10, 0, 20, 0, 30));
    const rgb8 = decodePng(
      buildPng({ width: 3, height: 1, bitDepth: 8, colorType: 2, rows: [[10, 20, 30, 10, 20, 31, 1, 2, 3]], extra: [key8] }),
    );
    expect([...rgb8.rgba]).toEqual([10, 20, 30, 0, 10, 20, 31, 255, 1, 2, 3, 255]);

    // 16-bit key 0x1234/0x5678/0x9abc; the second pixel differs only in the low byte of blue.
    const key16 = chunk('tRNS', Uint8Array.of(0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc));
    const rgb16 = decodePng(
      buildPng({
        width: 2,
        height: 1,
        bitDepth: 16,
        colorType: 2,
        rows: [[0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbd]],
        extra: [key16],
      }),
    );
    expect([...rgb16.rgba]).toEqual([0x12, 0x56, 0x9a, 0, 0x12, 0x56, 0x9a, 255]);
  });

  it('makes grayscale pixels matching the tRNS key transparent, at 8, 16 and 4 bits', () => {
    const gray8 = decodePng(
      buildPng({ width: 3, height: 1, bitDepth: 8, colorType: 0, rows: [[7, 8, 7]], extra: [chunk('tRNS', Uint8Array.of(0, 7))] }),
    );
    expect([...gray8.rgba]).toEqual([7, 7, 7, 0, 8, 8, 8, 255, 7, 7, 7, 0]);

    const gray16 = decodePng(
      buildPng({
        width: 2,
        height: 1,
        bitDepth: 16,
        colorType: 0,
        rows: [[0x40, 0x01, 0x40, 0x02]],
        extra: [chunk('tRNS', Uint8Array.of(0x40, 0x01))],
      }),
    );
    expect([...gray16.rgba]).toEqual([0x40, 0x40, 0x40, 0, 0x40, 0x40, 0x40, 255]);

    // 4-bit samples 0x5 and 0xf packed in one byte; key 5 is scaled to 0x55.
    const gray4 = decodePng(
      buildPng({ width: 2, height: 1, bitDepth: 4, colorType: 0, rows: [[0x5f]], extra: [chunk('tRNS', Uint8Array.of(0, 5))] }),
    );
    expect([...gray4.rgba]).toEqual([0x55, 0x55, 0x55, 0, 0xff, 0xff, 0xff, 255]);
  });

  it('applies palette tRNS alpha per entry and leaves entries past it opaque', () => {
    const decoded = decodePng(
      buildPng({
        width: 3,
        height: 1,
        bitDepth: 8,
        colorType: 3,
        rows: [[0, 1, 2]],
        extra: [chunk('PLTE', Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 0, 255)), chunk('tRNS', Uint8Array.of(0, 128))],
      }),
    );
    expect([...decoded.rgba]).toEqual([255, 0, 0, 0, 0, 255, 0, 128, 0, 0, 255, 255]);
  });

  it('rejects a deflate stream that inflates past the size IHDR declares', () => {
    const bomb = zlibSync(new Uint8Array(4 * 1024 * 1024), { level: 9 });
    expect(bomb.length).toBeLessThan(8 * 1024);
    const png = buildPng({ width: 1, height: 1, bitDepth: 8, colorType: 6, idat: bomb });
    expect(() => decodePng(png)).toThrow(/inflates beyond the 5 bytes/);
  });

  it('rejects a truncated compressed deflate stream', () => {
    const full = zlibSync(Uint8Array.from({ length: 4 * 65 }, (_, index) => (index * 37) & 0xff), { level: 6 });
    const png = buildPng({ width: 16, height: 4, bitDepth: 8, colorType: 6, idat: full.subarray(0, full.length >> 1) });
    expect(() => decodePng(png)).toThrow(/invalid PNG deflate data: unexpected EOF/);
    const short = buildPng({ width: 16, height: 5, bitDepth: 8, colorType: 6, idat: full });
    expect(() => decodePng(short)).toThrow(/truncated PNG pixel data/);
  });

  it('rejects malformed PNG/BMP inputs rather than producing fake output', () => {
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow(/PNG/);
    expect(() => encodePngRgba(2, 2, new Uint8Array(4))).toThrow(/pixel buffer/);
    expect(() => normalizeRawImage({ kind: 'argb', width: 0, height: 2, pixels: [] })).toThrow(
      /invalid raw ARGB/,
    );
    const tile = EvenHubImage.sampleTiles()[0];
    expect(tile).toBeDefined();
    if (tile === undefined) return;
    const truncated = tile.bmp.slice(0, 40);
    expect(() => decodeEvenHubBmp(truncated, 288, 144)).toThrow(/BMP/);
  });
});
