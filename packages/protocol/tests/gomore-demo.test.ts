import { describe, expect, it } from 'vitest';
import { R1HealthProtocol } from '../src/ring/r1-health-protocol.js';
import { RingProtocol, RingV2 } from '../src/ring/ring-protocol.js';
import { requireValue } from './helpers.js';

describe('GoMoreDemoTest', () => {
  it('r1HealthV2CommandsAndParsers', () => {
    const hr = requireValue(
      RingProtocol.decode(R1HealthProtocol.heartRateTestOpen(1)),
      'heart rate open',
    );
    expect(hr.v2).toBe(true);
    expect(hr.module).toBe(RingV2.MOD_HEALTH + 1);
    expect(hr.cmdOrdinal).toBe(RingV2.CMD_HEART_RATE);
    expect(hr.subOrdinal).toBe(RingV2.SUB_HEART_RATE_TEST_OPEN);
    expect(hr.sub).toBe(4);

    const spo2 = requireValue(
      RingProtocol.decode(R1HealthProtocol.spo2TestOpen(2)),
      'spo2 open',
    );
    expect(spo2.subOrdinal).toBe(RingV2.SUB_SPO2_TEST_OPEN);
    const hrv = requireValue(RingProtocol.decode(R1HealthProtocol.hrvTestOpen(3)), 'hrv open');
    expect(hrv.subOrdinal).toBe(RingV2.SUB_HRV_TEST_OPEN);
    const sportStart = requireValue(
      RingProtocol.decode(R1HealthProtocol.sportRunStart(4)),
      'sport start',
    );
    expect(sportStart.module).toBe(RingV2.MOD_SPORT + 1);
    expect(sportStart.sub).toBe(0);

    const statePacket = requireValue(
      RingProtocol.decode(
        RingProtocol.encodeV2Raw(5, 3, 9, 0, Uint8Array.from([0, 0, 0, 0, 0, 3])),
      ),
      'state packet',
    );
    const parsedState = R1HealthProtocol.parse(statePacket);
    expect(parsedState.metric).toBe('sportState');
    expect(parsedState.values['stateCode']).toBe(3);

    const runPacket = requireValue(
      RingProtocol.decode(
        RingProtocol.encodeV2Raw(
          6,
          3,
          8,
          0,
          Uint8Array.from([0, 0, 0, 0x10, 0x0e, 0, 0, 0x80, 0x0b, 0x40, 0x1f, 0, 0]),
        ),
      ),
      'run packet',
    );
    const run = R1HealthProtocol.parse(runPacket);
    expect(run.metric).toBe('sportRunData');
    expect(run.summary).toContain('duration=');

    const vivoPacket = requireValue(
      RingProtocol.decode(
        RingProtocol.encodeV2Raw(7, 2, 8, 2, Uint8Array.from([0, 1, 2, 3, 4, 5, 2])),
      ),
      'vivo packet',
    );
    const vivo = R1HealthProtocol.parse(vivoPacket);
    expect(vivo.metric).toBe('vivo');
    expect(vivo.values['resultType']).toBe(2);

    const run12 = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(8, 3, 8, 0, new Uint8Array(12))),
      'run12 packet',
    );
    expect(R1HealthProtocol.parse(run12).values['calories']).toBe(0);
    expect(R1HealthProtocol.parse(run12, { allowHeuristics: false }).values).not.toHaveProperty('calories');
    expect(R1HealthProtocol.parse(runPacket, { allowHeuristics: false }).values['calories']).toBe(8000);

    const high = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(9, 3, 8, 0, new Uint8Array(13).fill(255))),
      'unsigned sport counters',
    );
    expect(R1HealthProtocol.parse(high, { allowHeuristics: false }).values)
      .toMatchObject({ duration: 0xffffffff, calories: 0xffffffff });

    const temp = requireValue(
      RingProtocol.decode(
        RingProtocol.encodeV2Raw(9, 2, 3, 1, Uint8Array.from([0x70, 0x0e])),
      ),
      'temperature packet',
    );
    expect(R1HealthProtocol.parse(temp).values['temperature']).toBe(3696);
    const hrvPacket = requireValue(
      RingProtocol.decode(
        RingProtocol.encodeV2Raw(10, 2, 4, 1, Uint8Array.from([0x30, 0x00])),
      ),
      'hrv packet',
    );
    expect(R1HealthProtocol.parse(hrvPacket).values['hrv']).toBe(48);
    expect(R1HealthProtocol.parse(hrvPacket, { allowHeuristics: false }).values).toEqual({});

    const sys8 = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(11, 1, 8, 0, new Uint8Array(1))),
      'sys8 packet',
    );
    expect(sys8.cmdOrdinal).toBe(-1);
    const sys9 = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(12, 1, 9, 0, new Uint8Array(1))),
      'sys9 packet',
    );
    expect(sys9.cmdOrdinal).toBe(-1);
    const health9 = requireValue(
      RingProtocol.decode(RingProtocol.encodeV2Raw(13, 2, 9, 0, new Uint8Array(1))),
      'health9 packet',
    );
    expect(health9.cmdOrdinal).toBe(-1);
  });
});
