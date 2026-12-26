import { readFileSync } from 'node:fs';

const CRC32_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = (value & 1) !== 0 ? (0xedb88320 ^ (value >>> 1)) : value >>> 1;
  }
  CRC32_TABLE[index] = value >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function evenCrc32c(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x80000000) !== 0 ? (crc << 1) ^ 0x1edc6f41 : crc << 1;
    }
  }
  return crc >>> 0;
}

function crc16Modbus(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

function crc16Ccitt(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('invalid hex payload');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return out;
}

function readVarint(bytes, offset) {
  let result = 0n;
  let shift = 0n;
  let position = offset;
  while (position < bytes.length && shift < 64n) {
    const byte = bytes[position];
    position += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: position };
    shift += 7n;
  }
  throw new Error('truncated varint');
}

/**
 * Minimal protobuf wire reader used only to assert raw emulator wire evidence.
 * It stops at the wire layer and never performs device I/O or mutation.
 */
export function parseProtoFields(bytes) {
  const fields = [];
  let offset = 0;
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    offset = key.next;
    const field = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);
    if (wire === 0) {
      const value = readVarint(bytes, offset);
      offset = value.next;
      fields.push({ field, wire, varint: value.value });
    } else if (wire === 2) {
      const length = readVarint(bytes, offset);
      offset = length.next;
      const end = offset + Number(length.value);
      if (end > bytes.length) throw new Error('truncated length-delimited field');
      fields.push({ field, wire, bytes: bytes.slice(offset, end) });
      offset = end;
    } else if (wire === 1) {
      if (offset + 8 > bytes.length) throw new Error('truncated fixed64 field');
      fields.push({ field, wire, bytes: bytes.slice(offset, offset + 8) });
      offset += 8;
    } else if (wire === 5) {
      if (offset + 4 > bytes.length) throw new Error('truncated fixed32 field');
      fields.push({ field, wire, bytes: bytes.slice(offset, offset + 4) });
      offset += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
  return fields;
}

function fieldBytes(fields, fieldNumber) {
  return fields.find((entry) => entry.field === fieldNumber && entry.bytes !== undefined)?.bytes ?? null;
}

function fieldVarint(fields, fieldNumber) {
  return fields.find((entry) => entry.field === fieldNumber && entry.varint !== undefined)?.varint ?? null;
}

function decodeG2Message(payload) {
  const fields = parseProtoFields(payload);
  return {
    fields,
    commandId: Number(fieldVarint(fields, 1) ?? 0n),
    magic: Number(fieldVarint(fields, 2) ?? 0n),
  };
}

function decodeDevCfg(payload) {
  const message = decodeG2Message(payload);
  const result = { kind: 'g2-devcfg', commandId: message.commandId, magic: message.magic };
  if (message.commandId === 4) {
    const body = fieldBytes(message.fields, 3);
    const fields = body === null ? [] : parseProtoFields(body);
    result.authMgr = {
      secAuth: Number(fieldVarint(fields, 1) ?? 0n),
      phoneType: Number(fieldVarint(fields, 2) ?? 0n),
      result: Number(fieldVarint(fields, 3) ?? 0n),
    };
  } else if (message.commandId === 5) {
    const body = fieldBytes(message.fields, 4);
    const fields = body === null ? [] : parseProtoFields(body);
    result.roleChange = {
      asCmdRole: Number(fieldVarint(fields, 1) ?? 0n),
      result: Number(fieldVarint(fields, 2) ?? 0n),
    };
  } else if (message.commandId === 128) {
    const body = fieldBytes(message.fields, 128);
    const fields = body === null ? [] : parseProtoFields(body);
    result.timeSync = {
      timestamp: Number(fieldVarint(fields, 1) ?? 0n),
      timezone: Number(fieldVarint(fields, 2) ?? 0n),
      result: Number(fieldVarint(fields, 3) ?? 0n),
    };
  }
  return result;
}

