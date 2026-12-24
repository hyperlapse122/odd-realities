/** Firmware sets for tests. A test boots only the devices it drives: each boot costs tens of seconds. */
import { EvenHubProto } from '@hyperlapse122/odd-realities-protocol';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RawGattClient } from '../../src/gatt-client.ts';
import type { Emulator, EmulatorOptions } from '../../src/index.ts';

const cache = process.env.EVEN_FIRMWARE_CACHE ?? join(homedir(), '.cache/odd-realities/firmware');

export const G2_251_BUNDLE = join(cache, 'g2/2.5.1.12/bundle.bin');
export const G2_BUNDLE = join(cache, 'g2/2.5.0.14/bundle.bin');
export const R1_251 = {
  r1App: join(cache, 'r1/2.5.1.0007/application.bin'),
  r1Dat: join(cache, 'r1/2.5.1.0007/application.dat'),
} satisfies EmulatorOptions;
export const R1_APPLICATION = join(cache, 'r1/2.5.0.0005/application.bin');
export const R1_INIT_PACKET = join(cache, 'r1/2.5.0.0005/application.dat');

export const G2_ONLY = { seed: 7, g2Bundle: G2_BUNDLE } satisfies EmulatorOptions;
export const R1_ONLY = { seed: 7, r1App: R1_APPLICATION, r1Dat: R1_INIT_PACKET } satisfies EmulatorOptions;
/** Right lens and ring. */
export const PAIR = { ...G2_ONLY, ...R1_ONLY } satisfies EmulatorOptions;
/** Both lenses and ring; only this set has a left mic. */
export const DUAL = { ...PAIR, g2DualFirmware: true } satisfies EmulatorOptions;
/** `DUAL` with the G2 OTA services and the reboot after a transfer. */
export const DUAL_OTA = { ...DUAL, g2OtaReboot: true } satisfies EmulatorOptions;

/**
 * Makes the left lens stream mic frames. The firmware does so only for an authorized phone that has
 * an open EvenHub page and asked for audio. Needs `DUAL` or `DUAL_OTA`.
 */
export function openLeftMic(emulator: Emulator, keepAlive?: () => void): void {
  emulator.g2.auth();
  const page = EvenHubProto.createPage('Audio', 'mic', 2);
  emulator.g2.send('0xE0', Buffer.from(page).toString('hex'), { flags: 0x20 });
  // The firmware drops an audio command that arrives before the page is up.
  // Synchronous Renode calls can starve timers past the bridge idle deadline.
  keepAlive?.();
  emulator.advance(500);
  keepAlive?.();
  const since = emulator.lastEventSeq();
  emulator.g2.send('0xE0', '080f10669201020801', { flags: 0x20 });
  emulator.advance(100);
  // The reply is in the event log whether this send or a running bridge pump drained it.
  const opened = emulator
    .events(since, undefined, 100_000)
    .some((event) => event.kind === 'wire_out' && String(event.data.hex).includes('081010669a01020801'));
  if (!opened) throw new Error('firmware did not open the left mic');
}

/** 100 ms of a 16 kHz PCM16 tone. */
const TONE = Array.from({ length: 800 }, () => [0x00, 0x24, 0x00, 0xdc]).flat();

export function speakIntoLeftMic(emulator: Emulator): void {
  emulator.inject('g2', 'mic_pcm', { lens: 'left', path: 'i2s0', format: 'pcm16le', clear: true, data: TONE });
  emulator.advance(100);
}

/** Real firmware can take seconds to answer, past the raw client's 3 s default. */
const FIRMWARE_WAIT_MS = 120_000;

/** Gives every wait on `client` at least `FIRMWARE_WAIT_MS`. */
export function awaitingFirmware(client: RawGattClient): RawGattClient {
  const wait = client.waitForMessage.bind(client);
  client.waitForMessage = (predicate, timeoutMs = 0) => wait(predicate, Math.max(timeoutMs, FIRMWARE_WAIT_MS));
  return client;
}
