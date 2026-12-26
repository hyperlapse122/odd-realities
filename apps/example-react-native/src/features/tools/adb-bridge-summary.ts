import { G2FrameCodec, RingProtocol, type RingPacket } from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import type { GattTraffic } from '@hyperlapse122/odd-realities-react-native/session';

const hex = (value: number): string => `0x${value.toString(16)}`;
const hex2 = (value: number): string => `0x${value.toString(16).padStart(2, '0')}`;

/** Kotlin EvenBleController.g2Listener.onGattNotification (rx) and sendG2 (tx). */
function g2Summary(traffic: GattTraffic): string {
  const { data } = traffic;
  const packet = G2FrameCodec.decode(data);
  if (traffic.direction === 'tx') {
    if (packet === null) return `raw ${data.length}B`;
    return (
      `svc=${hex2(packet.serviceId)} sync=${packet.syncId} ` +
      `pkt=${packet.packetSerialNum}/${packet.packetTotalNum} len=${packet.payload.length} ` +
      `syncBoth=${packet.syncBoth}`
    );
  }
  if (packet === null) return `Frame parse failed (${data.length}B)`;
  return (
    `svc=${hex2(packet.serviceId)} sync=${packet.syncId} ` +
    `pkt=${packet.packetSerialNum}/${packet.packetTotalNum} ` +
    `flags=${hex(packet.notify ? 1 : 0)} len=${packet.payload.length}` +
    (packet.crc === null ? '' : ` crc=${hex(packet.crc)}`)
  );
}

/** Kotlin EvenBleController.g2LeftListener.onGattRawNotification. */
function micSummary(data: Uint8Array): string {
  const marker = data[0];
  if (data.length >= 2 && (marker === 0xcc || marker === 0xcd)) {
    return `mic marker=${hex(marker)} seq=${data[1]} len=${data.length}`;
  }
  return `raw mic ${data.length}B`;
}

function ringV2Summary(packet: RingPacket, direction: 'tx' | 'rx'): string {
  const sub = `${packet.sub}${direction === 'tx' ? ' ' : ''}(${hex2(packet.sub)})`;
  const head = `ring v2 serial=${packet.seq} module=${packet.module} cmd=${packet.cmd} sub=${sub} status=${hex(packet.status)}`;
  if (direction === 'tx') return `${head} payload=${packet.payload.length}B`;
  return `${head} crc32=${packet.crc32Ok ? 'ok' : 'BAD'} crc16=${packet.crc16Ok ? 'ok' : 'BAD'} payload=${packet.payload.length}B`;
}

/** Kotlin EvenBleController.ringSend (tx) and handleRingNotification (rx). */
function ringSummary(traffic: GattTraffic): string {
  const { data, direction } = traffic;
  const packet = RingProtocol.decode(data);
  if (packet === null) return direction === 'tx' ? `ring ${data.length}B` : `Unknown ring packet ${data.length}B`;
  if (packet.v2) return ringV2Summary(packet, direction);
  return (
    `ring seq=${packet.seq} ` +
    (direction === 'tx'
      ? `cmd=${hex2(packet.cmd)} sub=${hex2(packet.sub)} flags=${hex(packet.flags)}`
      : `flags=${hex(packet.flags)} cmd=${hex2(packet.cmd)} sub=${hex2(packet.sub)}`) +
    ` payload=${packet.payload.length}B`
  );
}

/**
 * Protocol summary for the bridge `traffic` event, from the frame alone.
 *
 * Gaps against Kotlin, which knows the call site: a G2 or left-lens write that
 * the app sent through the bridge `send` command is "bridge raw NB" there; an
 * undecodable G2 write is always "raw NB" here.
 */
export function trafficSummary(traffic: GattTraffic): string {
  const characteristic = traffic.characteristic.toLowerCase();
  switch (traffic.role) {
    case 'g2_r':
      return g2Summary(traffic);
    case 'g2_l':
      if (characteristic === GATT_UUIDS.G2_RENDER_NOTIFY.toLowerCase()) return micSummary(traffic.data);
      return traffic.direction === 'rx'
        ? `L lens notification ${traffic.data.length}B`
        : `bridge raw ${traffic.data.length}B`;
    case 'r1':
      return ringSummary(traffic);
  }
}