function decodeG2Setting(payload) {
  const message = decodeG2Message(payload);
  const result = { kind: 'g2-setting', commandId: message.commandId, magic: message.magic };
  if (message.commandId === 1) {
    const infoBytes = fieldBytes(message.fields, 3);
    const info = infoBytes === null ? [] : parseProtoFields(infoBytes);
    const brightnessBytes = fieldBytes(info, 1);
    const wearBytes = fieldBytes(info, 5);
    const silentBytes = fieldBytes(info, 6);
    const brightness = brightnessBytes === null ? null : parseProtoFields(brightnessBytes);
    const wear = wearBytes === null ? null : parseProtoFields(wearBytes);
    const silent = silentBytes === null ? null : parseProtoFields(silentBytes);
    result.info = {
      autoAdjust: brightness === null ? null : fieldVarint(brightness, 1),
      brightnessLevel: brightness === null ? null : fieldVarint(brightness, 2),
      // The firmware echoes a disabled switch as a present, empty submessage.
      wearDetection: wear === null ? null : fieldVarint(wear, 1) ?? 0n,
      silentMode: silent === null ? null : fieldVarint(silent, 1) ?? 0n,
    };
  }
  return result;
}

function decodeRingFrame(bytes) {
  if (bytes.length < 17 || bytes[0] !== 0x00) {
    throw new Error('not an R1 v2 frame');
  }
  const model = bytes.slice(5);
  const declaredLength = model[8] | (model[9] << 8);
  if (declaredLength !== model.length) {
    throw new Error(`R1 declared length ${declaredLength} != model length ${model.length}`);
  }
  const storedCrc16 = model[10] | (model[11] << 8);
  const zeroed = model.slice();
  zeroed[10] = 0;
  zeroed[11] = 0;
  const computedCrc16 = crc16Modbus(zeroed);
  if (storedCrc16 !== computedCrc16) {
    throw new Error(`R1 CRC-16 mismatch: stored 0x${storedCrc16.toString(16)} computed 0x${computedCrc16.toString(16)}`);
  }
  const storedCrc32 = ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0;
  const computedCrc32 = crc32(model);
  const storedCrc32c = ((bytes[4] << 24) | (bytes[3] << 16) | (bytes[2] << 8) | bytes[1]) >>> 0;
  const variant = storedCrc32 === computedCrc32 ? 'app' : 'firmware';
  if (variant === 'firmware' && storedCrc32c !== evenCrc32c(model)) throw new Error('R1 CRC-32 mismatch');
  return {
    kind: 'r1',
    version: model[0],
    module: model[1],
    moduleVersion: model[2],
    seq: model[3] | (model[4] << 8),
    status: model[5],
    cmd: model[6],
    sub: model[7],
    payload: model.slice(12),
    variant,
  };
}

/** Feeds raw G2 control frames one at a time and returns each message once its last fragment arrives. */
function createG2Assembler() {
  const pending = new Map();
  return (bytes) => {
    if (bytes.length < 8 || bytes[0] !== 0xaa) {
      throw new Error('invalid G2 frame magic');
    }
    const syncId = bytes[2];
    const packetLen = bytes[3];
    const total = bytes[4];
    const serial = bytes[5];
    const serviceId = bytes[6];
    if (total <= 0 || serial <= 0 || serial > total) throw new Error('invalid G2 frame numbering');
    if (bytes.length < 8 + packetLen) throw new Error('truncated G2 frame');
    const isLast = serial === total;
    const payloadLength = isLast ? packetLen - 2 : packetLen;
    const chunk = bytes.slice(8, 8 + payloadLength);
    const key = `${syncId}:${serviceId}`;
    let entry = pending.get(key);
    if (entry === undefined) {
      entry = { total, serviceId, syncId, chunks: new Map(), crc: null };
      pending.set(key, entry);
    }
    entry.chunks.set(serial, chunk);
    if (isLast) {
      entry.crc = bytes[8 + payloadLength] | (bytes[8 + payloadLength + 1] << 8);
    }
    if (entry.chunks.size !== entry.total || entry.crc === null) return null;
    pending.delete(key);
    const parts = [];
    for (let index = 1; index <= entry.total; index += 1) {
      const part = entry.chunks.get(index);
      if (part === undefined) throw new Error('missing G2 fragment');
      parts.push(part);
    }
    const payload = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      payload.set(part, offset);
      offset += part.length;
    }
    if (crc16Ccitt(payload) !== entry.crc) throw new Error('G2 payload CRC-16 mismatch');
    return { serviceId: entry.serviceId, syncId: entry.syncId, payload };
  };
}

function reassembleG2Frames(hexFrames) {
  const feed = createG2Assembler();
  return hexFrames.map((hex) => feed(hexToBytes(hex))).filter((message) => message !== null);
}

