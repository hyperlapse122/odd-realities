export interface EvenHubImageTile {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  bmp: Uint8Array;
}

export interface EvenHubImageFragment {
  tileId: string;
  index: number;
  offset: number;
  data: Uint8Array;
  isLast: boolean;
}

const GRAY16_PALETTE = new Uint8Array(16 * 4);

for (let index = 0; index < 16; index += 1) {
  const value = index * 17;
  GRAY16_PALETTE[index * 4] = value;
  GRAY16_PALETTE[index * 4 + 1] = value;
  GRAY16_PALETTE[index * 4 + 2] = value;
  GRAY16_PALETTE[index * 4 + 3] = 0;
}

function put16(buffer: Uint8Array, offset: number, value: number): void {
  buffer[offset] = value & 0xff;
  buffer[offset + 1] = (value >>> 8) & 0xff;
}

function put32(buffer: Uint8Array, offset: number, value: number): void {
  buffer[offset] = value & 0xff;
  buffer[offset + 1] = (value >>> 8) & 0xff;
  buffer[offset + 2] = (value >>> 16) & 0xff;
  buffer[offset + 3] = (value >>> 24) & 0xff;
}

function lumaIndex(argb: number): number {
  const alpha = (argb >>> 24) & 0xff;
  if (alpha === 0) return 0;
  const red = (argb >>> 16) & 0xff;
  const green = (argb >>> 8) & 0xff;
  const blue = argb & 0xff;
  const luma = Math.round(0.299 * red + 0.587 * green + 0.114 * blue);
  return Math.min(15, Math.max(0, luma >> 4));
}

export class EvenHubImage {
  static readonly LENS_WIDTH = 576;
  static readonly LENS_HEIGHT = 288;
  static readonly TILE_WIDTH = 288;
  static readonly TILE_HEIGHT = 144;
  static readonly MAX_FRAGMENT_SIZE = 4096;
  static readonly SAFE_FRAGMENT_SIZE = 4096;

  static buildBmp(
    width: number,
    height: number,
    pixel: (x: number, y: number) => number,
  ): Uint8Array {
    if (width <= 0 || height <= 0) {
      throw new RangeError(`invalid image size ${width}x${height}`);
    }
    const bytesPerRow = Math.floor((width + 1) / 2);
    const rowStride = (bytesPerRow + 3) & ~3;
    const pixelDataSize = rowStride * height;
    const fileHeaderSize = 14;
    const dibHeaderSize = 40;
    const paletteSize = GRAY16_PALETTE.length;
    const pixelOffset = fileHeaderSize + dibHeaderSize + paletteSize;
    const fileSize = pixelOffset + pixelDataSize;
    const buffer = new Uint8Array(fileSize);
    buffer[0] = 0x42;
    buffer[1] = 0x4d;
    put32(buffer, 2, fileSize);
    put16(buffer, 6, 0);
    put16(buffer, 8, 0);
    put32(buffer, 10, pixelOffset);
    put32(buffer, 14, dibHeaderSize);
    put32(buffer, 18, width);
    put32(buffer, 22, height);
    put16(buffer, 26, 1);
    put16(buffer, 28, 4);
    put32(buffer, 30, 0);
    put32(buffer, 34, pixelDataSize);
    put32(buffer, 38, 0);
    put32(buffer, 42, 0);
    put32(buffer, 46, 16);
    put32(buffer, 50, 0);
    buffer.set(GRAY16_PALETTE, fileHeaderSize + dibHeaderSize);
    for (let bmpRow = 0; bmpRow < height; bmpRow += 1) {
      const srcY = height - 1 - bmpRow;
      const rowOffset = pixelOffset + bmpRow * rowStride;
      let x = 0;
      while (x < width) {
        const high = pixel(x, srcY) & 0x0f;
        const low = x + 1 < width ? pixel(x + 1, srcY) & 0x0f : 0;
        buffer[rowOffset + (x >> 1)] = (high << 4) | low;
        x += 2;
      }
    }
    return buffer;
  }

