import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import {
  createEvenLc3,
  type EvenLc3Api,
  type EvenLc3NativeModule,
  type Lc3CloseResult,
  type Lc3Config,
  type Lc3DecodeResult,
  type Lc3ErrorCode,
  type Lc3Failure,
  type Lc3FrameStatus,
  type Lc3OpenOptions,
  type Lc3OpenResult,
  type Lc3Os,
  type Lc3ResetResult,
} from './pure.js';

export * from './pure.js';

const nativeModule = requireOptionalNativeModule<EvenLc3NativeModule>('EvenLc3');
const os: Lc3Os = Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'other';

export const evenLc3: EvenLc3Api = createEvenLc3(nativeModule, os);

export function open(options?: Lc3OpenOptions): Promise<Lc3OpenResult> {
  return evenLc3.open(options);
}

export function reset(handle: number): Promise<Lc3ResetResult> {
  return evenLc3.reset(handle);
}

export function decodePacket(handle: number, packet: Uint8Array): Promise<Lc3DecodeResult> {
  return evenLc3.decodePacket(handle, packet);
}

export function close(handle: number): Promise<Lc3CloseResult> {
  return evenLc3.close(handle);
}
