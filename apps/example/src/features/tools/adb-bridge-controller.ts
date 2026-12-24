import type {
  AdbBridgeState,
  AdbBridgeUnavailableReason,
  EvenAdbBridgeApi,
} from '../../../modules/even-adb-bridge/src/even-adb-bridge';
import { ACTIVE_ROLES, linkFor } from '@hyperlapse122/odd-realities-react-native/session';
import {
  BRIDGE_ROLES,
  BridgeError,
  handleBridgeLine,
  resolveBridgeRole,
  trafficEventLine,
  type BridgeHost,
  type BridgeRecord,
} from './adb-bridge';
import type { FeatureCore } from './core';
import { formatLogTime } from './presenter';

const UNAVAILABLE_TEXT: Readonly<Record<AdbBridgeUnavailableReason, string>> = {
  unsupported_platform: 'ADB BLE bridge needs Android; iOS has no adb',
  module_unavailable: 'ADB BLE bridge native module is not in this build',
  native_error: 'ADB BLE bridge native start failed',
};

/**
 * Owns the ADB BLE bridge: starts and stops the native localhost socket,
 * answers its request lines against the app session, and streams session
 * traffic to connected clients. The native side also starts and stops through
 * the adb broadcast receiver; its state events land here either way.
 */
export class AdbBridgeController {
  private readonly bridgeHost: BridgeHost;
  private readonly unsubscribeNative: () => void;
  private unsubscribeTraffic: (() => void) | null = null;

  constructor(private readonly core: FeatureCore) {
    this.bridgeHost = createSessionBridgeHost(core);
    const bridge = core.adbBridge;
    this.unsubscribeNative = bridge === null
      ? () => {}
      : bridge.subscribe({
        onRequest: (clientId, line) => {
          void this.answer(bridge, clientId, line);
        },
        onState: (state) => this.applyState(state),
      });
    core.registerHooks({
      cancelRole: () => {},
      cancelAll: () => {},
      onReset: () => {},
      onDispose: () => {
        this.unsubscribeNative();
        this.setTrafficStreaming(false);
        if (this.core.state.bleBridge.running) void bridge?.stop();
      },
    });
  }

  async start(): Promise<void> {
    if (this.core.state.bleBridge.running) return;
    const bridge = this.core.adbBridge;
    const result = bridge === null
      ? { supported: false as const, reason: 'module_unavailable' as const }
      : await bridge.start(this.core.state.bleBridge.port);
    if (!result.supported) {
      this.core.rejectLocal('tools', result.reason, UNAVAILABLE_TEXT[result.reason], 'BRIDGE_UNAVAILABLE');
      return;
    }
    this.applyState(result.state);
  }

  async stop(): Promise<void> {
    const current = this.core.state.bleBridge;
    const bridge = this.core.adbBridge;
    if (!current.running || bridge === null) return;
    await bridge.stop();
    this.applyState({ running: false, port: current.port, clients: 0, error: null });
  }

  private async answer(bridge: EvenAdbBridgeApi, clientId: number, line: string): Promise<void> {
    const reply = await handleBridgeLine(line, this.core.state.bleBridge, this.bridgeHost);
    bridge.send(clientId, reply);
  }

  /** Same transitions and log lines as the Kotlin controller's bridge listener. */
  private applyState(state: AdbBridgeState): void {
    const previous = this.core.state.bleBridge;
    this.core.update((current) => ({ ...current, bleBridge: state }));
    if (state.error !== null) {
      if (state.error !== previous.error) {
        this.core.logSys('BRIDGE', 'BRIDGE_ERROR', `ADB BLE bridge error: ${state.error}`);
        this.core.setFeedback('tools', false, `ADB BLE bridge error: ${state.error}`);
      }
    } else if (state.running && !previous.running) {
      this.core.logSys(
        'BRIDGE',
        'BRIDGE_STARTED',
        `ADB BLE bridge started (sharing app connection): 127.0.0.1:${state.port} · adb forward tcp:${state.port} tcp:${state.port}`,
      );
      this.core.setFeedback('tools', true, `ADB BLE bridge started on 127.0.0.1:${state.port}`);
    } else if (!state.running && previous.running) {
      this.core.logSys('BRIDGE', 'BRIDGE_STOPPED', 'ADB BLE bridge stopped');
      this.core.setFeedback('tools', true, 'ADB BLE bridge stopped');
    }
    this.setTrafficStreaming(state.running && state.clients > 0);
  }

