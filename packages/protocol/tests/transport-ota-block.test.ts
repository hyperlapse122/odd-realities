import { expect, it } from 'vitest';
import { G2OtaProto } from '../src/g2/g2-ota-proto.js';
import { encodeBase64, GATT_UUIDS, parseClientMessage } from '../src/transport/index.js';

it('accepts only canonical complete G2 OTA blocks when explicitly requested', () => {
  const data = Uint8Array.from(G2OtaProto.block(new Uint8Array(4096).fill(42), 9).flatMap(frame => Array.from(frame)));
  const command = { type: 'write', requestId: 1, connectionId: 'conn-g2_r-1',
    characteristic: GATT_UUIDS.G2_OTA_WRITE, data: encodeBase64(data), withResponse: false };
  expect(parseClientMessage({ ...command, otaBlock: true }).ok).toBe(true);
  expect(parseClientMessage(command).ok).toBe(false);
  const corrupt = data.slice();
  corrupt[corrupt.length - 1] = corrupt[corrupt.length - 1]! ^ 1;
  expect(parseClientMessage({ ...command, data: encodeBase64(corrupt), otaBlock: true }).ok).toBe(false);
  expect(parseClientMessage({ ...command, withResponse: true, otaBlock: true }).ok).toBe(false);
  expect(parseClientMessage({ ...command, characteristic: GATT_UUIDS.G2_CONTROL_WRITE, otaBlock: true }).ok).toBe(false);
});
