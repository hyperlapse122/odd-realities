import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import {
  createEvenBond,
  DEFAULT_BOND_TIMEOUT_MS,
  type BondReason,
  type BondState,
  type BondStatus,
  type EnsureBondResult,
  type EvenBondApi,
  type EvenBondNativeModule,
  type UnbondResult,
} from './even-bond.js';

export {
  DEFAULT_BOND_TIMEOUT_MS,
  type BondReason,
  type BondState,
  type BondStatus,
  type EnsureBondResult,
  type EvenBondApi,
  type EvenBondNativeModule,
  type UnbondResult,
};

const nativeModule = requireOptionalNativeModule<EvenBondNativeModule>('EvenBond');
const os = Platform.OS === 'android' ? 'android' : 'ios';

export const evenBond: EvenBondApi = createEvenBond(nativeModule, os);

export function bondState(address: string): Promise<BondStatus> {
  return evenBond.bondState(address);
}

export function ensureBond(address: string, timeoutMs: number = DEFAULT_BOND_TIMEOUT_MS): Promise<EnsureBondResult> {
  return evenBond.ensureBond(address, timeoutMs);
}

export function unbond(address: string): Promise<UnbondResult> {
  return evenBond.unbond(address);
}
