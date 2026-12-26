import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import { createEvenAudio, type EvenAudioApi, type EvenAudioNativeModule, type EvenAudioOs } from './src/even-audio';

export {
  PHONE_MIC_CHANNELS,
  PHONE_MIC_SAMPLE_RATE,
  createEvenAudio,
  type EvenAudioApi,
  type EvenAudioNativeModule,
  type EvenAudioOs,
  type PhoneMicErrorCode,
  type PhoneMicEvent,
  type PhoneMicFailure,
  type PhoneMicPermission,
  type PhoneMicPermissionResult,
  type PhoneMicStartResult,
  type PhoneMicStopResult,
} from './src/even-audio';

const nativeModule = requireOptionalNativeModule<EvenAudioNativeModule>('EvenAudio');
const os: EvenAudioOs = Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'other';

export const evenAudio: EvenAudioApi = createEvenAudio(nativeModule, os);
