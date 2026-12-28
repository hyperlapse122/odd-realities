import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  createEvenLc3,
  decodeBase64Strict,
  encodeBase64,
  type EvenLc3NativeModule,
  type Lc3DecodeResult,
  type Lc3DecodedPacket,
  type Lc3OpenOptions,
} from '../src/even-lc3';

const fixtureRoot = join(__dirname, '../fixtures');
const valid204 = JSON.parse(readFileSync(join(fixtureRoot, 'valid-packet-204.json'), 'utf8'));
const valid205 = JSON.parse(readFileSync(join(fixtureRoot, 'valid-packet-205.json'), 'utf8'));

function bytesFromBase64(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, 'base64'));
}

function base64FromBytes(value: Uint8Array): string {
  return Buffer.from(value).toString('base64');
}

function syntheticPcm(): Uint8Array {
  return Uint8Array.from({ length: 1600 }, (_, index) => (index * 7 + 3) & 0xff);
}

function successResult(packet: Uint8Array, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const pcm = syntheticPcm();
  return {
    ok: true,
    pcmBase64: base64FromBytes(pcm),
    pcmBytes: pcm.length,
    frames: 5,
    okFrames: 5,
    plcFrames: 0,
    frameStatus: ['ok', 'ok', 'ok', 'ok', 'ok'],
    rawBase64: base64FromBytes(packet),
    rawBytes: packet.length,
    streamBase64: base64FromBytes(packet.subarray(0, 200)),
    streamBytes: 200,
    metadataBase64: base64FromBytes(packet.subarray(200)),
    metadataBytes: packet.length - 200,
    ...overrides,
  };
}

function fakeNative(
  overrides: Partial<EvenLc3NativeModule> = {},
): EvenLc3NativeModule & { calls: string[] } {
  const calls: string[] = [];
  const native: EvenLc3NativeModule & { calls: string[] } = {
    calls,
    async open(dtUs, srHz, channels, frameBytes) {
      calls.push(`open:${dtUs}:${srHz}:${channels}:${frameBytes}`);
      return { ok: true, handle: 17 };
    },
    async reset(handle) {
      calls.push(`reset:${handle}`);
      return { ok: true };
    },
    async decodePacket(handle, packetBase64) {
      calls.push(`decode:${handle}:${packetBase64.length}`);
      return successResult(bytesFromBase64(packetBase64));
    },
    async close(handle) {
      calls.push(`close:${handle}`);
      return { ok: true };
    },
    ...overrides,
  };
  return native;
}

function expectDecoded(result: Lc3DecodeResult): Lc3DecodedPacket {
  if (!result.ok) throw new Error(`expected decode success, got ${result.code}`);
  return result;
}

