import { readU16Le, readU32Le } from '../byte/bytes.js';
import { RingPacket, RingProtocol, RingV2 } from './ring-protocol.js';

const EMPTY = new Uint8Array(0);

export interface ParsedHealth {
  metric: string;
  summary: string;
  values: Record<string, number>;
}

function u16le(data: Uint8Array, offset: number): number {
  return readU16Le(data, offset);
}

function u32le(data: Uint8Array, offset: number): number {
  if (offset + 4 > data.length) return 0;
  return readU32Le(data, offset);
}

export class R1HealthProtocol {
  private constructor() {}

  static heartRateTestOpen(seq: number, setMethod = false): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_HEART_RATE,
      RingV2.SUB_HEART_RATE_TEST_OPEN,
      EMPTY,
      setMethod,
    );
  }

  static heartRateTestClose(seq: number, setMethod = false): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_HEART_RATE,
      RingV2.SUB_HEART_RATE_TEST_CLOSE,
      EMPTY,
      setMethod,
    );
  }

  static spo2TestOpen(seq: number, setMethod = false): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_SPO2,
      RingV2.SUB_SPO2_TEST_OPEN,
      EMPTY,
      setMethod,
    );
  }

  static temperatureDaily(seq: number, payload: Uint8Array = EMPTY): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_TEMPERATURE,
      RingV2.SUB_DAILY,
      payload,
    );
  }

  static hrvTestOpen(seq: number, setMethod = false): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_HRV,
      RingV2.SUB_HRV_TEST_OPEN,
      EMPTY,
      setMethod,
    );
  }

  static activityDaily(seq: number, payload: Uint8Array = EMPTY): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_ACTIVITY,
      RingV2.SUB_DAILY,
      payload,
    );
  }

  static activityAllDay(seq: number, payload: Uint8Array = EMPTY): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_ACTIVITY,
      RingV2.SUB_ALL_DAY_ACTIVITY,
      payload,
    );
  }

  static sleepDaily(seq: number, payload: Uint8Array = EMPTY): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_SLEEP,
      RingV2.SUB_DAILY,
      payload,
    );
  }

  static forceAwakeSleep(seq: number, setMethod = false): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_SLEEP,
      RingV2.SUB_FORCE_AWAKE,
      EMPTY,
      setMethod,
    );
  }

  static sportRunStart(seq: number, payload: Uint8Array = EMPTY): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_SPORT,
      RingV2.CMD_SPORT_RUN_CTRL,
      RingV2.SUB_SPORT_RUN_START,
      payload,
    );
  }

  static sportRunStop(seq: number, payload: Uint8Array = EMPTY): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_SPORT,
      RingV2.CMD_SPORT_RUN_CTRL,
      RingV2.SUB_SPORT_RUN_STOP,
      payload,
    );
  }

  static vivoTestOpen(seq: number, setMethod = false): Uint8Array {
    return RingProtocol.buildCommand(
      seq,
      RingV2.MOD_HEALTH,
      RingV2.CMD_VIVO,
      RingV2.SUB_VIVO_TEST_OPEN,
      EMPTY,
      setMethod,
    );
  }

  static daySelectorPayload(dayIndex: number): Uint8Array {
    const payload = new Uint8Array(4);
    for (let index = 0; index < 4; index += 1) {
      payload[index] = (dayIndex >>> (8 * index)) & 0xff;
    }
    return payload;
  }

  static parse(packet: RingPacket, options: { allowHeuristics?: boolean } = {}): ParsedHealth {
    if (!packet.v2) {
      return {
        metric: 'legacy',
        summary: `legacy cmd=${packet.cmd} sub=${packet.sub} ${packet.payload.length}B`,
        values: {},
      };
    }
    const payload = packet.payload;
    let metric: string;
    switch (packet.cmdOrdinal) {
      case RingV2.CMD_HEART_RATE:
        metric = 'heartRate';
        break;
      case RingV2.CMD_SPO2:
        metric = 'spo2';
        break;
      case RingV2.CMD_TEMPERATURE:
        metric = 'temperature';
        break;
      case RingV2.CMD_HRV:
        metric = 'hrv';
        break;
      case RingV2.CMD_ACTIVITY:
        metric = 'activity';
        break;
      case RingV2.CMD_SLEEP:
        metric = 'sleep';
        break;
      case RingV2.CMD_SPORT_RUN_CTRL:
        metric = 'sportCtrl';
        break;
      case RingV2.CMD_SPORT_RUN_DATA:
        metric = 'sportRunData';
        break;
      case RingV2.CMD_VIVO:
        metric = 'vivo';
        break;
      case RingV2.CMD_SPORT_STATE:
        metric = 'sportState';
        break;
      default:
        metric = `health${packet.cmdOrdinal}`;
        break;
    }
    const subName =
      packet.cmdOrdinal >= 0
        ? RingV2.subName(packet.cmdOrdinal, packet.sub)
        : `sub${packet.sub}`;
    const allowHeuristics = options.allowHeuristics ?? true;
    const values: Record<string, number> = {};
    if (!allowHeuristics && (packet.status & 1) !== 0) {
      return { metric, summary: `${metric}/${subName} ${payload.length}B`, values };
    }
    const extra: string[] = [];

    if (packet.cmdOrdinal === RingV2.CMD_SPORT_STATE && payload.length >= 6) {
      const stateCode = payload[5]!;
      values['stateCode'] = stateCode;
      extra.push(` state=${stateCode}`);
    }
    if (packet.cmdOrdinal === RingV2.CMD_SPORT_RUN_DATA && payload.length >= 12) {
      const duration = u32le(payload, 3);
      const distance = u16le(payload, 7);
      values['duration'] = duration;
      values['distance'] = distance;
      extra.push(` duration=${duration} distance=${distance}`);
      if (payload.length >= 13 || allowHeuristics) {
        const calories = u32le(payload, 9);
        values['calories'] = calories;
        extra.push(` calories=${calories}`);
      }
    }
    if (packet.cmdOrdinal === RingV2.CMD_VIVO && payload.length === 7) {
      const resultType = payload[6]!;
      values['resultType'] = resultType;
      extra.push(` resultType=${resultType}`);
    }
    if (allowHeuristics && packet.cmdOrdinal === RingV2.CMD_HEART_RATE && payload.length >= 6) {
      for (const byte of payload) {
        if (byte >= 30 && byte <= 220) {
          values['bpm'] = byte;
          extra.push(` bpm=${byte}`);
          break;
        }
      }
    }
    if (allowHeuristics && packet.cmdOrdinal === RingV2.CMD_SPO2 && payload.length > 0) {
      for (const byte of payload) {
        if (byte >= 70 && byte <= 100) {
          values['spo2'] = byte;
          extra.push(` spo2=${byte}`);
          break;
        }
      }
    }
    if (allowHeuristics && packet.cmdOrdinal === RingV2.CMD_HRV && payload.length >= 2) {
      const hrv = u16le(payload, 0);
      values['hrv'] = hrv;
      extra.push(` hrv=${hrv}`);
    }
    if (allowHeuristics && packet.cmdOrdinal === RingV2.CMD_TEMPERATURE && payload.length >= 2) {
      const temperature = u16le(payload, 0);
      values['temperature'] = temperature;
      extra.push(` temperature=${temperature}`);
    }

    return {
      metric,
      summary: `${metric}/${subName} ${payload.length}B${extra.join('')}`,
      values,
    };
  }
}
