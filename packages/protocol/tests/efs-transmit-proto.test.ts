import { describe, expect, it } from 'vitest';
import { encodeUtf8, decodeUtf8 } from '../src/byte/utf8.js';
import { isBlank } from '../src/g2/codec-helpers.js';
import { EfsTransmitProto } from '../src/g2/efs-transmit-proto.js';
import { NotificationFileJson } from '../src/g2/notification-file-json.js';
import { encodeHex } from '../src/hex.js';
import { requireValue } from './helpers.js';

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

const SPECIAL_NOTIFICATION = {
  msgId: 9876543210123n,
  appIdentifier: 'com.example.chat',
  title: 'Quote " and \\ slash',
  subtitle: 'Line\tTab',
  message: 'First\nSecond\rThird • café',
  timeSec: 1765000123n,
  dateText: NotificationFileJson.dateText(1765000123000n, true),
  displayName: 'Chat App',
  action: 3,
};

describe('EfsTransmitProtoTest', () => {
  it('startMetadataMatchesCaptureLayout', () => {
    const data = encodeUtf8('{"app":{}}');
    const start = EfsTransmitProto.buildStartPayload(
      EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
      data,
    );
    expect(start.length).toBe(93);
    expect(readU32(EfsTransmitProto.buildStartPayload(EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION, data), 1)).toBe(1);
    expect(start[0]).toBe(0);
    expect(readU32(start, 5)).toBe(data.length);
    expect(readU32(start, 9)).toBe(EfsTransmitProto.crc(data));
    expect(decodeUtf8(start.slice(13, 13 + 'user/notify_whitelist.json'.length))).toBe(
      'user/notify_whitelist.json',
    );
    expect(start[77]).toBe(0);
    expect(encodeHex(EfsTransmitProto.buildSendDataHeader()).toLowerCase()).toBe('01');
    expect(encodeHex(EfsTransmitProto.buildResultCheck()).toLowerCase()).toBe('02');
  });

  it('chunksAndResponses', () => {
    const chunks = EfsTransmitProto.chunks(new Uint8Array(9000));
    expect(chunks.map((chunk) => chunk.length)).toEqual([4096, 4096, 808]);
    const response = EfsTransmitProto.parseSendResponse(Uint8Array.of(0, 7));
    expect(response).not.toBeNull();
    const parsed = requireValue(response, 'send response');
    expect(parsed.ok).toBe(false);
    expect(parsed.rsp).toBe(EfsTransmitProto.Rsp.FAIL);
    const exported = EfsTransmitProto.parseExportResponse(
      Uint8Array.of(1, 0, 0xaa, 0xbb),
    );
    expect(exported).not.toBeNull();
    const parsedExport = requireValue(exported, 'export response');
    expect(parsedExport.ok).toBe(true);
    expect(parsedExport.cid).toBe(1);
    expect(parsedExport.extra.length).toBe(2);
    expect(EfsTransmitProto.parseSendResponse(Uint8Array.of(0))).toBeNull();
  });

  it('notificationAndWhitelistJsonShapes', () => {
    const whitelist = NotificationFileJson.whitelistJson({
      apps: [{ id: 'com.a', name: 'A "App"' }],
    });
    expect(whitelist).toContain('"calendar_enable":true');
    expect(whitelist).toContain(
      '"app":{"enable":true,"list":[{"id":"com.a","name":"A \\"App\\""}]',
    );
    expect(EfsTransmitProto.crc(encodeUtf8(whitelist))).not.toBe(0);
    const notification = {
      msgId: 123n,
      appIdentifier: 'com.a',
      title: 'Title',
      subtitle: '',
      message: 'Line1|Line2',
      timeSec: 1765000000n,
      dateText: NotificationFileJson.dateText(1765000000000n, true),
      displayName: 'A App',
    };
    const json = NotificationFileJson.notificationJson(notification);
    expect(json.startsWith('{"android_notification":{"msg_id":123,"action":0,"app_identifier":"com.a"')).toBe(
      true,
    );
    expect(json).toContain('"message":"Line1|Line2"');
    expect(NotificationFileJson.dateText(1765000000000n, true)).toBe('20251206T054640');
    expect(NotificationFileJson.notificationJson(notification).endsWith('}}')).toBe(true);
  });
});