describe('even-lc3 portable wrapper', () => {
  it('returns module_unavailable when native module is absent and on other platforms', async () => {
    const missing = createEvenLc3(null, 'android');
    expect(missing.isSupported()).toBe(false);
    expect(await missing.open()).toMatchObject({ ok: false, code: 'module_unavailable' });
    expect(await missing.decodePacket(1, new Uint8Array(204))).toMatchObject({
      ok: false,
      code: 'module_unavailable',
    });

    const native = fakeNative({
      async open() {
        throw new Error('must not be called');
      },
    });
    const other = createEvenLc3(native, 'other');
    expect(other.isSupported()).toBe(false);
    expect(await other.open()).toMatchObject({ ok: false, code: 'module_unavailable' });
    expect(native.calls).toEqual([]);
  });

  it('opens fixed LC3 config and rejects invalid config before calling native', async () => {
    const native = fakeNative();
    const lc3 = createEvenLc3(native, 'android');
    expect(await lc3.open()).toEqual({
      ok: true,
      handle: 17,
      config: { dtUs: 10000, srHz: 16000, channels: 1, frameBytes: 40 },
    });
    for (const options of [
      { dtUs: 7500 },
      { srHz: 8000 },
      { channels: 2 },
      { frameBytes: 39 },
      { frameBytes: 80 },
    ] as unknown as Lc3OpenOptions[]) {
      expect(await lc3.open(options)).toMatchObject({ ok: false, code: 'invalid_config' });
    }
    expect(native.calls).toEqual(['open:10000:16000:1:40']);
  });

  it('normalizes invalid handles and malformed open responses', async () => {
    const native = fakeNative({
      async open() {
        return { ok: true, handle: 0 };
      },
    });
    const lc3 = createEvenLc3(native, 'ios');
    expect(await lc3.open()).toMatchObject({ ok: false, code: 'invalid_native_result' });
    expect(await lc3.reset(0)).toMatchObject({ ok: false, code: 'invalid_handle' });
    expect(await lc3.close(-1)).toMatchObject({ ok: false, code: 'invalid_handle' });
    expect(await lc3.decodePacket(1.5, new Uint8Array(204))).toMatchObject({
      ok: false,
      code: 'invalid_handle',
    });
  });

  it('decodes 204 and 205 packets into typed PCM and exact boundaries', async () => {
    const native = fakeNative();
    const lc3 = createEvenLc3(native, 'ios');
    const packet204 = bytesFromBase64(valid204.packetBase64);
    const packet205 = bytesFromBase64(valid205.packetBase64);
    const decoded204 = expectDecoded(await lc3.decodePacket(17, packet204));
    expect(decoded204.pcm).toBeInstanceOf(Uint8Array);
    expect(decoded204.pcmBytes).toBe(1600);
    expect(decoded204.pcmBase64).toBe(base64FromBytes(syntheticPcm()));
    expect(decoded204.frames).toBe(5);
    expect(decoded204.okFrames).toBe(5);
    expect(decoded204.plcFrames).toBe(0);
    expect(decoded204.frameStatus).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(decoded204.raw).toEqual(packet204);
    expect(decoded204.stream).toEqual(packet204.subarray(0, 200));
    expect(decoded204.metadata).toEqual(packet204.subarray(200));
    expect(decoded204.rawBytes).toBe(204);
    expect(decoded204.metadataBytes).toBe(4);
    expect(decoded204.config).toEqual({ dtUs: 10000, srHz: 16000, channels: 1, frameBytes: 40 });

    const decoded205 = expectDecoded(await lc3.decodePacket(17, packet205));
    expect(decoded205.metadata).toEqual(packet205.subarray(200));
    expect(decoded205.metadataBytes).toBe(5);
    expect(decoded205.pcmBase64).toBe(decoded204.pcmBase64);
  });

  it('accepts stream-only 200-byte input and reports PLC metrics without failing', async () => {
    const native = fakeNative({
      async decodePacket(_handle, packetBase64) {
        const packet = bytesFromBase64(packetBase64);
        return successResult(packet, {
          okFrames: 0,
          plcFrames: 5,
          frameStatus: ['plc', 'plc', 'plc', 'plc', 'plc'],
        });
      },
    });
    const lc3 = createEvenLc3(native, 'android');
    const decoded = expectDecoded(await lc3.decodePacket(17, new Uint8Array(200)));
    expect(decoded.okFrames).toBe(0);
    expect(decoded.plcFrames).toBe(5);
    expect(decoded.metadataBytes).toBe(0);
    expect(decoded.metadata).toEqual(new Uint8Array(0));
  });

  it('rejects invalid lengths before calling native', async () => {
    const native = fakeNative();
    const lc3 = createEvenLc3(native, 'ios');
    for (const length of [0, 199, 203, 206, 1000]) {
      expect(await lc3.decodePacket(17, new Uint8Array(length))).toMatchObject({
        ok: false,
        code: 'invalid_length',
      });
    }
    // @ts-expect-error validate runtime callers that bypass TypeScript
    expect(await lc3.decodePacket(17, [1, 2, 3])).toMatchObject({
      ok: false,
      code: 'invalid_argument',
    });
    expect(native.calls).toEqual([]);
  });

  it('normalizes native errors and rejects inconsistent native decode results', async () => {
    const packet = bytesFromBase64(valid204.packetBase64);
    const errors = createEvenLc3(
      fakeNative({
        async decodePacket() {
          return { ok: false, code: 'closed_handle', message: 'closed_handle' };
        },
        async reset() {
          return { ok: false, code: 'closed_handle', message: 'closed_handle' };
        },
        async close() {
          return { ok: false, code: 'closed_handle', message: 'closed_handle' };
        },
      }),
      'android',
    );
    expect(await errors.decodePacket(17, packet)).toEqual({
      ok: false,
      code: 'closed_handle',
      message: 'closed_handle',
    });
    expect(await errors.reset(17)).toEqual({
      ok: false,
      code: 'closed_handle',
      message: 'closed_handle',
    });
    expect(await errors.close(17)).toEqual({
      ok: false,
      code: 'closed_handle',
      message: 'closed_handle',
    });

    const malformed = createEvenLc3(
      fakeNative({
        async decodePacket(handle, packetBase64) {
          const actual = bytesFromBase64(packetBase64);
          return successResult(actual, { pcmBytes: 320, pcmBase64: base64FromBytes(syntheticPcm()) });
        },
      }),
      'ios',
    );
    expect(await malformed.decodePacket(17, packet)).toMatchObject({
      ok: false,
      code: 'invalid_native_result',
    });

    const throws = createEvenLc3(
      fakeNative({
        async decodePacket() {
          throw new Error('bridge failure');
        },
      }),
      'ios',
    );
    expect(await throws.decodePacket(17, packet)).toMatchObject({
      ok: false,
      code: 'native_error',
    });
  });

  it('rejects a success result that reports an error frame status', async () => {
    const packet = bytesFromBase64(valid204.packetBase64);
    const lc3 = createEvenLc3(
      fakeNative({
        async decodePacket() {
          return successResult(packet, {
            okFrames: 4,
            frameStatus: ['ok', 'ok', 'ok', 'ok', 'error'],
          });
        },
      }),
      'ios',
    );
    expect(await lc3.decodePacket(17, packet)).toMatchObject({
      ok: false,
      code: 'invalid_native_result',
    });
  });

  it('round-trips canonical base64 without Node Buffer in the runtime helper', () => {
    for (let length = 0; length <= 10; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + length) & 0xff);
      const encoded = encodeBase64(bytes);
      expect(decodeBase64Strict(encoded)).toEqual(bytes);
    }
    expect(encodeBase64(Uint8Array.from([0, 1, 2, 3]))).toBe('AAECAw==');
    expect(decodeBase64Strict('AAECAw==')).toEqual(Uint8Array.from([0, 1, 2, 3]));
    for (const invalid of ['A', 'AA=A', '====', 'A===', '!!!!', 'AAECAw=']) {
      expect(decodeBase64Strict(invalid)).toBeNull();
    }
    const native = fakeNative();
    const lc3 = createEvenLc3(native, 'android');
    expect(lc3.isSupported()).toBe(true);
  });
});
