import { G2OtaProto } from '@hyperlapse122/odd-realities-protocol';

/** Full GATT service and characteristic UUIDs matching the ported protocol. */
export const BLE_PLX_UUIDS = Object.freeze({
  g2Service: G2OtaProto.CTRL_SERVICE,
  g2Write: G2OtaProto.CTRL_WRITE,
  g2Notify: G2OtaProto.CTRL_NOTIFY,
  g2RawService: '00002760-08c2-11e1-9073-0e8ac72e6450',
  g2RawNotify: '00002760-08c2-11e1-9073-0e8ac72e6402',
  ringService: 'bae80001-4f05-4503-8e65-3af1f7329d1f',
  ringWrite: 'bae80012-4f05-4503-8e65-3af1f7329d1f',
  ringNotify: 'bae80013-4f05-4503-8e65-3af1f7329d1f',
} satisfies Record<string, string>);

export function normalizeUuid(value: string): string {
  return value.trim().toLowerCase();
}