describe('EfsTransmitProtoPortableCoverage', () => {
  it('keepsExact93ByteContainerAndTruncatesPaths', () => {
    const longPath = `${'a'.repeat(70)}/file.json`;
    const start = EfsTransmitProto.buildStartPayload(0, new Uint8Array(0), longPath);
    expect(start).toHaveLength(93);
    expect(start[0]).toBe(EfsTransmitProto.SendCid.SEND_START);
    for (let index = 1; index <= 4; index += 1) expect(start[index]).toBe(0);
    expect(readU32(start, 5)).toBe(0);
    expect(readU32(start, 9)).toBe(0x00000000);
    expect(start.slice(13, 13 + 63)).toEqual(encodeUtf8('a'.repeat(63)));
    expect(start[76]).toBe(0);
    for (let index = 77; index < 93; index += 1) expect(start[index]).toBe(0);
    expect(EfsTransmitProto.pathFor(0)).toBe('user/notify_whitelist.json');
    expect(EfsTransmitProto.pathFor(3, 'custom/file')).toBe('custom/file');
    expect(EfsTransmitProto.pathFor(3, '   ')).toBe('user/notify_whitelist.json');
  });

  it('computesCrcChunksAndResponses', () => {
    expect(EfsTransmitProto.crc(encodeUtf8('123456789'))).toBe(0xc052a8c8);
    expect(EfsTransmitProto.chunks(new Uint8Array(0))).toEqual([]);
    expect(EfsTransmitProto.chunks(Uint8Array.of(1, 2, 3), 2).map((chunk) => [...chunk])).toEqual([
      [1, 2],
      [3],
    ]);
    expect(() => EfsTransmitProto.chunks(Uint8Array.of(1), 0)).toThrow(
      'chunkSize must be > 0',
    );
    const exportStart = EfsTransmitProto.buildExportStartPayload(
      EfsTransmitProto.ExportCid.EXPORT_DATA,
      Uint8Array.of(0xaa, 0xbb),
    );
    expect([...exportStart]).toEqual([1, 0xaa, 0xbb]);
    const sendExtra = requireValue(
      EfsTransmitProto.parseSendResponse(Uint8Array.of(2, 0, 0xaa)),
      'send response',
    );
    expect(sendExtra.extra).toEqual(new Uint8Array(0));
    const exportTwo = requireValue(
      EfsTransmitProto.parseExportResponse(Uint8Array.of(2, 8)),
      'export two bytes',
    );
    expect(exportTwo.extra).toEqual(new Uint8Array(0));
    expect(exportTwo.ok).toBe(false);
    expect(EfsTransmitProto.Rsp.label(0)).toBe('SUCCESS');
    expect(EfsTransmitProto.Rsp.label(8)).toBe('CANCEL');
    expect(EfsTransmitProto.Rsp.label(99)).toBe('UNKNOWN(99)');
  });

  it('serializesNotificationDefaultsEscapesAndAppListStorage', () => {
    const defaults = NotificationFileJson.whitelistJson({});
    expect(defaults).toContain('"calendar_enable":true');
    expect(defaults).toContain('"call_enable":true');
    expect(defaults).toContain('"msg_enable":true');
    expect(defaults).toContain('"ios_mail_enable":true');
    expect(defaults).toContain('"name":"Odd Realities"');
    expect(NotificationFileJson.defaultApps()).toHaveLength(6);
    expect(NotificationFileJson.defaultApps()).not.toBe(NotificationFileJson.defaultApps());

    const json = NotificationFileJson.notificationJson({
      msgId: 7n,
      appIdentifier: 'com.a',
      title: 'T',
      subtitle: 'S',
      message: 'M',
      timeSec: 1n,
      dateText: '19700101T000001',
      displayName: 'D',
      action: 3,
    });
    expect(json).toContain('"action":3,"app_identifier":"com.a"');
    expect(NotificationFileJson.dateText(0n, true)).toBe('19700101T000000');
    expect(NotificationFileJson.quote('a"b\\c\nd\re\tf\bg\u000cf\u0001')).toBe(
      '"a\\"b\\\\c\\nd\\re\\tf\\bg\\ff\\u0001"',
    );

    expect(NotificationFileJson.parseWhitelistApps(null)).toBeNull();
    expect(NotificationFileJson.parseWhitelistApps('   \n\t')).toBeNull();
    const parsed = NotificationFileJson.parseWhitelistApps(
      'com.a\tA\n\nbadline\n \tBlank\ncom.b\t',
    );
    expect(parsed).toEqual([
      { id: 'com.a', name: 'A' },
      { id: 'com.b', name: '' },
    ]);
    const many = Array.from({ length: 65 }, (_, index) => ({
      id: `id${index}`,
      name: `Name ${index}`,
    }));
    const encoded = NotificationFileJson.encodeWhitelistApps(many);
    expect(encoded.split('\n')).toHaveLength(60);
    expect(NotificationFileJson.encodeWhitelistApps([])).toBe('');
  });

  it('treats exactly the listed Unicode whitespace as blank', () => {
    const whitespace = [
      ...Array.from({ length: 5 }, (_, index) => 0x0009 + index),
      ...Array.from({ length: 5 }, (_, index) => 0x001c + index),
      0x1680,
      ...Array.from({ length: 7 }, (_, index) => 0x2000 + index),
      ...Array.from({ length: 3 }, (_, index) => 0x2008 + index),
      0x2028,
      0x2029,
      0x205f,
      0x3000,
    ];
    for (const codePoint of whitespace) {
      const text = String.fromCharCode(codePoint);
      expect(isBlank(text), `U+${codePoint.toString(16)}`).toBe(true);
      expect(EfsTransmitProto.pathFor(3, text)).toBe(
        EfsTransmitProto.NOTIFICATION_FILE_PATH,
      );
      expect(NotificationFileJson.parseWhitelistApps(text)).toBeNull();
    }
    for (const codePoint of [0x00a0, 0x180e, 0x2007, 0x202f, 0xfeff]) {
      const text = String.fromCharCode(codePoint);
      expect(isBlank(text), `U+${codePoint.toString(16)}`).toBe(false);
      expect(EfsTransmitProto.pathFor(3, text)).toBe(text);
      expect(NotificationFileJson.parseWhitelistApps(text)).toEqual([]);
    }
    expect(isBlank('')).toBe(true);
    expect(isBlank(' x ')).toBe(false);
  });

  it('replaces non-ASCII path characters and does not treat a BOM as blank', () => {
    const path = 'a😀b';
    const payload = EfsTransmitProto.buildStartPayload(0, new Uint8Array(0), path);
    expect(Array.from(payload.subarray(13, 16))).toEqual([97, 63, 98]);
    expect(EfsTransmitProto.pathFor(3, '\uFEFF')).toBe('\uFEFF');
    expect(EfsTransmitProto.pathFor(3, '\t')).toBe(EfsTransmitProto.NOTIFICATION_FILE_PATH);
    expect(NotificationFileJson.parseWhitelistApps('\uFEFF')).toEqual([]);
    expect(NotificationFileJson.parseWhitelistApps('\uFEFF\tname')).toEqual([
      { id: '\uFEFF', name: 'name' },
    ]);
  });

  it('escapes quotes, control characters and Unicode in a notification file', () => {
    expect(NotificationFileJson.notificationJson(SPECIAL_NOTIFICATION)).toBe(
      '{"android_notification":{"msg_id":9876543210123,"action":3,"app_identifier":"com.example.chat",' +
        '"title":"Quote \\" and \\\\ slash","subtitle":"Line\\tTab",' +
        '"message":"First\\nSecond\\rThird • café","time_s":1765000123,"date":"20251206T054843",' +
        '"display_name":"Chat App"}}',
    );
  });

  it('starts a notification upload with a path cut to its 63-byte slot', () => {
    const json = encodeUtf8(NotificationFileJson.notificationJson(SPECIAL_NOTIFICATION));
    const path = 'user/notifications/0123456789abcdef0123456789abcdef0123456789abcdef.json';
    const start = EfsTransmitProto.buildStartPayload(
      EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION,
      json,
      path,
    );
    expect(encodeHex(start).toLowerCase()).toBe(
      '000100000009010000d8967fa8757365722f6e6f74696669636174696f6e732f303132333435363738396162' +
        '6364656630313233343536373839616263646566303132333435363738396162000000000000000000000000' +
        '0000000000',
    );
    expect(decodeUtf8(start.subarray(13, 76))).toBe(path.slice(0, 63));
    expect(Array.from(start.subarray(76))).toEqual(new Array(17).fill(0));
  });
});
