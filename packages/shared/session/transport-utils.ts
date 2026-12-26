import {
  type EnsureBondResult,
  type GattTransport,
  type Outcome,
  type ScannedDevice,
} from '../transport.js';

const MAC_ADDRESS = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

export function isMacAddress(value: string): boolean {
  return MAC_ADDRESS.test(value);
}

export interface BondCapableTransport extends GattTransport {
  ensureBond(device: ScannedDevice, timeoutMs?: number): Promise<Outcome<EnsureBondResult>>;
}

export function isBondCapableTransport(
  transport: GattTransport | null,
): transport is BondCapableTransport {
  if (transport === null) return false;
  if (!('ensureBond' in transport)) return false;
  return typeof transport.ensureBond === 'function';
}

export async function disposeTransport(transport: GattTransport | null): Promise<void> {
  if (transport === null) return;
  if ('dispose' in transport && typeof transport.dispose === 'function') {
    await transport.dispose();
    return;
  }
  if ('close' in transport && typeof transport.close === 'function') {
    await transport.close();
  }
}
