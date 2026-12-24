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
} from './src/even-lc3';

export {
  LC3_CHANNELS,
  LC3_CONFIG,
  LC3_DT_US,
  LC3_FRAME_BYTES,
  LC3_FRAMES_PER_PACKET,
  LC3_MAX_HANDLES,
  LC3_MAX_PACKET_BYTES,
  LC3_PCM_BYTES_PER_FRAME,
  LC3_PCM_BYTES_PER_PACKET,
  LC3_SR_HZ,
  LC3_STREAM_BYTES,
  createEvenLc3,
  decodeBase64Strict,
  encodeBase64,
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
} from './src/even-lc3';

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
