import {
  AudioReportProto,
  DashboardExtLayout,
  EvenHubCmd,
  EvenHubProto,
  G2Package,
  NoteProto,
  ProtoWriter,
  SyncInfoProto,
  encodeUtf8,
} from '@hyperlapse122/odd-realities-protocol';

/**
 * Inbound raw payloads that stand in for the glasses in unit tests. They prove how the feature handles a
 * reply, never that firmware sends it.
 */
function ackBody(field: number, code: number): Uint8Array {
  const writer = new ProtoWriter();
  if (field === 6) {
    writer.intAlways(8, code);
  } else if (field === 15) {
    writer.intAlways(2, code);
  } else if (field === 21) {
    writer.intAlways(1, code);
    if (code !== 0) writer.stringAlways(2, `error ${code}`);
  } else {
    writer.intAlways(1, code);
  }
  return writer.toByteArray();
}

export function emulatorEvenHubAck(
  cmd: number,
  magic: number,
  field: number,
  code = EvenHubProto.successCodeForField(field),
): Uint8Array {
  return EvenHubProto.wrapperRaw(cmd, magic, field, ackBody(field, code));
}

export function emulatorEvenHubImageCreateAck(magic: number, code = 0): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.CREATE_PAGE_ACK, magic, 4, code);
}

export function emulatorEvenHubImageFragmentAck(magic: number, code = 4): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.IMAGE_RAW_DATA_ACK, magic, 6, code);
}

export function emulatorEvenHubRebuildAck(magic: number, code = 6): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.REBUILD_PAGE_ACK, magic, 8, code);
}

export function emulatorEvenHubTextAck(magic: number, code = 8): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.TEXT_UPDATE_ACK, magic, 10, code);
}

export function emulatorEvenHubShutdownAck(magic: number, code = 10): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.SHUTDOWN_ACK, magic, 12, code);
}

export function emulatorEvenHubHeartbeatAck(magic: number, code = 12): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.HEARTBEAT_ACK, magic, 15, code);
}

export function emulatorEvenHubImuAck(magic: number, enabled = true): Uint8Array {
  return emulatorEvenHubAck(EvenHubCmd.IMU_ACK, magic, 23, enabled ? 1 : 0);
}

export function emulatorEvenHubMenuStartupNotify(magic: number, widgetId = 10000): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, widgetId);
  return EvenHubProto.wrapperRaw(EvenHubCmd.MENU_STARTUP_NOTIFY, magic, 20, body.toByteArray());
}

export function emulatorEvenHubSystemEvent(options: {
  readonly cmd?: number;
  readonly magic?: number;
  readonly eventType: number;
  readonly eventSource?: number;
  readonly exitReason?: number;
  readonly widgetId?: number;
  readonly sessionId?: number;
  readonly imu?: readonly [number, number, number];
}): Uint8Array {
  const sys = new ProtoWriter();
  sys.intAlways(1, options.eventType);
  if (options.eventSource !== undefined) sys.intAlways(2, options.eventSource);
  if (options.exitReason !== undefined) sys.intAlways(4, options.exitReason);
  if (options.widgetId !== undefined) sys.intAlways(5, options.widgetId);
  if (options.sessionId !== undefined) sys.intAlways(6, options.sessionId);
  if (options.imu !== undefined) {
    const imu = new ProtoWriter();
    imu.floatAlways(1, options.imu[0]);
    imu.floatAlways(2, options.imu[1]);
    imu.floatAlways(3, options.imu[2]);
    sys.message(3, imu.toByteArray());
  }
  const dev = new ProtoWriter();
  dev.message(3, sys.toByteArray());
  const writer = new ProtoWriter();
  writer.intAlways(1, options.cmd ?? EvenHubCmd.DEVICE_EVENT);
  writer.intAlways(2, options.magic ?? 0);
  writer.message(13, dev.toByteArray());
  return writer.toByteArray();
}

