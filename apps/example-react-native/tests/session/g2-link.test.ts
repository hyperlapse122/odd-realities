import { describe, expect, it } from 'vitest';

import { G2Link } from '@hyperlapse122/odd-realities-react-native/session';
import type { Outcome } from '@hyperlapse122/odd-realities-react-native/transport';
import { FakeFeatureHost, R1TestConnection, TEST_DEVICES } from '../features/health/fakes';

interface HeldRequest {
  readonly magic: number;
  release(): void;
  readonly settled: Promise<Outcome<number>>;
}

function hold(link: G2Link): HeldRequest {
  let release = (): void => {};
  let magic = 0;
  const settled = link.withMagic((reserved) => {
    magic = reserved;
    return new Promise<Outcome<number>>((resolve) => {
      release = () => resolve({ ok: true, value: reserved });
    });
  });
  return { magic, release: () => release(), settled };
}

describe('G2Link request magics', () => {
  it('rejects oversized writes before sending any fragment', async () => {
    const host = new FakeFeatureHost();
    const connection = new R1TestConnection();
    connection.mtu = 23;
    const active = host.attachLink('g2_r', connection, TEST_DEVICES[0]!);
    const result = await new G2Link(host).writePayload('g2_r', active.epoch, active.generation, active,
      1, new Uint8Array(8192), { syncBoth: false, label: 'large', summary: 'large' });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_g2_frame', retryable: false } });
    expect(connection.writes).toHaveLength(0);
  });

  it('never hands out a magic an in-flight request holds, across wraparound', () => {
    const link = new G2Link(new FakeFeatureHost());
    const held = hold(link);

    const allocated = Array.from({ length: 600 }, () => link.fireAndForgetMagic());

    expect(allocated).not.toContain(held.magic);
    expect(Math.min(...allocated)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...allocated)).toBeLessThanOrEqual(255);
  });

  it('fails explicitly when all 255 magics are in flight and reuses one once it settles', async () => {
    const link = new G2Link(new FakeFeatureHost());
    const held = Array.from({ length: 255 }, () => hold(link));
    expect(new Set(held.map((request) => request.magic)).size).toBe(255);

    const exhausted = await link.withMagic(async (magic) => ({ ok: true, value: magic }));
    expect(exhausted).toMatchObject({ ok: false, error: { code: 'g2_magic_exhausted', retryable: true } });
    expect(() => link.fireAndForgetMagic()).toThrow(expect.objectContaining({ code: 'g2_magic_exhausted' }));

    const freed = held[41]!;
    freed.release();
    await freed.settled;

    expect(link.fireAndForgetMagic()).toBe(freed.magic);
    const reserved = await link.withMagic(async (magic) => ({ ok: true, value: magic }));
    expect(reserved).toEqual({ ok: true, value: freed.magic });
  });

  it('releases the magic when the request throws', async () => {
    const link = new G2Link(new FakeFeatureHost());
    const others = Array.from({ length: 254 }, () => hold(link));
    let thrownMagic = 0;

    await expect(link.withMagic((magic) => {
      thrownMagic = magic;
      return Promise.reject(new Error('write exploded'));
    })).rejects.toThrow('write exploded');

    expect(link.fireAndForgetMagic()).toBe(thrownMagic);
    for (const request of others) request.release();
  });
});
