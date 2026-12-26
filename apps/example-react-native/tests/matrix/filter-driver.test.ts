import { describe, expect, it } from 'vitest';
import { DeviceTime, DriverChannel, filterActions } from '../../scripts/action-matrix.mjs';

describe('action matrix regex filter', () => {
  const entries = [
    { action: 'action-settings-g2-set-brightness' },
    { action: 'action-console-ring-bind-to-glasses' },
    { action: 'action-settings-r1-get' },
  ];

  it('supports the existing JavaScript regex syntax and preserves order', async () => {
    expect(await filterActions('^action-settings-(?:g2|r1)-', entries)).toEqual([entries[0], entries[2]]);
    expect(await filterActions('console(?=-ring)', entries)).toEqual([entries[1]]);
  });

  it('rejects invalid regexes', async () => {
    await expect(filterActions('[', entries)).rejects.toThrow();
  });

  it('bounds a regex that would otherwise take exponential time', async () => {
    await expect(filterActions('^(a+)+$', [{ action: 'a'.repeat(80) + '!' }], 200))
      .rejects.toThrow('--only regex exceeded 200 ms');
  });
});

describe('driver result routing', () => {
  it('ignores unknown and duplicate results and rejects malformed sequence numbers', async () => {
    const driver = new DriverChannel(new DeviceTime((until) => until));
    const url = await driver.listen();
    const post = (body: string) => fetch(`${url}/result`, { method: 'POST', body });
    try {
      const first = driver.send({ op: 'read', target: 'first' });
      const second = driver.send({ op: 'read', target: 'second' });

      for (const body of ['{', '{}', '{"seq":0}', '{"seq":1.5}', '{"seq":"1"}']) {
        expect((await post(body)).status).toBe(400);
      }
      expect((await post('{"seq":999,"ok":true}')).status).toBe(200);
      expect((await post('{"seq":1,"ok":true,"text":"first"}')).status).toBe(200);
      expect(await first).toMatchObject({ seq: 1, text: 'first' });
      expect((await post('{"seq":1,"ok":true,"text":"duplicate"}')).status).toBe(200);
      expect((await post('{"seq":2,"ok":true,"text":"second"}')).status).toBe(200);
      expect(await second).toMatchObject({ seq: 2, text: 'second' });
    } finally {
      driver.close();
    }
  });
});