export function emulatorDashboardExtInfoResponse(
  magic: number,
  exists: boolean,
  version: string,
  hash: string,
): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, exists ? 1 : 0);
  body.bytesAlways(2, encodeUtf8(version));
  body.bytesAlways(3, encodeUtf8(hash));
  return G2Package.build(DashboardExtLayout.CMD_RESPONSE_INFO, magic, 4, body.toByteArray());
}

export function emulatorDashboardExtUpgradeResponse(magic: number, status = 0): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, status);
  return G2Package.build(DashboardExtLayout.CMD_RESPONSE_UPGRADE, magic, 6, body.toByteArray());
}

export function emulatorDashboardExtTransmitStart(magic: number, cmd = 0): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, cmd);
  return G2Package.build(DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START, magic, 7, body.toByteArray());
}

export function emulatorDashboardExtFragmentResponse(options: {
  readonly magic: number;
  readonly sessionId: number;
  readonly totalSize: number;
  readonly fragmentIndex: number;
  readonly fragmentPacketSize?: number;
  readonly osStatus?: number;
  readonly compressMode?: number;
}): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, options.sessionId);
  body.intAlways(2, options.totalSize);
  body.intAlways(3, options.compressMode ?? 0);
  body.intAlways(4, options.fragmentIndex);
  body.intAlways(5, options.fragmentPacketSize ?? 0);
  body.intAlways(6, options.osStatus ?? 0);
  return G2Package.build(
    DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA,
    options.magic,
    9,
    body.toByteArray(),
  );
}

export function emulatorDashboardExtUpdateSuccess(magic: number, code = 0): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, code);
  return G2Package.build(DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS, magic, 10, body.toByteArray());
}

/** Firmware 2.5.0.14 answers a control with COMM_RESP and leaves out a zero error code. */
export function emulatorAudioResponse(magic: number, errorCode = 0): Uint8Array {
  const resp = new ProtoWriter().int(1, errorCode);
  return G2Package.build(AudioReportProto.Cmd.COMM_RESP, magic, 5, resp.toByteArray());
}

export function emulatorAudioEndNotify(magic: number, result: number): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, result);
  return G2Package.build(AudioReportProto.Cmd.STATUS_NOTIFY, magic, 4, body.toByteArray());
}

export function emulatorNoteListRequest(magic: number, dir: number, requestId = 0): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, dir);
  if (requestId !== 0) body.intAlways(3, requestId);
  return G2Package.build(162, magic, 7, body.toByteArray());
}

export function emulatorNoteCommResponse(magic: number, ackedCommand: number, errorCode = 0): Uint8Array {
  return NoteProto.commResp(magic, ackedCommand, errorCode);
}

export function emulatorSyncInfoNotify(magic: number, backgroundAppId: number, foregroundAppId: number): Uint8Array {
  return SyncInfoProto.notify(magic, backgroundAppId, foregroundAppId);
}

export function emulatorGlassesCase(options: {
  readonly soc?: number;
  readonly chargeStatus?: number;
  readonly lidStatus?: number;
  readonly inCase?: number;
  readonly errorCode?: number;
}): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, options.soc ?? 80);
  body.intAlways(2, options.chargeStatus ?? 1);
  body.intAlways(3, options.lidStatus ?? 1);
  body.intAlways(4, options.inCase ?? 1);
  if (options.errorCode !== undefined) body.intAlways(5, options.errorCode);
  return G2Package.build(0, 0, 3, body.toByteArray());
}

export function emulatorRingRelayEvent(options: {
  readonly magic: number;
  readonly mac: string;
  readonly eventId: number;
  readonly eventParam: number;
  readonly errorCode?: number;
}): Uint8Array {
  const body = new ProtoWriter();
  body.bytesAlways(1, encodeUtf8(options.mac));
  body.intAlways(2, options.eventId);
  body.intAlways(3, options.eventParam);
  if (options.errorCode !== undefined) body.intAlways(4, options.errorCode);
  return G2Package.build(1, options.magic, 3, body.toByteArray());
}
