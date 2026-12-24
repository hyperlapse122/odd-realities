import { requireOptionalNativeModule } from 'expo-modules-core';

import { createEvenDiscovery, type EvenDiscoveryApi, type EvenDiscoveryNativeModule } from './even-discovery.js';

export * from './even-discovery.js';

const nativeModule = requireOptionalNativeModule<EvenDiscoveryNativeModule>('EvenDiscovery');

export const evenDiscovery: EvenDiscoveryApi = createEvenDiscovery(nativeModule);
