import type { ClientCommand, EmulatorMetadata, PeerId } from '@hyperlapse122/odd-realities-protocol/transport';
import { Emulator, nativeEmulatorOf, openEmulator } from './emulator.ts';
import { NativeGattBridge, type NativeGattBridgeInstance } from './native.ts';
import type { DeviceEvent, EmulatorOptions, EmulatorSnapshot, EmulatorStatus } from './types.ts';

/** `bridge` advances the emulator every pump tick; `host` leaves time to the caller, who calls `service()`. */
export type GattBridgeClock = 'bridge' | 'host';

export interface GattBridgeOptions {
  readonly emulator?: Emulator;
  readonly emulatorOptions?: EmulatorOptions;
  /** 0 (the default) picks a free port. */
  readonly port?: number;
  readonly token?: string;
  /** Listen on every interface and advertise `_even-emu._tcp` instead of loopback only. */
  readonly lan?: boolean;
  readonly clock?: GattBridgeClock;
  readonly pumpIntervalMs?: number;
  readonly pumpStepMs?: number;
  readonly maxWriteQueue?: number;
  readonly eventPageSize?: number;
  readonly strictNotificationMtu?: boolean;
}

interface GattBridgeStartupBase {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly pairingCode: string;
  readonly emulator: EmulatorMetadata;
}

export type GattBridgeStartup =
  | (GattBridgeStartupBase & { readonly bind: 'loopback' })
  | (GattBridgeStartupBase & {
      readonly bind: 'lan';
      /** `ws://<address>:<port>/` for each IPv4 LAN address of this host. */
      readonly lanUrls: readonly string[];
      /** `instance` is null when the DNS-SD advertisement failed to start. */
      readonly mdns: { readonly type: string; readonly instance: string | null };
    });

/**
 * One client command the bridge received, other than `write` (each write is already a `wire_in`
 * emulator event) and `wait_clock` (it says nothing about the devices), recorded before it is handled, so a rejected command is still listed. `index`
 * counts every recorded command from 0; `eventSeq` is the emulator event sequence when the command
 * arrived, so a harness can order commands against raw wire events.
 */
export interface BridgeCommandRecord {
  readonly index: number;
  readonly eventSeq: number;
  readonly type: Exclude<ClientCommand['type'], 'write' | 'wait_clock'>;
  readonly peer: PeerId | null;
  readonly characteristic: string | null;
  /** For `subscribe`: whether it turned notifications on or off. */
  readonly enable: boolean | null;
}

export interface GattBridgeEvidence {
  readonly url: string;
  readonly port: number;
  readonly emulator: EmulatorMetadata;
  readonly status: EmulatorStatus;
  readonly snapshot: EmulatorSnapshot;
  readonly lastEventSeq: number;
  readonly events: readonly DeviceEvent[];
  readonly commands: readonly BridgeCommandRecord[];
}

/** The Rust raw-GATT bridge (`even-emulator-bridge`) serving this process's emulator. */
export class GattBridgeServer {
  readonly emulator: Emulator;
  private readonly native: NativeGattBridgeInstance;
  private readonly info: GattBridgeStartup;
  private closePromise: Promise<void> | null = null;

  private constructor(emulator: Emulator, native: NativeGattBridgeInstance) {
    this.emulator = emulator;
    this.native = native;
    this.info = native.startup() as GattBridgeStartup;
  }

  static start(options: GattBridgeOptions): GattBridgeServer {
    if (options.emulator !== undefined && options.emulatorOptions !== undefined) {
      throw new Error('provide either emulator or emulatorOptions, not both');
    }
    const emulator = options.emulator
      ?? (options.emulatorOptions !== undefined ? openEmulator(options.emulatorOptions) : null);
    if (emulator === null) throw new Error('startGattBridge requires emulator or emulatorOptions');
    const capabilities = emulator.capabilities();
    try {
      const native = NativeGattBridge.start(nativeEmulatorOf(emulator), {
        port: options.port ?? 0,
        token: options.token,
        lan: options.lan,
        clock: options.clock,
        pumpIntervalMs: options.pumpIntervalMs,
        pumpStepMs: options.pumpStepMs,
        maxWriteQueue: options.maxWriteQueue,
        eventPageSize: options.eventPageSize,
        strictNotificationMtu: options.strictNotificationMtu,
        serviceSupport: { g2Ota: capabilities.ota === true, r1Dfu: capabilities.dfu === true },
      });
      return new GattBridgeServer(emulator, native);
    } catch (error) {
      emulator.close();
      throw error;
    }
  }

  get port(): number {
    return this.info.port;
  }

  get token(): string {
    return this.info.token;
  }

  startup(): GattBridgeStartup {
    return this.info;
  }

  /** With `clock: 'host'`: deliver pending notifications and run queued writes now. */
  service(): void {
    this.native.service();
  }

  /**
   * Lets a harness drive device time, so neither its own speed nor the clients' changes what they
   * see: the devices stop at `untilMs` and wherever a client that follows the clock with
   * `wait_clock` has not caught up. `null` lets them run freely again. Returns the device time the
   * clients have been told.
   */
  driveClock(untilMs: number | null): number {
    return this.native.driveClock(untilMs) ?? 0;
  }

  /** The newest received non-write client commands, oldest first (at most 5,000). */
  commands(): readonly BridgeCommandRecord[] {
    return this.native.commands() as BridgeCommandRecord[];
  }

  /**
   * Read-only emulator evidence for harness assertions. It never mutates device
   * state and never exposes the per-run authentication token.
   */
  evidence(maxEvents = 5_000): GattBridgeEvidence {
    const requested = Number.isSafeInteger(maxEvents) ? maxEvents : 5_000;
    const limit = Math.min(20_000, Math.max(1, requested));
    return {
      url: this.info.url,
      port: this.info.port,
      emulator: this.info.emulator,
      status: this.emulator.status(),
      snapshot: this.emulator.snapshot(),
      lastEventSeq: this.emulator.lastEventSeq(),
      events: this.emulator.events(0, undefined, limit),
      commands: this.commands(),
    };
  }

  /** Disconnects every client with `bridge_closed`, stops serving, then closes the emulator. */
  close(): Promise<void> {
    this.closePromise ??= this.native.close().finally(() => {
      this.emulator.close();
    });
    return this.closePromise;
  }
}

export async function startGattBridge(options: GattBridgeOptions): Promise<GattBridgeServer> {
  return GattBridgeServer.start(options);
}
