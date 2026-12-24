import { computeCrc32, EvenHubImage, type EvenHubImageTile } from '@hyperlapse122/odd-realities-protocol';
import { inflateSync } from 'fflate';

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function putU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function readU32BE(source: Uint8Array, offset: number): number {
  return (
    ((source[offset] ?? 0) * 0x1000000
      + (((source[offset + 1] ?? 0) << 16) | ((source[offset + 2] ?? 0) << 8) | (source[offset + 3] ?? 0)))
    >>> 0
  );
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0x7f;
  }
  return bytes;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function crcChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = asciiBytes(type);
  const body = concatBytes([typeBytes, data]);
  const out = new Uint8Array(12 + data.length);
  putU32BE(out, 0, data.length);
  out.set(body, 4);
  putU32BE(out, 8 + data.length, computeCrc32(body));
  return out;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let index = 0; index < data.length; index += 1) {
    a = (a + (data[index] ?? 0)) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** zlib stream with uncompressed deflate blocks: deterministic and dependency-free. */
function zlibStore(data: Uint8Array): Uint8Array {
  const blockCount = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(2 + data.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let cursor = 2;
  for (let block = 0; block < blockCount; block += 1) {
    const start = block * 65535;
    const end = Math.min(data.length, start + 65535);
    const length = end - start;
    const final = block === blockCount - 1;
    out[cursor] = final ? 0x01 : 0x00;
    out[cursor + 1] = length & 0xff;
    out[cursor + 2] = (length >>> 8) & 0xff;
    out[cursor + 3] = (~length) & 0xff;
    out[cursor + 4] = ((~length) >>> 8) & 0xff;
    out.set(data.subarray(start, end), cursor + 5);
    cursor += 5 + length;
  }
  putU32BE(out, cursor, adler32(data));
  return out;
}

function byteAt(source: Uint8Array, index: number): number {
  return source[index] ?? 0;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

function unfilterRows(
  raw: Uint8Array,
  height: number,
  bytesPerPixel: number,
  rowBytes: number,
): Uint8Array {
  const out = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row += 1) {
    const filter = byteAt(raw, row * (rowBytes + 1));
    const sourceOffset = row * (rowBytes + 1) + 1;
    const targetOffset = row * rowBytes;
    for (let column = 0; column < rowBytes; column += 1) {
      const byte = byteAt(raw, sourceOffset + column);
      const left = column >= bytesPerPixel ? byteAt(out, targetOffset + column - bytesPerPixel) : 0;
      const up = row > 0 ? byteAt(out, targetOffset + column - rowBytes) : 0;
      const upLeft =
        row > 0 && column >= bytesPerPixel
          ? byteAt(out, targetOffset + column - rowBytes - bytesPerPixel)
          : 0;
      let value: number;
      if (filter === 0) value = byte;
      else if (filter === 1) value = byte + left;
      else if (filter === 2) value = byte + up;
      else if (filter === 3) value = byte + Math.floor((left + up) / 2);
      else if (filter === 4) value = byte + paeth(left, up, upLeft);
      else throw new RangeError(`unsupported PNG filter ${filter}`);
      out[targetOffset + column] = value & 0xff;
    }
  }
  return out;
}

/**
 * Inflates the zlib stream into exactly `expectedBytes` bytes. The output buffer is fixed at
 * expectedBytes + 1, so a stream that inflates further fills the spare byte and is rejected
 * without growing memory.
 */
function inflateZlibBounded(stream: Uint8Array, expectedBytes: number): Uint8Array {
  if (stream.length < 6) throw new RangeError('PNG zlib stream too short');
  const cmf = byteAt(stream, 0);
  const flg = byteAt(stream, 1);
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0) {
    throw new RangeError('invalid PNG zlib header');
  }
  if ((flg & 0x20) !== 0) throw new RangeError('PNG preset dictionary is unsupported');
  let body: Uint8Array;
  try {
    body = inflateSync(stream.subarray(2, stream.length - 4), { out: new Uint8Array(expectedBytes + 1) });
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid deflate data';
    throw new RangeError(`invalid PNG deflate data: ${detail}`);
  }
  if (body.length > expectedBytes) {
    throw new RangeError(`PNG pixel data inflates beyond the ${expectedBytes} bytes its header declares`);
  }
  if (body.length < expectedBytes) throw new RangeError('truncated PNG pixel data');
  if (adler32(body) !== readU32BE(stream, stream.length - 4)) throw new RangeError('PNG Adler-32 mismatch');
  return body;
}

type PngColorType = 0 | 2 | 3 | 4 | 6;

/** Samples per pixel and the bit depths the PNG spec allows, per color type. */
const PNG_COLOR_TYPES: Readonly<Record<PngColorType, { channels: number; depths: readonly number[] }>> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};

