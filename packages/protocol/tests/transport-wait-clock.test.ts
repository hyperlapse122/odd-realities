import { describe, expect, it } from 'vitest';

import { parseClientMessage, parseServerMessage } from '../src/transport/index.js';

describe('wait_clock', () => {
  it('carries a device time and refuses anything else', () => {
    const command = { type: 'wait_clock', requestId: 'c1', untilMs: 1500 };
    expect(parseClientMessage(command)).toEqual({ ok: true, value: command });
    for (const untilMs of [-1, 1.5, '1500', null, undefined, Number.POSITIVE_INFINITY]) {
      expect(parseClientMessage({ ...command, untilMs }).ok, String(untilMs)).toBe(false);
    }
  });

  it('answers with the device time reached', () => {
    const response = { type: 'response', command: 'wait_clock', requestId: 'c1', result: { timeMs: 1503 } };
    expect(parseServerMessage(response)).toEqual({ ok: true, value: response });
    for (const result of [{}, { timeMs: -1 }, { timeMs: '1503' }, null]) {
      expect(parseServerMessage({ ...response, result }).ok, JSON.stringify(result)).toBe(false);
    }
  });
});