/** The firmware's notifications: right-lens G2 control messages and R1 frames. */
function decodeReplies(events) {
  const notifications = (peer, characteristic) => events
    .filter((event) => event.kind === 'wire_out' && event.data?.peer === peer
      && String(event.data.characteristic).toUpperCase().endsWith(characteristic))
    .map((event) => event.data.hex);
  const g2 = reassembleG2Frames(notifications('g2_r', G2_NOTIFY_CHARACTERISTIC));
  return {
    devCfg: g2.filter((message) => message.serviceId === 0x80).map((message) => decodeDevCfg(message.payload)),
    settings: g2.filter((message) => message.serviceId === 0x09).map((message) => decodeG2Setting(message.payload)),
    r1Frames: notifications('r1', R1_NOTIFY_CHARACTERISTIC).map((hex) => decodeRingFrame(hexToBytes(hex))),
  };
}

/** Field 1 of a G2 protobuf message, or null for a service whose payload is not protobuf. */
function g2CommandIdOrNull(payload) {
  try {
    return decodeG2Message(payload).commandId;
  } catch {
    return null;
  }
}

const G2_PEERS = new Set(['g2_r', 'g2_l']);
const G2_CONTROL_CHARACTERISTIC = '5401';
const G2_NOTIFY_CHARACTERISTIC = '5402';
const R1_NOTIFY_CHARACTERISTIC = 'BAE80013';
/** R1 status of a frame that acknowledges a request with success. */
const R1_ACK_OK = 3;
const R1_MAIN_CHARACTERISTIC = 'BAE80012';

/**
 * Decodes every `wire_in` event (a raw write the app made) into its frame: a reassembled G2 control
 * message with service id and protobuf command id, an R1 app frame with module/cmd/sub, or the raw
 * bytes when the characteristic carries neither. Undecodable writes stay in the list with an error.
 */
export function decodeWireIn(events) {
  return decodeWire(events, 'wire_in', G2_CONTROL_CHARACTERISTIC, R1_MAIN_CHARACTERISTIC);
}

/** The messages the firmware sent to the phone, decoded the way `decodeWireIn` decodes writes. */
export function decodeWireOut(events) {
  return decodeWire(events, 'wire_out', '5402', 'BAE80013');
}

function decodeWire(events, kind, g2Characteristic, r1Characteristic) {
  const assemblers = new Map();
  const decoded = [];
  for (const event of events) {
    if (event?.kind !== kind) continue;
    const peer = event.data?.peer;
    const characteristic = String(event.data?.characteristic ?? '').toUpperCase();
    const hex = event.data?.hex;
    if (typeof hex !== 'string') continue;
    const base = { seq: event.seq, peer, service: event.data?.service, characteristic, hex };
    try {
      const bytes = hexToBytes(hex);
      if (G2_PEERS.has(peer) && characteristic === g2Characteristic) {
        if (!assemblers.has(peer)) assemblers.set(peer, createG2Assembler());
        const message = assemblers.get(peer)(bytes);
        if (message === null) continue;
        decoded.push({
          ...base,
          kind: 'g2',
          serviceId: message.serviceId,
          commandId: g2CommandIdOrNull(message.payload),
          payload: message.payload,
        });
      } else if (peer === 'r1' && characteristic === r1Characteristic) {
        decoded.push({ ...decodeRingFrame(bytes), ...base });
      } else {
        decoded.push({ ...base, kind: 'raw' });
      }
    } catch (error) {
      decoded.push({ ...base, kind: 'undecoded', error: error instanceof Error ? error.message : String(error) });
    }
  }
  return decoded;
}

export function decodeEvidenceFrames(evidence) {
  const events = Array.isArray(evidence.events) ? evidence.events : [];
  const wireIn = events.filter((event) => event.kind === 'wire_in');
  const g2RightHex = wireIn
    .filter((event) => event.data?.peer === 'g2_r')
    .map((event) => event.data.hex)
    .filter((hex) => typeof hex === 'string');
  const r1Hex = wireIn
    .filter((event) => event.data?.peer === 'r1')
    .map((event) => event.data.hex)
    .filter((hex) => typeof hex === 'string');
  const g2Messages = reassembleG2Frames(g2RightHex).map((message) => {
    if (message.serviceId === 0x80) return decodeDevCfg(message.payload);
    if (message.serviceId === 0x09) return decodeG2Setting(message.payload);
    return { kind: 'g2-other', serviceId: message.serviceId };
  });
  const r1Frames = r1Hex.map((hex) => decodeRingFrame(hexToBytes(hex)));
  return {
    g2DevCfg: g2Messages.filter((message) => message.kind === 'g2-devcfg'),
    g2Settings: g2Messages.filter((message) => message.kind === 'g2-setting'),
    r1Frames,
    wireInCount: wireIn.length,
  };
}