  static argbToTiles(
    pixels: ArrayLike<number>,
    srcWidth: number,
    srcHeight: number,
    lensWidth = EvenHubImage.LENS_WIDTH,
    lensHeight = EvenHubImage.LENS_HEIGHT,
    tileWidth = EvenHubImage.TILE_WIDTH,
    tileHeight = EvenHubImage.TILE_HEIGHT,
    originX = 0,
    originY = 0,
    cols = Math.floor((lensWidth + tileWidth - 1) / tileWidth),
    rows = Math.floor((lensHeight + tileHeight - 1) / tileHeight),
  ): EvenHubImageTile[] {
    if (srcWidth <= 0 || srcHeight <= 0) {
      throw new RangeError('invalid source size');
    }
    if (pixels.length < srcWidth * srcHeight) {
      throw new RangeError('pixel buffer too small');
    }
    if (tileWidth < 20 || tileWidth > 288 || tileHeight < 20 || tileHeight > 144) {
      throw new RangeError(`tile size out of G2 limits: ${tileWidth}x${tileHeight}`);
    }
    if (cols * rows < 0) {
      throw new RangeError(`Illegal Capacity: ${cols * rows}`);
    }
    const tiles: EvenHubImageTile[] = [];
    for (let ty = 0; ty < rows; ty += 1) {
      for (let tx = 0; tx < cols; tx += 1) {
        const tileX = originX + tx * tileWidth;
        const tileY = originY + ty * tileHeight;
        const bmp = EvenHubImage.buildBmp(tileWidth, tileHeight, (lx, ly) => {
          const dx = tileX + lx;
          const dy = tileY + ly;
          const sx = Math.min(
            srcWidth - 1,
            Math.trunc((Math.max(dx - originX, 0) * srcWidth) / lensWidth),
          );
          const sy = Math.min(
            srcHeight - 1,
            Math.trunc((Math.max(dy - originY, 0) * srcHeight) / lensHeight),
          );
          const pixel = pixels[sy * srcWidth + sx];
          return lumaIndex(pixel ?? 0);
        });
        tiles.push({
          id: `t${tx}-${ty}`,
          x: tileX,
          y: tileY,
          width: tileWidth,
          height: tileHeight,
          bmp,
        });
      }
    }
    return tiles;
  }

  static argbToPageTiles(
    pixels: ArrayLike<number>,
    srcWidth: number,
    srcHeight: number,
  ): EvenHubImageTile[] {
    return EvenHubImage.argbToTiles(
      pixels,
      srcWidth,
      srcHeight,
      576,
      256,
      288,
      128,
      0,
      32,
      2,
      2,
    );
  }

  static samplePixels(width: number, height: number): Int32Array {
    const pixels = new Int32Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const border =
          x < 6 || y < 6 || x >= width - 6 || y >= height - 6;
        const cross =
          Math.abs(x - Math.floor(width / 2)) < 4 ||
          Math.abs(y - Math.floor(height / 2)) < 4;
        const value =
          border || cross
            ? 255
            : (Math.floor(x / 24) + Math.floor(y / 24)) % 2 === 0
              ? 24
              : 0;
        pixels[y * width + x] = (0xff << 24) | (value << 16) | (value << 8) | value;
      }
    }
    return pixels;
  }

  static planFragments(
    tileId: string,
    bmp: Uint8Array,
    maxSize = EvenHubImage.SAFE_FRAGMENT_SIZE,
  ): EvenHubImageFragment[] {
    if (maxSize <= 0) {
      throw new RangeError('maxSize must be > 0');
    }
    if (bmp.length === 0) {
      return [{ tileId, index: 0, offset: 0, data: new Uint8Array(0), isLast: true }];
    }
    const count = Math.max(1, Math.floor((bmp.length + maxSize - 1) / maxSize));
    const fragments: EvenHubImageFragment[] = [];
    for (let index = 0; index < count; index += 1) {
      const start = index * maxSize;
      const end = Math.min(start + maxSize, bmp.length);
      fragments.push({
        tileId,
        index,
        offset: start,
        data: bmp.slice(start, end),
        isLast: index === count - 1,
      });
    }
    return fragments;
  }

  static sampleTiles(): EvenHubImageTile[] {
    return EvenHubImage.argbToTiles(
      EvenHubImage.samplePixels(EvenHubImage.LENS_WIDTH, EvenHubImage.LENS_HEIGHT),
      EvenHubImage.LENS_WIDTH,
      EvenHubImage.LENS_HEIGHT,
    );
  }
}
