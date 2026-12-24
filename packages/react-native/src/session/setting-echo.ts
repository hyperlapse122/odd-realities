import { G2SettingCommand, G2SettingProto, ProtoReader, type G2SettingEvent } from '@hyperlapse122/odd-realities-protocol';

type Info = NonNullable<G2SettingEvent['info']>;

// The firmware encodes a disabled switch as a present, empty submessage.
// Preserve the distinction between an explicit zero and an absent setting.
export function parseSettingReply(payload: Uint8Array, renode: boolean): G2SettingEvent {
  const event = G2SettingProto.parse(payload);
  if (!renode || event.commandId !== G2SettingCommand.DEVICE_RECEIVE_INFO || event.info === null) return event;
  const fields = new ProtoReader(payload).message(3);
  if (fields?.bytes(5)?.length === 0) event.info.wearDetection = 0;
  if (fields?.bytes(6)?.length === 0) event.info.silentMode = 0;
  if (fields?.bytes(4)?.length === 0) event.info.headUpSwitch = 0;
  // Renode returns only nonzero fields in the applied Universe submessage.
  if (fields?.message(9)) {
    event.info.unitFormat ??= 0;
    event.info.distanceUnit ??= 0;
    event.info.timeFormat ??= 0;
    event.info.dateFormat ??= 0;
    event.info.temperatureUnit ??= 0;
  }
  return event;
}

// Renode's G2 firmware returns the applied fields instead of a package-id ACK.
// Brightness responses may omit the unchanged auto-adjust field.
export function matchesSettingEcho(event: G2SettingEvent, magic: number, expected: Info | null): boolean {
  if (expected === null || event.magic !== magic || event.commandId !== G2SettingCommand.DEVICE_RECEIVE_INFO
    || event.info === null || event.deviceRespond !== null || event.appRespond !== null) return false;
  let matched = false;
  for (const key of Object.keys(expected) as (keyof Info)[]) {
    const requested = expected[key];
    const actual = event.info[key];
    if (actual === null && requested === null) continue;
    // Angle-bearing responses omit the disabled switch, just like empty switch messages.
    if (key === 'headUpSwitch' && requested === 0 && actual === null && event.info.headUpAngle !== null) continue;
    if (actual === null && key === 'autoAdjust' && expected.brightnessLevel !== null) continue;
    if (actual instanceof Uint8Array && requested instanceof Uint8Array) {
      if (actual.length !== requested.length || !actual.every((byte, i) => byte === requested[i])) return false;
    } else if (actual !== requested) return false;
    matched = true;
  }
  return matched;
}
