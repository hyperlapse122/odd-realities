import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Emulator, openEmulator, type OutgoingFrame } from '../../src/index.ts';
import { G2_ONLY } from './renode.ts';

let emulator: Emulator;

/** The core loads the external schema whenever this variable is set, and the bundled one otherwise. */
const schema = process.env.ODD_EMULATOR_WIRE_SCHEMA === undefined
  ? { messages: 16, sample: 'DevCfgDataPackage' }
  : { messages: 362, sample: 'G2SettingPackage' };

beforeAll(() => {
  emulator = openEmulator(G2_ONLY);
});

afterAll(() => emulator?.close());

/** Protocol payloads of the messages the firmware sent back. */
const replies = (result: { outgoing: OutgoingFrame[] }) =>
  result.outgoing.flatMap((frame) => (frame.decoded ?? []) as { payload: string }[]).map((packet) => packet.payload);

const auth = () => emulator.g2.message('DevCfgDataPackage', {
  commandId: 4,
  magicRandom: 0x65,
  authMgr: { secAuth: true, phoneType: 4 },
}, { sid: '0x80' });

describe('Even G2 on original firmware (Vitest)', () => {
  it('opens the original firmware and exposes the loaded schema', () => {
    const status = emulator.status();
    expect(status.backend).toBe('renode');
    expect(status.executes_firmware).toBe(true);
    expect(emulator.schemaMessages()).toHaveLength(schema.messages);
    const sample = emulator.schemaMessage(schema.sample);
    expect(sample.name).toBe(schema.sample);
    expect(Array.isArray(sample.fields)).toBe(true);
  });

  it('encodes the golden DevCfg auth vector and completes the handshake', () => {
    const result = auth();
    expect(result.payload_hex).toBe('080410651a0408011004');
    expect(result.frames_sent.length).toBeGreaterThanOrEqual(1);
    // The echo of the request, then the firmware's own secAuth notification.
    expect(replies(result)).toEqual(expect.arrayContaining(['080410651a00', '080410fd011a020801']));
    expect(emulator.g2.snapshot().auth).toBe(true);

    expect(replies(emulator.g2.setRole(1, 2))).toContainEqual(expect.stringMatching(/^08051002/));
    expect(replies(emulator.g2.timeSync(1797504000, 9, 3))).toContainEqual(expect.stringMatching(/^0880011003/));
    emulator.advance(250);
    expect(emulator.events().length).toBeGreaterThan(0);
  });

  it('renders an EvenHub text page, captures touch and produces a PNG/4bpp frame', () => {
    emulator.g2.auth();
    emulator.advance(250);
    emulator.g2.setRole(1, 2);
    const before = emulator.g2.screenshot4bpp();
    const result = emulator.g2.createTextPage('Even Emulator\nHello from the lens', { magic: 3 });
    expect(result.outgoing.length).toBeGreaterThanOrEqual(1);
    emulator.advance(1000);
    expect(emulator.g2.snapshot().display_on).toBe(true);
    expect(emulator.g2.screenshot4bpp().equals(before)).toBe(false);

    const since = emulator.events(0, undefined, 5000).at(-1)?.seq ?? 0;
    emulator.g2.click();
    emulator.advance(100);
    expect(emulator.events(since, undefined, 500).some((event) => event.kind.includes('event') || event.channel === 'input')).toBe(true);

    const png = emulator.g2.screenshotPng(2);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const frame = emulator.g2.screenshot4bpp();
    expect(frame).toHaveLength((576 * 288) / 2);
  });

  it('runs the bundled G2 scenario and rejects unknown requests', () => {
    const result = emulator.scenarioRunFile('g2_evenhub_page.json');
    expect(Array.isArray(result.steps)).toBe(true);
    expect((result.steps as unknown[]).length).toBeGreaterThanOrEqual(6);
    expect((result.snapshot as { g2?: { auth?: boolean } }).g2?.auth).toBe(true);
    expect(emulator.scenarios().some((scenario) => scenario.file === 'g2_evenhub_page.json')).toBe(true);
    expect(() => emulator.g2.message('NoSuchMessage', {})).toThrow();
  });
});
