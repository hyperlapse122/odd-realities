import { describe, expect, it } from 'vitest';
import { RingProtocol, RingV2, R1HealthProtocol } from '@hyperlapse122/odd-realities-protocol';
import { openEmulator } from '../../src/index.ts';
import { R1_ONLY, R1_251 } from './renode.ts';

const variants = [
  { version: '2.5.0.0005', options: R1_ONLY },
  { version: '2.5.1.0007', options: R1_251 },
] as const;

describe.skipIf(process.env.EVEN_REQUIRE_RENODE !== '1')('R1 health firmware comparison', () => {
  it.each(variants)('records SDK health request responses on $version', ({ version, options }) => {
    const emulator = openEmulator(options);
    try {
      expect(emulator.r1.pairAuth().outgoing.length).toBeGreaterThan(0);
      let seq = 30;
      const send = (bytes: Uint8Array) => {
        const wire = RingProtocol.toFirmwareVariant(bytes);
        const result = emulator.sendWire('r1', 'r1', Buffer.from(wire).toString('hex'));
        const packets = result.outgoing.map(f => RingProtocol.decode(Buffer.from(f.hex, 'hex'))).filter(p => p !== null);
        const req = RingProtocol.decode(wire)!;
        const replies = packets.filter(p => p.seq === req.seq && p.module === req.module && p.cmd === req.cmd && p.sub === req.sub);
        return replies.map(p => ({status: p.status, payload: Buffer.from(p.payload).toString('hex')}));
      };
      const info = send(RingProtocol.buildCommand(seq++, RingV2.MOD_SYSTEM, RingV2.CMD_SYSTEM, RingV2.SUB_DEVICE_INFO));
      expect(Buffer.from(info[0]!.payload, 'hex').subarray(0, 16).toString().split('\0')[0]).toBe(version);
      const commands = [
        ['temperatureDaily', (n: number) => R1HealthProtocol.temperatureDaily(n, R1HealthProtocol.daySelectorPayload(0))],
        ['sportStart', (n: number) => R1HealthProtocol.sportRunStart(n)],
        ['sportStop', (n: number) => R1HealthProtocol.sportRunStop(n)],
        ['heartRead', (n: number) => R1HealthProtocol.heartRateTestOpen(n, false)],
        ['heartSet', (n: number) => R1HealthProtocol.heartRateTestOpen(n, true)],
        ['heartCloseRead', (n: number) => R1HealthProtocol.heartRateTestClose(n, false)],
        ['heartCloseSet', (n: number) => R1HealthProtocol.heartRateTestClose(n, true)],
        ['spo2Read', (n: number) => R1HealthProtocol.spo2TestOpen(n, false)],
        ['spo2Set', (n: number) => R1HealthProtocol.spo2TestOpen(n, true)],
        ['hrvRead', (n: number) => R1HealthProtocol.hrvTestOpen(n, false)],
        ['hrvSet', (n: number) => R1HealthProtocol.hrvTestOpen(n, true)],
        ['vivoRead', (n: number) => R1HealthProtocol.vivoTestOpen(n, false)],
        ['vivoSet', (n: number) => R1HealthProtocol.vivoTestOpen(n, true)],
        ['forceRead', (n: number) => R1HealthProtocol.forceAwakeSleep(n, false)],
        ['forceSet', (n: number) => R1HealthProtocol.forceAwakeSleep(n, true)],
        ['activity', (n: number) => R1HealthProtocol.activityAllDay(n, R1HealthProtocol.daySelectorPayload(0))],
      ] as const;
      for (const [label, build] of commands) {
        const replies = send(build(seq++));
        if (['heartSet', 'heartCloseSet', 'spo2Set', 'hrvSet', 'vivoSet', 'activity'].includes(label)) {
          expect(replies, label).toHaveLength(1);
          expect(replies[0]!.status, label).toBe(3);
        } else {
          expect(replies, label).toEqual([]);
        }
      }
    } finally { emulator.close(); }
  }, 600_000);
});