/** 16 Mpx keeps the decoded RGBA buffer at 64 MiB. */
const MAX_PNG_PIXELS = 4096 * 4096;

function isPngColorType(value: number): value is PngColorType {
  return value in PNG_COLOR_TYPES;
}

/** Sample `index` of an unfiltered scanline, at full bit depth. */
function sampleAt(row: Uint8Array, offset: number, index: number, bitDepth: number): number {
  if (bitDepth === 16) return (byteAt(row, offset + index * 2) << 8) | byteAt(row, offset + index * 2 + 1);
  if (bitDepth === 8) return byteAt(row, offset + index);
  const bit = index * bitDepth;
  return (byteAt(row, offset + (bit >> 3)) >> (8 - bitDepth - (bit & 7))) & ((1 << bitDepth) - 1);
}

function to8Bit(sample: number, bitDepth: number): number {
  if (bitDepth === 16) return sample >> 8;
  return sample * (255 / ((1 << bitDepth) - 1));
}

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  /** RGBA bytes, row-major, 4 bytes per pixel. */
  readonly rgba: Uint8Array;
  readonly colorType: PngColorType;
}

/** Decodes non-interlaced PNGs of every color type and bit depth, honoring tRNS. */
export function decodePng(bytes: Uint8Array): DecodedPng {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((value, index) => bytes[index] === value)) {
    throw new RangeError('not a PNG file');
  }
  let cursor = 8;
  let header: { width: number; height: number; bitDepth: number; colorType: PngColorType } | null = null;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (cursor + 12 <= bytes.length) {
    const length = readU32BE(bytes, cursor);
    const typeStart = cursor + 4;
    const type = String.fromCharCode(
      byteAt(bytes, typeStart),
      byteAt(bytes, typeStart + 1),
      byteAt(bytes, typeStart + 2),
      byteAt(bytes, typeStart + 3),
    );
    const dataStart = typeStart + 4;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new RangeError('truncated PNG chunk');
    const data = bytes.subarray(dataStart, dataEnd);
    const expectedCrc = readU32BE(bytes, dataEnd);
    const actualCrc = computeCrc32(bytes.subarray(typeStart, dataEnd));
    if (expectedCrc !== actualCrc) throw new RangeError(`PNG ${type} CRC mismatch`);
    if (type === 'IHDR') {
      if (length !== 13) throw new RangeError('invalid PNG IHDR');
      const width = readU32BE(data, 0);
      const height = readU32BE(data, 4);
      const bitDepth = byteAt(data, 8);
      const colorType = byteAt(data, 9);
      if (!isPngColorType(colorType)) throw new RangeError(`unsupported PNG color type ${colorType}`);
      if (!PNG_COLOR_TYPES[colorType].depths.includes(bitDepth)) {
        throw new RangeError(`unsupported PNG bit depth ${bitDepth} for color type ${colorType}`);
      }
      if (byteAt(data, 10) !== 0 || byteAt(data, 11) !== 0 || byteAt(data, 12) !== 0) {
        throw new RangeError('unsupported PNG compression/filter/interlace');
      }
      if (width <= 0 || height <= 0 || width * height > MAX_PNG_PIXELS) {
        throw new RangeError(`unsupported PNG size ${width}x${height}`);
      }
      header = { width, height, bitDepth, colorType };
    } else if (type === 'PLTE') {
      if (length === 0 || length % 3 !== 0 || length > 256 * 3) throw new RangeError('invalid PNG PLTE');
      palette = data.slice();
    } else if (type === 'tRNS') {
      transparency = data.slice();
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    cursor = dataEnd + 4;
  }
  if (header === null || idat.length === 0) throw new RangeError('PNG is missing IHDR or IDAT');
  const { width, height, bitDepth, colorType } = header;
  if (colorType === 3 && palette === null) throw new RangeError('PNG palette image is missing PLTE');

  const channels = PNG_COLOR_TYPES[colorType].channels;
  const bitsPerPixel = channels * bitDepth;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
  const decoded = inflateZlibBounded(concatBytes(idat), height * (1 + rowBytes));
  const pixels = unfilterRows(decoded, height, Math.max(1, bitsPerPixel >> 3), rowBytes);

  let grayKey = -1;
  let rgbKey: readonly [number, number, number] | null = null;
  if (transparency !== null) {
    if (colorType === 0) {
      if (transparency.length < 2) throw new RangeError('invalid PNG tRNS');
      grayKey = (byteAt(transparency, 0) << 8) | byteAt(transparency, 1);
    } else if (colorType === 2) {
      if (transparency.length < 6) throw new RangeError('invalid PNG tRNS');
      rgbKey = [
        (byteAt(transparency, 0) << 8) | byteAt(transparency, 1),
        (byteAt(transparency, 2) << 8) | byteAt(transparency, 3),
        (byteAt(transparency, 4) << 8) | byteAt(transparency, 5),
      ];
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowBytes;
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4;
      const first = x * channels;
      if (colorType === 3) {
        const entry = sampleAt(pixels, rowOffset, x, bitDepth);
        if (palette === null || entry * 3 >= palette.length) {
          throw new RangeError(`PNG palette index ${entry} out of range`);
        }
        rgba[target] = byteAt(palette, entry * 3);
        rgba[target + 1] = byteAt(palette, entry * 3 + 1);
        rgba[target + 2] = byteAt(palette, entry * 3 + 2);
        rgba[target + 3] = transparency !== null && entry < transparency.length ? byteAt(transparency, entry) : 0xff;
      } else if (colorType === 0 || colorType === 4) {
        const gray = sampleAt(pixels, rowOffset, first, bitDepth);
        const level = to8Bit(gray, bitDepth);
        rgba[target] = level;
        rgba[target + 1] = level;
        rgba[target + 2] = level;
        rgba[target + 3] =
          colorType === 4 ? to8Bit(sampleAt(pixels, rowOffset, first + 1, bitDepth), bitDepth)
          : gray === grayKey ? 0 : 0xff;
      } else {
        const red = sampleAt(pixels, rowOffset, first, bitDepth);
        const green = sampleAt(pixels, rowOffset, first + 1, bitDepth);
        const blue = sampleAt(pixels, rowOffset, first + 2, bitDepth);
        rgba[target] = to8Bit(red, bitDepth);
        rgba[target + 1] = to8Bit(green, bitDepth);
        rgba[target + 2] = to8Bit(blue, bitDepth);
        rgba[target + 3] =
          colorType === 6 ? to8Bit(sampleAt(pixels, rowOffset, first + 3, bitDepth), bitDepth)
          : rgbKey !== null && red === rgbKey[0] && green === rgbKey[1] && blue === rgbKey[2] ? 0 : 0xff;
      }
    }
  }
  return { width, height, rgba, colorType };
}

