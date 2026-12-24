import type { Emulator } from '../../src/index.ts';

/**
 * The `send_wire(device, channel, data)` calls the emulator received after `since`, read back from
 * its `wire_in` events and shaped like the call arguments, so a test sees exactly what the bridge
 * wrote without hooking the bridge.
 */
export function wireWrites(emulator: Emulator, since: number): Array<[string, string, string]> {
  return emulator.events(since, undefined, 20_000)
    .filter((event) => event.kind === 'wire_in')
    .map((event) => [event.device, String(event.data.channel), `b64:${Buffer.from(String(event.data.hex), 'hex').toString('base64')}`]);
}
