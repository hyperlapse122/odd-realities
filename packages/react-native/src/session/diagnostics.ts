import type { DiscoveredGattService, TransportBackend } from '../transport.js';
import type { ActiveRole, BluetoothAccess, CompanionSnapshot, LinkPhase, LinkSnapshot, OperationStatus } from './types.js';

/** A report of already observed state. Creating a report does not contact a device. */
export interface LinkDiagnostics {
  readonly role: ActiveRole;
  readonly phase: LinkPhase;
  readonly connected: boolean;
  readonly ready: boolean;
  readonly generation: number | null;
  readonly mtu: number | null;
  readonly ignoredNotifications: number;
  readonly discoveredGatt: readonly DiscoveredGattService[] | null;
}

export interface SessionDiagnostics {
  readonly backend: TransportBackend | null;
  readonly executesFirmware: boolean | null;
  readonly bluetooth: BluetoothAccess['status'];
  readonly disposed: boolean;
  readonly links: readonly LinkDiagnostics[];
  readonly g2Firmware: { readonly left: string | null; readonly right: string | null };
  readonly operations: {
    readonly g2Auth: OperationStatus;
    readonly g2PipeRole: OperationStatus;
    readonly g2TimeSync: OperationStatus;
    readonly r1Pair: OperationStatus;
    readonly r1TimeSync: OperationStatus;
  };
}

function linkReport(link: LinkSnapshot): LinkDiagnostics {
  const uuid = /^(?:[0-9a-f]{4}|[0-9a-f]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  return {
    role: link.role,
    phase: link.phase,
    connected: link.connected,
    ready: link.ready,
    generation: link.generation,
    mtu: link.mtu,
    ignoredNotifications: link.ignoredNotifications,
    discoveredGatt: link.discoveredGatt?.filter((service) => uuid.test(service.uuid)).map((service) => ({
      uuid: service.uuid,
      characteristics: service.characteristics.filter((characteristic) => uuid.test(characteristic)),
    })) ?? null,
  };
}

function version(value: string | null): string | null {
  return value !== null && /^v?\d+(?:\.\d+){1,3}$/.test(value) ? value : null;
}

/** Excludes device identifiers, logs, errors, packets and health values. */
export function sessionDiagnostics(snapshot: CompanionSnapshot): SessionDiagnostics {
  return {
    backend: snapshot.backend,
    executesFirmware: snapshot.executesFirmware,
    bluetooth: snapshot.bluetooth.status,
    disposed: snapshot.disposed,
    links: [linkReport(snapshot.g2.right), linkReport(snapshot.g2.left), linkReport(snapshot.r1.link)],
    g2Firmware: {
      left: version(snapshot.g2.settings.firmwareLeft),
      right: version(snapshot.g2.settings.firmwareRight),
    },
    operations: {
      g2Auth: snapshot.g2.auth.status,
      g2PipeRole: snapshot.g2.pipeRole.status,
      g2TimeSync: snapshot.g2.timeSync.status,
      r1Pair: snapshot.r1.pair.status,
      r1TimeSync: snapshot.r1.timeSync.status,
    },
  };
}
