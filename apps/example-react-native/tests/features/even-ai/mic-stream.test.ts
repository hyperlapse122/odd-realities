import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '@hyperlapse122/odd-realities-protocol';

import { createEvenLc3, type EvenLc3Api } from '@hyperlapse122/odd-realities-lc3/pure';
import { EvenMicStream, pcmWaveform } from '../../../src/features/even-ai/mic-stream';
import { createHostLc3Native, type HostLc3Native } from '../../../../../packages/lc3/tests/host-lc3-bridge';

const fixtureRoot = resolve(__dirname, '../../../../../packages/lc3/fixtures');
const valid204 = JSON.parse(readFileSync(join(fixtureRoot, 'valid-packet-204.json'), 'utf8'));
const expected = JSON.parse(readFileSync(join(fixtureRoot, 'expected-decode.json'), 'utf8'));
const packet204 = Uint8Array.from(Buffer.from(valid204.packetBase64, 'base64'));

let bridge: HostLc3Native;
let decoder: EvenLc3Api;

beforeAll(() => {
  bridge = createHostLc3Native();
  decoder = createEvenLc3(bridge, 'android');
});

afterAll(async () => {
  await bridge.dispose();
});

describe('EvenMicStream', () => {
  it('retains ring-like PCM and raw packets with waveform, stats and boundary hash', async () => {
    const stream = new EvenMicStream(decoder, { pcmCapacityBytes: 1024, rawCapacity: 2 });
    const first = await stream.processPacket(packet204, 1000);
    expect(first?.pcmError).toBeNull();
    expect(first?.stats.pcmBytes).toBe(1600);
    expect(first?.stats.pcmRingBytes).toBe(1024);
    expect(first?.stats.pcmFrames).toBe(5);
    expect(first?.stats.pcmSha256).toBe(expected.pcmSha256);
    expect(first?.stats.waveform).toHaveLength(32);
    expect(first?.stats.metadataLength).toBe(4);
    expect(first?.stats.metadataHex).toBe('00010203');
    const firstSnapshot = stream.snapshot();
    expect(firstSnapshot.pcm).toHaveLength(1024);
    expect(firstSnapshot.stats.pcmRingBytes).toBe(1024);
    expect(sha256Hex(firstSnapshot.pcm)).toBe(firstSnapshot.pcmSha256);
    expect(firstSnapshot.rawPackets).toHaveLength(1);
    expect(firstSnapshot.rawPackets[0]?.data).toEqual(packet204);
    expect(firstSnapshot.rawPackets[0]?.metadata).toEqual(packet204.subarray(200));

    const opened = await decoder.open();
    if (!opened.ok) throw new Error(opened.message);
    const direct = await decoder.decodePacket(opened.handle, packet204);
    await decoder.close(opened.handle);
    if (!direct.ok) throw new Error(direct.message);
    expect(firstSnapshot.pcm).toEqual(direct.pcm.subarray(direct.pcm.length - 1024));
    expect(sha256Hex(direct.pcm)).toBe(expected.pcmSha256);
    expect(pcmWaveform(direct.pcm, 16)).toHaveLength(16);
    expect(pcmWaveform(new Uint8Array(0))).toEqual([]);

    await stream.processPacket(packet204, 1020);
    await stream.processPacket(packet204, 1040);
    const thirdSnapshot = stream.snapshot();
    expect(thirdSnapshot.rawPackets).toHaveLength(2);
    expect(thirdSnapshot.rawPackets[0]?.receivedAtMs).toBe(1020);
    expect(thirdSnapshot.rawPackets[1]?.receivedAtMs).toBe(1040);
    expect(thirdSnapshot.stats.pcmBytes).toBe(4800);
    expect(thirdSnapshot.stats.pcmRingBytes).toBe(1024);
    expect(thirdSnapshot.stats.packets).toBe(3);
    expect(thirdSnapshot.stats.bytes).toBe(612);
    expect(thirdSnapshot.stats.lastAtMs).toBe(1040);
    await stream.close();
  });

  it('tracks sequence gaps and 0xCD resync without fabricating PCM', async () => {
    const stream = new EvenMicStream(decoder);
    await stream.processPacket(Uint8Array.of(0xcc, 10), 1000);
    let stats = stream.stats();
    expect(stats.lastSeq).toBe(10);
    expect(stats.dropped).toBe(0);
    expect(stats.resets).toBe(0);
    expect(stats.pcmError).toContain('invalid_length');
    expect(stats.pcmBytes).toBe(0);
    expect(stats.pcmSha256).toBeNull();
    expect(stats.waveform).toEqual([]);

    await stream.processPacket(Uint8Array.of(0xcc, 12), 1010);
    stats = stream.stats();
    expect(stats.lastSeq).toBe(12);
    expect(stats.dropped).toBe(1);

    await stream.processPacket(Uint8Array.of(0xcd, 40), 1020);
    stats = stream.stats();
    expect(stats.lastSeq).toBe(40);
    expect(stats.dropped).toBe(1);
    expect(stats.resets).toBe(1);

    await stream.processPacket(Uint8Array.of(0xcc, 42), 1030);
    stats = stream.stats();
    expect(stats.dropped).toBe(2);
    expect(stats.resets).toBe(1);
    expect(stats.packets).toBe(4);

    const recovered = await stream.processPacket(packet204, 1040);
    expect(recovered?.pcmError).toBeNull();
    expect(recovered?.stats.pcmBytes).toBe(1600);
    expect(recovered?.stats.pcmSha256).toBe(expected.pcmSha256);
    expect(recovered?.stats.decoder).toBe('open');
    await stream.close();
  });

  it('closes handles and clears outputs on reset/close while keeping packet counters', async () => {
    const stream = new EvenMicStream(decoder);
    await stream.processPacket(packet204, 1000);
    expect(stream.stats().pcmBytes).toBe(1600);
    await stream.reset();
    let stats = stream.stats();
    expect(stats.pcmBytes).toBe(0);
    expect(stats.pcmRingBytes).toBe(0);
    expect(stats.pcmError).toBeNull();
    expect(stats.pcmSha256).toBeNull();
    expect(stats.decoder).toBe('idle');
    expect(stats.packets).toBe(1);
    expect(stream.snapshot().pcm).toHaveLength(0);
    expect(stream.snapshot().rawPackets).toHaveLength(0);

    await stream.processPacket(packet204, 1010);
    expect(stream.stats().pcmBytes).toBe(1600);
    expect(stream.stats().decoder).toBe('open');
    await stream.endSession();
    expect(stream.stats().decoder).toBe('idle');
    expect(stream.stats().pcmBytes).toBe(1600);
    await stream.processPacket(packet204, 1020);
    expect(stream.stats().pcmBytes).toBe(3200);
    await stream.close();
    stats = stream.stats();
    expect(stats.decoder).toBe('closed');
    expect(stats.pcmBytes).toBe(0);
    expect(stats.packets).toBe(0);
    expect(stream.snapshot().rawPackets).toHaveLength(0);
    expect(await stream.processPacket(packet204, 1030)).toBeNull();
  });

  it('surfaces module unavailability without sample substitution and reports malformed metadata', async () => {
    const unavailable = createEvenLc3(null, 'android');
    const stream = new EvenMicStream(unavailable);
    const result = await stream.processPacket(packet204, 1000);
    expect(result?.pcmBytes).toBe(0);
    expect(result?.pcmError).toContain('module_unavailable');
    expect(result?.stats.decoder).toBe('unavailable');
    expect(result?.stats.pcmSha256).toBeNull();
    expect(result?.stats.waveform).toEqual([]);
    await stream.close();

    const short = new EvenMicStream(decoder);
    expect(await short.processPacket(new Uint8Array([1]), 990)).toBeNull();
    const shortResult = await short.processPacket(new Uint8Array([1, 2, 3]), 1000);
    expect(shortResult?.pcmError).toContain('invalid_length');
    expect(shortResult?.pcmBytes).toBe(0);
    const tooLong = new Uint8Array(206);
    tooLong.set(packet204);
    const longResult = await short.processPacket(tooLong, 1010);
    expect(longResult?.pcmError).toContain('invalid_length');
    expect(longResult?.stats.metadataLength).toBe(6);
    expect(longResult?.stats.pcmBytes).toBe(0);
    await short.close();
  });
});
