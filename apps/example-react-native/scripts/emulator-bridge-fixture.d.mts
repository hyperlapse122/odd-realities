export interface EmulatorBridgeFixtureOptions {
  readonly evidenceFile?: string;
  readonly adbReverseSerial?: string | null;
  readonly adbReverse?: boolean;
  readonly adbPath?: string;
  readonly firmwareDir?: string;
  readonly seed?: number;
  readonly evidenceEndpointsOnly?: boolean;
  readonly startupTimeoutMs?: number;
  readonly env?: Readonly<Record<string, string>>;
}

export interface EmulatorBridgeFixture {
  readonly url: string;
  readonly token: string;
  readonly port: number;
  readonly backend: string;
  readonly executesFirmware: boolean;
  readonly evidenceFile: string;
  readonly bridgeScript: string;
  readonly stopped: boolean;
  readEvidence(): Record<string, unknown>;
  stop(): Promise<void>;
}

export function startEmulatorBridgeFixture(
  options?: EmulatorBridgeFixtureOptions,
): Promise<EmulatorBridgeFixture>;