function encodePngChunks(
  width: number,
  height: number,
  colorType: 0 | 6,
  scanlines: Uint8Array,
): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`invalid PNG size ${width}x${height}`);
  }
  const ihdr = new Uint8Array(13);
  putU32BE(ihdr, 0, width);
  putU32BE(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const idat = zlibStore(scanlines);
  return concatBytes([
    PNG_SIGNATURE,
    crcChunk('IHDR', ihdr),
    crcChunk('IDAT', idat),
    crcChunk('IEND', new Uint8Array(0)),
  ]);
}

export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const expected = width * height * 4;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`invalid PNG size ${width}x${height}`);
  }
  if (rgba.length !== expected) throw new RangeError('RGBA pixel buffer length mismatch');
  const scanlines = new Uint8Array((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const target = row * (width * 4 + 1);
    scanlines[target] = 0;
    scanlines.set(rgba.subarray(row * width * 4, (row + 1) * width * 4), target + 1);
  }
  return encodePngChunks(width, height, 6, scanlines);
}

export function encodePngArgb(width: number, height: number, pixels: ArrayLike<number>): Uint8Array {
  if (pixels.length < width * height) throw new RangeError('ARGB pixel buffer too small');
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const argb = pixels[index] ?? 0;
    const alpha = (argb >>> 24) & 0xff;
    const target = index * 4;
    rgba[target] = (argb >>> 16) & 0xff;
    rgba[target + 1] = (argb >>> 8) & 0xff;
    rgba[target + 2] = argb & 0xff;
    rgba[target + 3] = alpha === 0 ? 0 : 0xff;
  }
  return encodePngRgba(width, height, rgba);
}