function assert(condition, message, failures) {
  if (!condition) failures.push(message);
}

export function verifyEmulatorEvidence(evidence, expectations = {}) {
  const expectedBrightness = expectations.expectedBrightness ?? 80;
  const expectedSilentMode = expectations.expectedSilentMode ?? true;
  const expectedWearDetection = expectations.expectedWearDetection ?? false;
  const expectedUnixSec = typeof expectations.expectedUnixSec === 'number' ? expectations.expectedUnixSec : null;
  const failures = [];

  assert(evidence?.status?.backend === 'renode', `emulator status backend is ${evidence?.status?.backend}`, failures);
  assert(
    evidence?.status?.executes_firmware === true,
    `emulator status executes_firmware is ${evidence?.status?.executes_firmware}`,
    failures,
  );
  assert(evidence?.emulator?.backend === 'renode', `emulator metadata backend is ${evidence?.emulator?.backend}`, failures);
  assert(
    evidence?.emulator?.executesFirmware === true,
    `emulator metadata executesFirmware is ${evidence?.emulator?.executesFirmware}`,
    failures,
  );

  const frames = decodeEvidenceFrames(evidence);
  const authFrames = frames.g2DevCfg.filter((message) => message.commandId === 4);
  const pipeFrames = frames.g2DevCfg.filter((message) => message.commandId === 5);
  const timeFrames = frames.g2DevCfg.filter((message) => message.commandId === 128);
  const brightnessFrames = frames.g2Settings.filter(
    (message) => message.commandId === 1 && message.info?.brightnessLevel === BigInt(expectedBrightness),
  );
  const silentFrames = frames.g2Settings.filter(
    (message) => message.commandId === 1 && message.info?.silentMode === BigInt(expectedSilentMode ? 1 : 0),
  );
  const wearFrames = frames.g2Settings.filter(
    (message) => message.commandId === 1 && message.info?.wearDetection === BigInt(expectedWearDetection ? 1 : 0),
  );
  const pairFrames = frames.r1Frames.filter(
    (frame) => frame.module === 1 && frame.cmd === 0 && frame.sub === 8 && frame.payload.length >= 1 && frame.payload[0] === 1,
  );
  const r1TimeFrames = frames.r1Frames.filter(
    (frame) => frame.module === 1 && frame.cmd === 0 && frame.sub === 5 && frame.payload.length >= 6,
  );

  assert(authFrames.length >= 1, 'no raw G2 DevCfg AUTH write found', failures);
  const auth = authFrames[0];
  assert(auth?.authMgr?.secAuth === 1, 'G2 auth frame missing secAuth=true', failures);
  assert(auth?.authMgr?.phoneType === 4, 'G2 auth frame phoneType is not PHONE_ANDROID (4)', failures);
  assert(pipeFrames.some((frame) => frame.roleChange?.asCmdRole === 1), 'G2 PIPE_ROLE RIGHT write missing', failures);
  assert(timeFrames.length >= 1, 'G2 TIME_SYNC write missing', failures);
  assert(brightnessFrames.length >= 1, `G2 brightness ${expectedBrightness} write missing`, failures);
  assert(silentFrames.length >= 1, `G2 silent mode ${expectedSilentMode} write missing`, failures);
  assert(wearFrames.length >= 1, `G2 wear detection ${expectedWearDetection} write missing`, failures);
  assert(pairFrames.length >= 1, 'R1 pairAuth PHONE write missing', failures);
  assert(r1TimeFrames.length >= 1, 'R1 time sync write missing', failures);

  const lastG2Time = timeFrames[timeFrames.length - 1];
  if (lastG2Time !== undefined) {
    assert(
      lastG2Time.timeSync?.timestamp > 1_700_000_000,
      `G2 time sync timestamp is implausible: ${lastG2Time.timeSync?.timestamp}`,
      failures,
    );
  }
  const lastR1Time = r1TimeFrames[r1TimeFrames.length - 1];
  if (lastR1Time !== undefined) {
    const timezoneHours = (lastR1Time.payload[0] | (lastR1Time.payload[1] << 8)) << 16 >> 16;
    const unixSec = (
      lastR1Time.payload[2]
      | (lastR1Time.payload[3] << 8)
      | (lastR1Time.payload[4] << 16)
      | (lastR1Time.payload[5] << 24)
    ) >>> 0;
    lastR1Time.timezoneHours = timezoneHours;
    lastR1Time.unixSec = unixSec;
    assert(unixSec > 1_700_000_000, `R1 time sync unix is implausible: ${unixSec}`, failures);
    if (lastG2Time !== undefined) {
      assert(
        timezoneHours === Math.trunc((lastG2Time.timeSync?.timezone ?? 0) / 4),
        `R1 timezone ${timezoneHours}h does not match G2 quarter-hours ${lastG2Time.timeSync?.timezone}`,
        failures,
      );
    }
  }

  const nowSec = expectedUnixSec ?? Math.floor(Date.now() / 1000);
  if (lastG2Time !== undefined) {
    assert(
      Math.abs(nowSec - (lastG2Time.timeSync?.timestamp ?? 0)) < 600,
      'G2 time sync timestamp is not close to harness time',
      failures,
    );
  }

  const replies = decodeReplies(evidence.events ?? []);
  const authReplies = replies.devCfg.filter((message) => message.commandId === 4 && message.authMgr.secAuth === 1);
  const timeReplies = replies.devCfg.filter(
    (message) => message.commandId === 128 && message.magic === lastG2Time?.magic,
  );
  // The firmware acknowledges a setting write by echoing the applied field under the same magic.
  const settingReplies = [
    [brightnessFrames, 'brightnessLevel'],
    [silentFrames, 'silentMode'],
    [wearFrames, 'wearDetection'],
  ].map(([writes, key]) => writes.flatMap((write) => replies.settings.filter(
    (reply) => reply.commandId === 1 && reply.magic === write.magic && reply.info?.[key] === write.info[key],
  )));
  const r1Acks = [pairFrames, r1TimeFrames].map((writes) => writes.flatMap((write) =>
    replies.r1Frames.filter((reply) => reply.seq === write.seq && reply.status === R1_ACK_OK)));

  assert(evidence?.snapshot?.g2?.auth === true, 'emulator G2 auth not true', failures);
  assert(authReplies.length >= 1, 'the G2 firmware did not report secAuth', failures);
  assert(timeReplies.length >= 1, 'the G2 firmware did not reply to TIME_SYNC', failures);
  assert(settingReplies[0].length >= 1, `the G2 firmware did not apply brightness ${expectedBrightness}`, failures);
  assert(settingReplies[1].length >= 1, `the G2 firmware did not apply silent mode ${expectedSilentMode}`, failures);
  assert(settingReplies[2].length >= 1, `the G2 firmware did not apply wear detection ${expectedWearDetection}`, failures);
  assert(r1Acks[0].length >= 1, 'the R1 firmware did not acknowledge pairAuth', failures);
  assert(r1Acks[1].length >= 1, 'the R1 firmware did not acknowledge time sync', failures);
  assert(frames.wireInCount > 0, 'emulator evidence has no wire_in events', failures);

  if (failures.length > 0) {
    throw new Error(`emulator evidence verification failed: ${failures.join('; ')}`);
  }
  return {
    backend: 'renode',
    executesFirmware: true,
    wireInEvents: frames.wireInCount,
    g2AuthWrites: authFrames.length,
    g2PipeRoleWrites: pipeFrames.length,
    g2TimeSyncWrites: timeFrames.length,
    g2BrightnessWrites: brightnessFrames.length,
    g2SilentModeWrites: silentFrames.length,
    g2WearDetectionWrites: wearFrames.length,
    r1PairAuthWrites: pairFrames.length,
    r1TimeSyncWrites: r1TimeFrames.length,
    g2TimeSync: lastG2Time?.timeSync ?? null,
    r1TimeSync: lastR1Time === undefined
      ? null
      : { timezoneHours: lastR1Time.timezoneHours, unixSec: lastR1Time.unixSec },
    g2AuthReplies: authReplies.length,
    g2TimeSyncReplies: timeReplies.length,
    g2SettingReplies: settingReplies.flat().length,
    r1Replies: r1Acks.flat().length,
  };
}

export function verifyEmulatorEvidenceFile(path, expectations = {}) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  return verifyEmulatorEvidence(parsed, expectations);
}
