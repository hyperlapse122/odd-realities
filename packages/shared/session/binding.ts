import type { CompanionSnapshot } from './types.js';
import { isMacAddress } from './transport-utils.js';

export interface G2BindingEvaluation {
  readonly available: boolean;
  readonly detail: string;
}

export function evaluateG2Binding(snapshot: CompanionSnapshot): G2BindingEvaluation {
  const capabilities = snapshot.capabilities;
  if (capabilities === null) {
    return { available: false, detail: 'no transport capabilities' };
  }
  if (capabilities.modeledRingBinding) {
    if (!snapshot.r1.link.connected || !snapshot.r1.link.ready || snapshot.r1.pair.status !== 'ok') {
      return { available: false, detail: 'R1 modeled pairing is required' };
    }
    const right = snapshot.g2.right.device?.address;
    const left = snapshot.g2.left.device?.address;
    if (!right || !left || !isMacAddress(right) || !isMacAddress(left)) {
      return { available: false, detail: 'Both synthetic G2 lens addresses are required' };
    }
    return { available: true, detail: 'Modeled ring binding ready' };
  }
  if (capabilities.backend !== 'hardware') {
    return {
      available: false,
      detail: `${capabilities.backend} backend has no real hardware MAC/bond binding`,
    };
  }
  if (!capabilities.macAddress) {
    return { available: false, detail: 'iOS exposes CoreBluetooth UUIDs, not MAC addresses' };
  }
  if (!capabilities.bondControl) {
    return { available: false, detail: 'OS bonding control is unavailable on this device' };
  }
  if (snapshot.r1.osBond.status !== 'bonded') {
    return {
      available: false,
      detail: `R1 OS bond is not confirmed (${snapshot.r1.osBond.status})`,
    };
  }
  const right = snapshot.g2.right.device?.address ?? null;
  const left = snapshot.g2.left.device?.address ?? null;
  if (right === null || left === null || !isMacAddress(right) || !isMacAddress(left)) {
    return { available: false, detail: 'Both real G2 right and left MAC addresses are required' };
  }
  return { available: true, detail: 'Hardware MAC addresses and OS bond confirmed' };
}