export function encodePngGrayscale(
  width: number,
  height: number,
  pixel: (x: number, y: number) => number,
): Uint8Array {
  const scanlines = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width + 1);
    scanlines[row] = 0;
    for (let x = 0; x < width; x += 1) {
      scanlines[row + 1 + x] = Math.max(0, Math.min(255, Math.trunc(pixel(x, y))));
    }
  }
  return encodePngChunks(width, height, 0, scanlines);
}

export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 3) {
    const b0 = bytes[index] ?? 0;
    const b1 = bytes[index + 1] ?? 0;
    const b2 = bytes[index + 2] ?? 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      BASE64_ALPHABET[(triple >>> 18) & 0x3f] ?? 'A',
      BASE64_ALPHABET[(triple >>> 12) & 0x3f] ?? 'A',
      index + 1 < bytes.length ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] ?? 'A' : '=',
      index + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] ?? 'A' : '=',
    );
  }
  return parts.join('');
}

export function pngDataUri(png: Uint8Array): string {
  return `data:image/png;base64,${encodeBase64(png)}`;
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0)
      | ((bytes[offset + 1] ?? 0) << 8)
      | ((bytes[offset + 2] ?? 0) << 16)
      | ((bytes[offset + 3] ?? 0) << 24)) >>> 0
  );
}

export interface BmpDecodeResult {
  readonly width: number;
  readonly height: number;
  /** RGBA bytes in top-down order. */
  readonly rgba: Uint8Array;
}

/** Decodes the 4bpp indexed bottom-up BMP produced by EvenHubImage.buildBmp. */
export function decodeEvenHubBmp(bmp: Uint8Array, expectedWidth: number, expectedHeight: number): BmpDecodeResult {
  if (bmp.length < 118 || bmp[0] !== 0x42 || bmp[1] !== 0x4d) {
    throw new RangeError('not a 4bpp BMP');
  }
  const pixelOffset = readU32LE(bmp, 10);
  const width = readU32LE(bmp, 18);
  const rawHeight = readU32LE(bmp, 22);
  const bpp = readU16LE(bmp, 28);
  if (width !== expectedWidth || rawHeight !== expectedHeight || bpp !== 4) {
    throw new RangeError('unexpected EvenHub BMP dimensions or depth');
  }
  if (pixelOffset + rawHeight * (((Math.floor((width + 1) / 2) + 3) & ~3)) > bmp.length) {
    throw new RangeError('truncated EvenHub BMP pixel data');
  }
  const palette = new Uint8Array(16);
  for (let index = 0; index < 16; index += 1) {
    palette[index] = byteAt(bmp, 54 + index * 4);
  }
  const rowStride = (Math.floor((width + 1) / 2) + 3) & ~3;
  const rgba = new Uint8Array(width * rawHeight * 4);
  for (let bmpRow = 0; bmpRow < rawHeight; bmpRow += 1) {
    const srcY = rawHeight - 1 - bmpRow;
    const rowOffset = pixelOffset + bmpRow * rowStride;
    for (let x = 0; x < width; x += 1) {
      const packed = byteAt(bmp, rowOffset + (x >> 1));
      const paletteIndex = (x & 1) === 0 ? (packed >>> 4) & 0x0f : packed & 0x0f;
      const gray = palette[paletteIndex] ?? 0;
      const target = (srcY * width + x) * 4;
      rgba[target] = gray;
      rgba[target + 1] = gray;
      rgba[target + 2] = gray;
      rgba[target + 3] = 0xff;
    }
  }
  return { width, height: rawHeight, rgba };
}

export function encodePngFromEvenHubTile(
  tile: EvenHubImageTile,
): Uint8Array {
  const decoded = decodeEvenHubBmp(tile.bmp, tile.width, tile.height);
  return encodePngRgba(decoded.width, decoded.height, decoded.rgba);
}

function lumaFromArgb(argb: number): number {
  const alpha = (argb >>> 24) & 0xff;
  if (alpha === 0) return 0;
  const value = Math.round(
    0.299 * ((argb >>> 16) & 0xff)
      + 0.587 * ((argb >>> 8) & 0xff)
      + 0.114 * (argb & 0xff),
  );
  return (Math.min(15, Math.max(0, value >> 4)) * 17) & 0xff;
}

/** Renders an ARGB image as a grayscale PNG data URI for UI preview and tests. */
export function argbPreviewPngDataUri(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
): { readonly png: Uint8Array; readonly dataUri: string } {
  if (pixels.length < width * height) throw new RangeError('ARGB pixel buffer too small');
  const png = encodePngGrayscale(width, height, (x, y) => lumaFromArgb(pixels[y * width + x] ?? 0));
  return { png, dataUri: pngDataUri(png) };
}