  private setTrafficStreaming(on: boolean): void {
    if (!on) {
      this.unsubscribeTraffic?.();
      this.unsubscribeTraffic = null;
      return;
    }
    const bridge = this.core.adbBridge;
    const observe = this.core.sessionControl?.observeTraffic;
    if (this.unsubscribeTraffic !== null || bridge === null || observe === undefined) return;
    this.unsubscribeTraffic = observe((traffic) => {
      bridge.broadcast(trafficEventLine(traffic, this.core.nowMs()));
    });
  }
}

/** Shares the session's live links, logs and write path, like the Kotlin EvenBleController bridge hooks. */
function createSessionBridgeHost(core: FeatureCore): BridgeHost {
  const host = core.host;

  function connections(): BridgeRecord[] {
    const snapshot = host.getSnapshot();
    return ACTIVE_ROLES.flatMap((role) => {
      const link = host.activeLink(role);
      if (link === undefined) return [];
      const spec = BRIDGE_ROLES[role];
      const state = linkFor(snapshot, role);
      return [{
        role: spec.role,
        aliases: spec.aliases,
        label: spec.label,
        address: link.device.address,
        name: link.device.name,
        ready: state.ready,
        connected: link.connection.connected,
        stage: state.phase,
        mtu: link.connection.mtu,
        serviceUuid: spec.serviceUuid,
        writeUuid: spec.writeUuid,
        notifyUuid: spec.notifyUuid,
        rawNotifyUuid: spec.rawNotifyUuid,
      }];
    });
  }

  return {
    snapshot: () => {
      const snapshot = host.getSnapshot();
      const { right, left, auth } = snapshot.g2;
      const ring = snapshot.r1.link;
      return {
        // The session does not watch the OS adapter or permission state; null says unknown.
        adapterPresent: snapshot.capabilities !== null,
        adapterEnabled: null,
        permissionsGranted: null,
        scanning: snapshot.scan.status === 'scanning',
        g2: {
          address: right.device?.address ?? null,
          name: right.device?.name ?? null,
          stage: right.phase,
          ready: right.ready,
          authorized: auth.status === 'ok',
          leftAddress: left.device?.address ?? null,
          leftConnected: left.connected,
        },
        r1: {
          address: ring.device?.address ?? null,
          name: ring.device?.name ?? null,
          stage: ring.phase,
          ready: ring.ready,
          linkedToGlasses: core.state.ownership.linkedToGlasses,
        },
        connections: connections(),
      };
    },
    connections,
    logs: (limit) =>
      host.getSnapshot().logs.slice(0, limit).map((entry) => ({
        id: entry.id,
        time: formatLogTime(entry.timeMs),
        dir: entry.dir,
        tag: entry.tag,
        summary: entry.summary,
        hex: entry.hex,
      })),
    sendRaw: async (roleName, data) => {
      const role = resolveBridgeRole(roleName);
      if (role === null) throw new BridgeError('unknown_role', `Unknown role: ${roleName} (use: g2, g2_left, r1)`);
      const spec = BRIDGE_ROLES[role];
      const link = host.activeLink(role);
      if (link === undefined) {
        throw new BridgeError('not_connected', `No ${spec.role} connection. Connect first from the app Devices tab`);
      }
      if (!link.connection.connected) throw new BridgeError('not_ready', `${spec.role} connection is not ready yet`);
      let result = new BridgeError('write_failed', `${spec.role} write was not admitted`) as BridgeRecord | BridgeError;
      // The role queue serializes this write with the app's own protocol operations.
      await host.enqueueRole(role, async () => {
        if (host.activeLink(role) !== link) {
          result = new BridgeError('not_connected', `${spec.role} connection is disconnected`);
          return;
        }
        if (!link.connection.connected) {
          result = new BridgeError('not_ready', `${spec.role} connection is disconnected`);
          return;
        }
        core.logTxRaw('BRIDGE', 'BRIDGE_RAW_TX', `${spec.role} raw write ${data.length}B`, data);
        const outcome = await link.connection.write(spec.writeUuid, data, false);
        if (!outcome.ok) {
          core.logSys('BRIDGE', 'BRIDGE_RAW_TX_FAILED', `${spec.role} raw write failed`);
          result = new BridgeError('write_failed', `${spec.role} BLE write failed`);
          return;
        }
        result = {
          ok: true,
          role: spec.role,
          address: link.device.address,
          service: spec.serviceUuid,
          characteristic: spec.writeUuid,
          written: data.length,
        };
      }, { bypassLimit: true });
      if (result instanceof BridgeError) throw result;
      return result;
    },
  };
}
