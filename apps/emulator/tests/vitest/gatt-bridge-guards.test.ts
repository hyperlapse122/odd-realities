import { describe, expect, it } from 'vitest';
import {
  GATT_DEFAULT_MTU,
  GATT_ERROR_CODES,
  GATT_MAX_MTU,
  GATT_MAX_WRITE_BYTES,
  GATT_UUIDS,
  decodeBase64,
  describeGattServices,
  encodeBase64,
  isBase64,
  isConnectionId,
  isGattErrorCode,
  isPeerId,
  isRequestId,
  makeConnectionId,
  parseClientMessage,
  parseConnectionId,
  parseServerMessage,
  resolveNotificationCharacteristic,
  resolvePeerCharacteristic,
} from '@hyperlapse122/odd-realities-protocol/transport';

const CONNECTION_ID = makeConnectionId('g2_r', 1);
if (CONNECTION_ID === null) throw new Error('could not build connection id');

describe('raw GATT transport contract guards', () => {
  it('encodes and decodes canonical base64 and rejects malformed inputs', () => {
    expect(encodeBase64(new Uint8Array())).toBe('');
    expect(Array.from(decodeBase64('') ?? [])).toEqual([]);
    expect(encodeBase64(Uint8Array.of(0))).toBe('AA==');
    expect(encodeBase64(Uint8Array.of(1, 2))).toBe('AQI=');
    expect(encodeBase64(new TextEncoder().encode('123456789'))).toBe('MTIzNDU2Nzg5');
    for (let length = 0; length <= 64; length += 1) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + length) & 0xff);
      const encoded = encodeBase64(bytes);
      expect(isBase64(encoded)).toBe(true);
      const decoded = decodeBase64(encoded);
      expect(decoded).not.toBeNull();
      expect(Array.from(decoded ?? [])).toEqual(Array.from(bytes));
    }
    for (const invalid of ['A', 'AA', 'AAA', '!!!!', 'QQ=A', 'AAAA===', 'AB==', 'AQ=', 'éééé', 'A===', '====']) {
      expect(decodeBase64(invalid)).toBeNull();
      expect(isBase64(invalid)).toBe(false);
    }
    expect(isBase64(42)).toBe(false);
  });

  it('maps every G2, render and R1/DFU characteristic to full UUIDs and wire routes', () => {
    expect(resolveNotificationCharacteristic('g2_r', '5450', '5402')).toEqual({
      service: GATT_UUIDS.G2_CONTROL_SERVICE,
      characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY,
    });
    expect(resolveNotificationCharacteristic('g2_l', '5450', '5402')).toEqual({
      service: GATT_UUIDS.G2_CONTROL_SERVICE,
      characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY,
    });
    expect(resolveNotificationCharacteristic('g2_l', '6450', '6402')).toEqual({
      service: GATT_UUIDS.G2_RENDER_SERVICE,
      characteristic: GATT_UUIDS.G2_RENDER_NOTIFY,
    });
    expect(resolveNotificationCharacteristic('r1', 'BAE80001', 'BAE80013')).toEqual({
      service: GATT_UUIDS.R1_MAIN_SERVICE,
      characteristic: GATT_UUIDS.R1_MAIN_NOTIFY,
    });
    expect(resolveNotificationCharacteristic('r1', 'FE59', '8EC90001')?.characteristic).toBe(GATT_UUIDS.R1_DFU_CONTROL);
    expect(resolveNotificationCharacteristic('r1', 'FE59', '8EC90002')?.characteristic).toBe(GATT_UUIDS.R1_DFU_PACKET);
    expect(resolveNotificationCharacteristic('r1', 'FE59', '8EC90003')?.characteristic).toBe(GATT_UUIDS.R1_DFU_BUTTONLESS);
    expect(resolveNotificationCharacteristic('r1', GATT_UUIDS.R1_MAIN_SERVICE, GATT_UUIDS.R1_MAIN_NOTIFY))
      .toEqual({ service: GATT_UUIDS.R1_MAIN_SERVICE, characteristic: GATT_UUIDS.R1_MAIN_NOTIFY });
    expect(resolveNotificationCharacteristic('g2_r', '6450', '6402')).toBeNull();
    expect(resolveNotificationCharacteristic('r1', '5450', '5402')).toBeNull();

    const g2Write = resolvePeerCharacteristic('g2_r', GATT_UUIDS.G2_CONTROL_WRITE);
    expect(g2Write?.characteristic.writeRoute).toEqual({ device: 'g2', channel: 'g2_r' });
    expect(g2Write?.characteristic.properties).toEqual(['writeWithoutResponse']);
    const g2LeftWrite = resolvePeerCharacteristic('g2_l', GATT_UUIDS.G2_CONTROL_WRITE);
    expect(g2LeftWrite?.characteristic.writeRoute).toEqual({ device: 'g2', channel: 'g2_l' });
    expect(resolvePeerCharacteristic('g2_r', GATT_UUIDS.G2_RENDER_NOTIFY)).toBeNull();
    expect(resolvePeerCharacteristic('g2_l', GATT_UUIDS.G2_RENDER_NOTIFY)?.characteristic.properties).toEqual(['notify']);
    expect(resolvePeerCharacteristic('g2_r', GATT_UUIDS.R1_MAIN_WRITE)).toBeNull();
    expect(resolvePeerCharacteristic('r1', GATT_UUIDS.R1_MAIN_WRITE)?.characteristic.writeRoute)
      .toEqual({ device: 'r1', channel: 'r1' });
    expect(resolvePeerCharacteristic('r1', GATT_UUIDS.R1_DFU_CONTROL)?.characteristic.writeRoute)
      .toEqual({ device: 'r1', channel: GATT_UUIDS.R1_DFU_CONTROL });
    expect(resolvePeerCharacteristic('r1', GATT_UUIDS.R1_DFU_PACKET)?.characteristic.properties)
      .toEqual(['writeWithoutResponse']);
    expect(resolvePeerCharacteristic('r1', GATT_UUIDS.R1_DFU_BUTTONLESS)?.characteristic.properties)
      .toEqual(['write', 'notify']);
    const characteristicUuids = (mode: 'application' | 'bootloader'): string[] =>
      describeGattServices('r1', mode).flatMap((service) => service.characteristics.map((characteristic) => characteristic.uuid));
    expect(characteristicUuids('application'))
      .toEqual([GATT_UUIDS.DEVICE_NAME, GATT_UUIDS.R1_MAIN_WRITE, GATT_UUIDS.R1_MAIN_NOTIFY, GATT_UUIDS.R1_DFU_BUTTONLESS]);
    expect(characteristicUuids('bootloader')).toEqual([GATT_UUIDS.R1_DFU_CONTROL, GATT_UUIDS.R1_DFU_PACKET]);

    expect(resolvePeerCharacteristic('g2_r', GATT_UUIDS.G2_OTA_WRITE)?.characteristic.writeRoute)
      .toEqual({ device: 'g2', channel: 'g2_r_ota' });
    expect(resolvePeerCharacteristic('g2_l', GATT_UUIDS.G2_OTA_WRITE)?.characteristic.writeRoute)
      .toEqual({ device: 'g2', channel: 'g2_l_ota' });
    expect(resolveNotificationCharacteristic('g2_l', '1001', '0002')).toEqual({
      service: GATT_UUIDS.G2_OTA_SERVICE,
      characteristic: GATT_UUIDS.G2_OTA_NOTIFY,
    });
    expect(resolvePeerCharacteristic('r1', GATT_UUIDS.G2_OTA_WRITE)).toBeNull();
  });

  it('validates client commands, ids, base64, write modes and MTU limits', () => {
    expect(parseClientMessage({ type: 'scan_start', requestId: 'scan-1' }).ok).toBe(true);
    expect(parseClientMessage({ type: 'scan_start', id: 7 }).ok).toBe(true);
    expect(parseClientMessage({ type: 'connect', requestId: 'c', peer: 'r1' }).ok).toBe(true);
    expect(parseClientMessage({ type: 'disconnect', requestId: 'd', connectionId: CONNECTION_ID }).ok).toBe(true);
    expect(parseClientMessage({ type: 'subscribe', requestId: 's', connectionId: CONNECTION_ID, characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY.toUpperCase(), enable: true }).ok).toBe(true);

    for (const invalidId of [null, '', ' has space', 'x'.repeat(129), -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = parseClientMessage({ type: 'scan_start', requestId: invalidId });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe(GATT_ERROR_CODES.INVALID_REQUEST_ID);
    }
    const missingId = parseClientMessage({ type: 'scan_start' });
    expect(missingId.ok).toBe(false);
    if (!missingId.ok) expect(missingId.code).toBe(GATT_ERROR_CODES.INVALID_REQUEST_ID);
    const notObject = parseClientMessage([]);
    expect(notObject.ok).toBe(false);
    if (!notObject.ok) expect(notObject.code).toBe(GATT_ERROR_CODES.INVALID_MESSAGE);
    const unknown = parseClientMessage({ type: 'bogus', requestId: 'u-1' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.code).toBe(GATT_ERROR_CODES.UNKNOWN_COMMAND);
      expect(unknown.requestId).toBe('u-1');
    }
    const unknownPeer = parseClientMessage({ type: 'connect', requestId: 'c', peer: 'g2' });
    expect(unknownPeer.ok).toBe(false);
    if (!unknownPeer.ok) expect(unknownPeer.code).toBe(GATT_ERROR_CODES.UNKNOWN_PEER);

    const badConnection = parseClientMessage({ type: 'disconnect', requestId: 'd', connectionId: 'conn-g2_r-0' });
    expect(badConnection.ok).toBe(false);
    if (!badConnection.ok) expect(badConnection.code).toBe(GATT_ERROR_CODES.INVALID_CONNECTION_ID);
    for (const invalidConnectionId of ['conn-g2_r-0', 'conn-g2_r-01', 'conn-g2-r-1', 'conn-r1-1/../x', 'conn-unknown-1']) {
      expect(isConnectionId(invalidConnectionId)).toBe(false);
    }
    expect(isConnectionId(CONNECTION_ID)).toBe(true);
    expect(parseConnectionId(CONNECTION_ID)).toEqual({ peer: 'g2_r', generation: 1 });
    expect(makeConnectionId('r1', 0)).toBeNull();
    expect(makeConnectionId('r1', 1.5)).toBeNull();

    const unknownCharacteristic = parseClientMessage({ type: 'subscribe', requestId: 's', connectionId: CONNECTION_ID, characteristic: 'bad', enable: true });
    expect(unknownCharacteristic.ok).toBe(false);
    if (!unknownCharacteristic.ok) expect(unknownCharacteristic.code).toBe(GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC);
    const notNotifiable = parseClientMessage({ type: 'subscribe', requestId: 's', connectionId: CONNECTION_ID, characteristic: GATT_UUIDS.G2_CONTROL_WRITE, enable: true });
    expect(notNotifiable.ok).toBe(false);
    if (!notNotifiable.ok) expect(notNotifiable.code).toBe(GATT_ERROR_CODES.CHARACTERISTIC_NOT_NOTIFIABLE);
    const badEnable = parseClientMessage({ type: 'subscribe', requestId: 's', connectionId: CONNECTION_ID, characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, enable: 'yes' });
    expect(badEnable.ok).toBe(false);
    if (!badEnable.ok) expect(badEnable.code).toBe(GATT_ERROR_CODES.INVALID_MESSAGE);

    const g2WithResponse = parseClientMessage({
      type: 'write',
      requestId: 'w',
      connectionId: CONNECTION_ID,
      characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
      data: 'AQ==',
      withResponse: true,
    });
    expect(g2WithResponse.ok).toBe(false);
    if (!g2WithResponse.ok) expect(g2WithResponse.code).toBe(GATT_ERROR_CODES.WRITE_TYPE_NOT_SUPPORTED);
    const dfuNoResponse = parseClientMessage({
      type: 'write',
      requestId: 'w',
      connectionId: CONNECTION_ID,
      characteristic: GATT_UUIDS.R1_DFU_CONTROL,
      data: 'AQ==',
      withResponse: false,
    });
    expect(dfuNoResponse.ok).toBe(false);
    if (!dfuNoResponse.ok) expect(dfuNoResponse.code).toBe(GATT_ERROR_CODES.WRITE_TYPE_NOT_SUPPORTED);
    const notWritable = parseClientMessage({
      type: 'write',
      requestId: 'w',
      connectionId: CONNECTION_ID,
      characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY,
      data: 'AQ==',
      withResponse: false,
    });
    expect(notWritable.ok).toBe(false);
    if (!notWritable.ok) expect(notWritable.code).toBe(GATT_ERROR_CODES.CHARACTERISTIC_NOT_WRITABLE);
    const badBase64 = parseClientMessage({
      type: 'write',
      requestId: 'w',
      connectionId: CONNECTION_ID,
      characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
      data: '***',
      withResponse: false,
    });
    expect(badBase64.ok).toBe(false);
    if (!badBase64.ok) expect(badBase64.code).toBe(GATT_ERROR_CODES.INVALID_BASE64);
    const tooLarge = parseClientMessage({
      type: 'write',
      requestId: 'w',
      connectionId: CONNECTION_ID,
      characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
      data: encodeBase64(new Uint8Array(GATT_MAX_WRITE_BYTES + 1)),
      withResponse: false,
    });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.code).toBe(GATT_ERROR_CODES.PAYLOAD_TOO_LARGE);
    const acceptedWrite = parseClientMessage({
      type: 'write',
      requestId: 'w',
      connectionId: CONNECTION_ID,
      characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
      data: 'AQID',
      withResponse: false,
    });
    expect(acceptedWrite.ok).toBe(true);
    if (acceptedWrite.ok) {
      expect(acceptedWrite.value.type).toBe('write');
      if (acceptedWrite.value.type === 'write') expect(acceptedWrite.value.data).toBe('AQID');
    }

    for (const validMtu of [GATT_DEFAULT_MTU, 247, GATT_MAX_MTU]) {
      expect(parseClientMessage({ type: 'request_mtu', requestId: 'm', connectionId: CONNECTION_ID, mtu: validMtu }).ok).toBe(true);
    }
    for (const invalidMtu of [22, 518, 23.5, Number.NaN, Number.POSITIVE_INFINITY, '247']) {
      const result = parseClientMessage({ type: 'request_mtu', requestId: 'm', connectionId: CONNECTION_ID, mtu: invalidMtu });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe(GATT_ERROR_CODES.INVALID_MTU);
    }
    expect(isPeerId('g2_r')).toBe(true);
    expect(isPeerId('g2')).toBe(false);
    expect(isRequestId('req-1')).toBe(true);
    expect(isRequestId(0)).toBe(true);
    expect(isRequestId(-1)).toBe(false);
    expect(isGattErrorCode(GATT_ERROR_CODES.QUEUE_OVERFLOW)).toBe(true);
    expect(isGattErrorCode('NOT_A_CODE')).toBe(false);
  });

  it('validates every shape of incoming server messages', () => {
    const advertisement = {
      peer: 'g2_r',
      name: 'Even G2_S21_R_0201',
      address: '02:45:76:00:02:01',
      connectable: true,
      serviceUuids: [GATT_UUIDS.G2_CONTROL_SERVICE],
      emulator: { backend: 'renode', executesFirmware: true },
    };
    const connection = {
      connectionId: CONNECTION_ID,
      peer: 'g2_r',
      generation: 1,
      mtu: 23,
      name: 'Even G2_S21_R_0201',
      address: '02:45:76:00:02:01',
      services: describeGattServices('g2_r'),
      emulator: { backend: 'renode', executesFirmware: true },
    };
    const validMessages = [
      { type: 'response', command: 'scan_start', requestId: 'r1', result: { scanning: true, advertisements: [advertisement] } },
      { type: 'response', command: 'scan_stop', requestId: 'r2', result: { scanning: false } },
      { type: 'response', command: 'connect', requestId: 'r3', result: connection },
      { type: 'response', command: 'disconnect', requestId: 'r4', result: { connectionId: CONNECTION_ID, disconnected: true } },
      { type: 'response', command: 'subscribe', requestId: 'r5', result: { connectionId: CONNECTION_ID, characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, subscribed: true } },
      { type: 'response', command: 'write', requestId: 'r6', result: { connectionId: CONNECTION_ID, characteristic: GATT_UUIDS.G2_CONTROL_WRITE, written: 2, withResponse: false } },
      { type: 'response', command: 'request_mtu', requestId: 'r7', result: { connectionId: CONNECTION_ID, mtu: 247, previousMtu: 23 } },
      {
        type: 'notification',
        connectionId: CONNECTION_ID,
        peer: 'g2_r',
        generation: 1,
        service: GATT_UUIDS.G2_CONTROL_SERVICE,
        characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY,
        data: 'AQID',
        length: 3,
        seq: 4,
        timeMs: 10,
      },
      { type: 'advertisement', advertisement },
      { type: 'disconnected', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, reason: 'requested' },
      { type: 'error', requestId: 'e1', code: GATT_ERROR_CODES.UNKNOWN_COMMAND, message: 'unknown command x' },
      { type: 'error', requestId: null, code: GATT_ERROR_CODES.INVALID_JSON, message: 'bad json' },
    ];
    for (const message of validMessages) {
      const parsed = parseServerMessage(message);
      expect(parsed.ok).toBe(true);
    }

    const invalidMessages: unknown[] = [
      null,
      { type: 'unknown' },
      { type: 'response', command: 'connect', requestId: '', result: connection },
      { type: 'response', command: 'connect', requestId: 'x', result: { ...connection, generation: 2 } },
      { type: 'response', command: 'connect', requestId: 'x', result: { ...connection, mtu: 22 } },
      { type: 'response', command: 'write', requestId: 'x', result: { connectionId: CONNECTION_ID, characteristic: GATT_UUIDS.G2_CONTROL_WRITE, written: GATT_MAX_WRITE_BYTES + 1, withResponse: false } },
      { type: 'response', command: 'request_mtu', requestId: 'x', result: { connectionId: CONNECTION_ID, mtu: 247, previousMtu: 22 } },
      { type: 'response', command: 'scan_start', requestId: 'x', result: { scanning: true, advertisements: [{ ...advertisement, address: 'not-a-mac' }] } },
      { type: 'response', command: 'scan_start', requestId: 'x', result: { scanning: true, advertisements: [{ ...advertisement, serviceUuids: ['unknown'] }] } },
      { type: 'notification', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, service: GATT_UUIDS.G2_CONTROL_SERVICE, characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, data: 'AQID', length: 2, seq: 1, timeMs: 0 },
      { type: 'notification', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, service: GATT_UUIDS.G2_CONTROL_SERVICE, characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, data: '***', length: 3, seq: 1, timeMs: 0 },
      { type: 'notification', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, service: GATT_UUIDS.G2_CONTROL_SERVICE, characteristic: GATT_UUIDS.R1_MAIN_NOTIFY, data: 'AQID', length: 3, seq: 1, timeMs: 0 },
      { type: 'notification', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, service: GATT_UUIDS.G2_CONTROL_SERVICE, characteristic: GATT_UUIDS.G2_CONTROL_WRITE, data: 'AQID', length: 3, seq: 1, timeMs: 0 },
      { type: 'notification', connectionId: CONNECTION_ID, peer: 'g2_l', generation: 1, service: GATT_UUIDS.G2_RENDER_SERVICE, characteristic: GATT_UUIDS.G2_RENDER_NOTIFY, data: 'AQID', length: 3, seq: 1, timeMs: 0 },
      { type: 'notification', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, service: GATT_UUIDS.G2_CONTROL_SERVICE, characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, data: 'AQID', length: 3, seq: -1, timeMs: 0 },
      { type: 'advertisement', advertisement: { ...advertisement, emulator: { backend: 'renode', executesFirmware: 'no' } } },
      { type: 'disconnected', connectionId: CONNECTION_ID, peer: 'g2_r', generation: 1, reason: 'vanished' },
      { type: 'error', requestId: 'e', code: 'NOT_A_CODE', message: 'x' },
      { type: 'error', requestId: 'e', code: GATT_ERROR_CODES.INTERNAL_ERROR, message: '' },
    ];
    for (const message of invalidMessages) {
      expect(parseServerMessage(message).ok).toBe(false);
    }
  });
});
