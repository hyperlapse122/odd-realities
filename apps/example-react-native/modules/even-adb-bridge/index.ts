import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import {
  createEvenAdbBridge,
  type AdbBridgeOs,
  type EvenAdbBridgeApi,
  type EvenAdbBridgeNativeModule,
} from './src/even-adb-bridge';

export * from './src/even-adb-bridge';

const nativeModule = requireOptionalNativeModule<EvenAdbBridgeNativeModule>('EvenAdbBridge');
const os: AdbBridgeOs = Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'other';

export const evenAdbBridge: EvenAdbBridgeApi = createEvenAdbBridge(nativeModule, os);
