import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createEvenLc3, G2MicStreamDecoder } from '../src/pure.js';
import { createHostLc3Native, type HostLc3Native } from './host-lc3-bridge';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/valid-packet-204.json', import.meta.url), 'utf8'));
const packet = Uint8Array.from(Buffer.from(fixture.packetBase64, 'base64'));

let native: HostLc3Native;

beforeAll(() => {
  native = createHostLc3Native();
});

afterAll(async () => {
  await native?.dispose();
});

describe('G2MicStreamDecoder', () => {
  it('serializes concurrent packets and closes the single decoder handle', async () => {
    const decoder = createEvenLc3(native, 'android');
    const open = vi.spyOn(decoder, 'open');
    const close = vi.spyOn(decoder, 'close');
    const stream = new G2MicStreamDecoder(decoder);
    const [first, second, closed, late] = await Promise.all([
      stream.processPacket(packet),
      stream.processPacket(packet),
      stream.close(),
      stream.processPacket(packet),
    ]);

    expect(first?.decoded).toMatchObject({ ok: true, pcmBytes: 1600 });
    expect(second?.decoded).toMatchObject({ ok: true, pcmBytes: 1600 });
    expect(closed).toEqual({ ok: true });
    expect(late).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(stream.state().decoder).toBe('closed');
  });

  it('copies queued buffers and ignores stale sequence numbers', async () => {
    const stream = new G2MicStreamDecoder(createEvenLc3(null, 'other'));
    const input = Buffer.from([0xcc, 10]);
    const pending = stream.processPacket(input);
    input.fill(0);
    expect((await pending)?.seq).toBe(10);
    await stream.processPacket(Uint8Array.of(0xcc, 9));
    expect((await stream.processPacket(Uint8Array.of(0xcc, 11)))?.droppedDelta).toBe(0);
  });

  it('reads the left firmware sequence from the last byte of a 205-byte notification', async () => {
    const stream = new G2MicStreamDecoder(createEvenLc3(null, 'other'));
    const input = new Uint8Array(205);
    input[0] = 0xcd;
    input[204] = 3;
    await stream.processPacket(input);
    input[204] = 5;
    expect(await stream.processPacket(input)).toMatchObject({ seq: 5, droppedDelta: 1, isResync: false });
  });

  it('reports gaps across wraparound and starts a new baseline on resync and endSession', async () => {
    const stream = new G2MicStreamDecoder(createEvenLc3(null, 'other'));
    await stream.processPacket(Uint8Array.of(0xcc, 254));
    const wrap = await stream.processPacket(Uint8Array.of(0xcc, 1));
    expect(wrap).toMatchObject({ seq: 1, droppedDelta: 2, decoded: { ok: false, code: 'invalid_length' } });

    const resync = await stream.processPacket(Uint8Array.of(0xcd, 10));
    expect(resync).toMatchObject({ seq: 10, droppedDelta: 0, isResync: true });
    expect(stream.state()).toEqual({ decoder: 'unavailable', lastSeq: 10, dropped: 2, resets: 1 });

    await stream.endSession();
    const resumed = await stream.processPacket(Uint8Array.of(0xcc, 22));
    expect(resumed).toMatchObject({ seq: 22, droppedDelta: 0 });
  });
});