export type RawImageInput =
  | { readonly kind: 'argb'; readonly width: number; readonly height: number; readonly pixels: ArrayLike<number> }
  | { readonly kind: 'rgba'; readonly width: number; readonly height: number; readonly rgba: Uint8Array }
  | { readonly kind: 'png'; readonly bytes: Uint8Array }
  | { readonly kind: 'bmp'; readonly bytes: Uint8Array; readonly width: number; readonly height: number }
  | { readonly kind: 'evenhub-tile'; readonly tile: EvenHubImageTile };

export interface NormalizedRawImage {
  readonly width: number;
  readonly height: number;
  readonly pixels: Int32Array;
  readonly rgba: Uint8Array;
}

export function normalizeRawImage(input: RawImageInput): NormalizedRawImage {
  let width: number;
  let height: number;
  let rgba: Uint8Array;
  if (input.kind === 'argb') {
    if (input.width <= 0 || input.height <= 0 || input.pixels.length < input.width * input.height) {
      throw new RangeError('invalid raw ARGB image');
    }
    width = input.width;
    height = input.height;
    const pixels = new Int32Array(width * height);
    rgba = new Uint8Array(width * height * 4);
    for (let index = 0; index < width * height; index += 1) {
      const argb = input.pixels[index] ?? 0;
      pixels[index] = argb | 0;
      const alpha = (argb >>> 24) & 0xff;
      rgba[index * 4] = (argb >>> 16) & 0xff;
      rgba[index * 4 + 1] = (argb >>> 8) & 0xff;
      rgba[index * 4 + 2] = argb & 0xff;
      rgba[index * 4 + 3] = alpha === 0 ? 0 : 0xff;
    }
    return { width, height, pixels, rgba };
  }
  if (input.kind === 'rgba') {
    if (input.width <= 0 || input.height <= 0 || input.rgba.length !== input.width * input.height * 4) {
      throw new RangeError('invalid raw RGBA image');
    }
    width = input.width;
    height = input.height;
    rgba = input.rgba.slice();
    const pixels = new Int32Array(width * height);
    for (let index = 0; index < width * height; index += 1) {
      const base = index * 4;
      const alpha = rgba[base + 3] ?? 0;
      const argb = ((alpha === 0 ? 0 : 0xff) << 24)
        | ((rgba[base] ?? 0) << 16)
        | ((rgba[base + 1] ?? 0) << 8)
        | (rgba[base + 2] ?? 0);
      pixels[index] = argb | 0;
    }
    return { width, height, pixels, rgba };
  }
  if (input.kind === 'png') {
    const decoded = decodePng(input.bytes);
    return normalizeRawImage({ kind: 'rgba', width: decoded.width, height: decoded.height, rgba: decoded.rgba });
  }
  if (input.kind === 'bmp') {
    const decoded = decodeEvenHubBmp(input.bytes, input.width, input.height);
    return normalizeRawImage({ kind: 'rgba', width: decoded.width, height: decoded.height, rgba: decoded.rgba });
  }
  const decoded = decodeEvenHubBmp(input.tile.bmp, input.tile.width, input.tile.height);
  return normalizeRawImage({ kind: 'rgba', width: decoded.width, height: decoded.height, rgba: decoded.rgba });
}

/** The box an EvenHub image page shows; larger images are scaled down to fit it. */
export const EVENHUB_IMAGE_MAX_WIDTH = 576;
export const EVENHUB_IMAGE_MAX_HEIGHT = 256;

export function scaleRawImageToFit(
  image: NormalizedRawImage,
  maxWidth = EVENHUB_IMAGE_MAX_WIDTH,
  maxHeight = EVENHUB_IMAGE_MAX_HEIGHT,
): NormalizedRawImage {
  if (image.width <= maxWidth && image.height <= maxHeight) return image;
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height, 1);
  const width = Math.max(1, Math.trunc(image.width * scale));
  const height = Math.max(1, Math.trunc(image.height * scale));
  const pixels = new Int32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(image.height - 1, Math.trunc((y * image.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(image.width - 1, Math.trunc((x * image.width) / width));
      pixels[y * width + x] = image.pixels[sy * image.width + sx] ?? 0xff000000;
    }
  }
  return normalizeRawImage({ kind: 'argb', width, height, pixels });
}

export function evenHubPageTilesForImage(image: NormalizedRawImage): EvenHubImageTile[] {
  return EvenHubImage.argbToPageTiles(image.pixels, image.width, image.height);
}
