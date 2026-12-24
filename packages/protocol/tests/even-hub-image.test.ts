import { describe, expect, it } from 'vitest';
import { EvenHubImage } from '../src/g2/even-hub-image.js';
import { requireAt } from './helpers.js';

function readU32(bmp: Uint8Array, offset: number): number {
  return (
    ((bmp[offset] ?? 0) |
      ((bmp[offset + 1] ?? 0) << 8) |
      ((bmp[offset + 2] ?? 0) << 16) |
      ((bmp[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

describe('EvenHubImageTest', () => {
  it('builds4bppBmpWithFixedHeaderAndPalette', () => {
    const bmp = EvenHubImage.buildBmp(4, 2, (x, y) => (x === 0 && y === 0 ? 15 : 0));
    expect(bmp[0]).toBe(0x42);
    expect(bmp[1]).toBe(0x4d);
    expect(readU32(bmp, 2)).toBe(bmp.length);
    expect(bmp.length).toBe(14 + 40 + 64 + 8);
    expect(bmp[118 + 4]).toBe(0xf0);
  });

  it('splitsLensIntoTilesAndFragments', () => {
    const tiles = EvenHubImage.argbToTiles(new Int32Array(16 * 8).fill(-1), 16, 8);
    expect(tiles).toHaveLength(4);
    expect(tiles.map((tile) => tile.id)).toEqual(['t0-0', 't1-0', 't0-1', 't1-1']);
    const firstTile = requireAt(tiles, 0, 'first tile');
    expect(firstTile.width).toBe(288);
    expect(firstTile.height).toBe(144);
    expect(firstTile.bmp.length).toBe(EvenHubImage.buildBmp(288, 144, () => 15).length);
    expect(
      tiles.every((tile) => EvenHubImage.planFragments(tile.id, tile.bmp, 4096).length === 6),
    ).toBe(true);

    const fragments = EvenHubImage.planFragments(
      't0-0',
      new Uint8Array(9000),
      3800,
    );
    expect(fragments.map((fragment) => fragment.data.length)).toEqual([3800, 3800, 1400]);
    expect(fragments.map((fragment) => fragment.offset)).toEqual([0, 3800, 7600]);
    expect(fragments[fragments.length - 1]?.isLast).toBe(true);
    expect(fragments.slice(0, -1).some((fragment) => fragment.isLast)).toBe(false);
  });
});

describe('EvenHubImagePortableCoverage', () => {
  it('builds4bppBmpHeaderPaletteAndPaddingForOddWidths', () => {
    const bmp = EvenHubImage.buildBmp(3, 3, (x, y) => x + y);
    expect(readU32(bmp, 2)).toBe(bmp.length);
    expect(readU32(bmp, 10)).toBe(118);
    expect(readU32(bmp, 14)).toBe(40);
    expect(readU32(bmp, 18)).toBe(3);
    expect(readU32(bmp, 22)).toBe(3);
    expect(readU32(bmp, 34)).toBe(12);
    expect(readU32(bmp, 46)).toBe(16);
    expect(bmp.length).toBe(118 + 12);
    for (let index = 0; index < 16; index += 1) {
      const offset = 54 + index * 4;
      expect(bmp[offset]).toBe(index * 17);
      expect(bmp[offset + 1]).toBe(index * 17);
      expect(bmp[offset + 2]).toBe(index * 17);
      expect(bmp[offset + 3]).toBe(0);
    }
    expect(bmp[118]).toBe(0x23);
    expect(bmp[119]).toBe(0x40);
    expect(bmp[120]).toBe(0);
    expect(bmp[121]).toBe(0);
    expect(bmp[bmp.length - 4]).toBe(0x01);
    expect(bmp[bmp.length - 3]).toBe(0x20);
    expect(bmp[bmp.length - 2]).toBe(0);
    expect(bmp[bmp.length - 1]).toBe(0);
  });

  it('buildsPageTilesAtNavOffsetAndHandlesFragments', () => {
    const pixels = new Int32Array(576 * 256).fill(0xff000000);
    const tiles = EvenHubImage.argbToPageTiles(pixels, 576, 256);
    expect(tiles.map((tile) => tile.id)).toEqual(['t0-0', 't1-0', 't0-1', 't1-1']);
    expect(tiles.map((tile) => [tile.x, tile.y, tile.width, tile.height])).toEqual([
      [0, 32, 288, 128],
      [288, 32, 288, 128],
      [0, 160, 288, 128],
      [288, 160, 288, 128],
    ]);
    const first = requireAt(tiles, 0, 'page tile');
    expect(first.bmp.length).toBe(118 + 128 * 144);
    expect(EvenHubImage.planFragments(first.id, first.bmp, 4096)).toHaveLength(5);

    const empty = EvenHubImage.planFragments('empty', new Uint8Array(0));
    expect(empty).toHaveLength(1);
    expect(requireAt(empty, 0, 'empty fragment')).toEqual({
      tileId: 'empty',
      index: 0,
      offset: 0,
      data: new Uint8Array(0),
      isLast: true,
    });
    expect(EvenHubImage.planFragments('one', new Uint8Array(1), 4096)).toEqual([
      {
        tileId: 'one',
        index: 0,
        offset: 0,
        data: new Uint8Array(1),
        isLast: true,
      },
    ]);
    expect(() => EvenHubImage.planFragments('bad', new Uint8Array(1), 0)).toThrow(
      'maxSize must be > 0',
    );
  });

  it('validatesSizesAndBuildsSamples', () => {
    expect(() => EvenHubImage.buildBmp(0, 1, () => 0)).toThrow('invalid image size 0x1');
    expect(() => EvenHubImage.argbToTiles([], 0, 1)).toThrow('invalid source size');
    expect(() => EvenHubImage.argbToTiles([1], 2, 2)).toThrow('pixel buffer too small');
    expect(() =>
      EvenHubImage.argbToTiles(new Int32Array(4), 2, 2, 100, 100, 19, 20),
    ).toThrow('tile size out of G2 limits: 19x20');
    expect(() =>
      EvenHubImage.argbToTiles(new Int32Array(4), 2, 2, 576, 288, 288, 144, 0, 0, -1, 1),
    ).toThrow('Illegal Capacity: -1');

    const sample = EvenHubImage.samplePixels(12, 12);
    expect(sample.length).toBe(144);
    expect(sample[0]).toBe(-1);
    expect(EvenHubImage.sampleTiles()).toHaveLength(4);
  });
});
