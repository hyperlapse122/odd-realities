export const LC3_DT_US = 10000;
export const LC3_SR_HZ = 16000;
export const LC3_CHANNELS = 1;
export const LC3_FRAME_BYTES = 40;
export const LC3_STREAM_BYTES = 200;
export const LC3_FRAMES_PER_PACKET = 5;
export const LC3_PCM_BYTES_PER_FRAME = 320;
export const LC3_PCM_BYTES_PER_PACKET = 1600;
export const LC3_MAX_PACKET_BYTES = 205;
export const LC3_MAX_HANDLES = 16;

const ACCEPTED_PACKET_LENGTHS = new Set([200, 204, 205]);
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function isLc3PacketLength(length: number): boolean {
  return ACCEPTED_PACKET_LENGTHS.has(length);
}

export interface Lc3Config {
  readonly dtUs: 10000;
  readonly srHz: 16000;
  readonly channels: 1;
  readonly frameBytes: 40;
}

export type Lc3Os = 'android' | 'ios' | 'other';

export type Lc3ErrorCode =
  | 'module_unavailable'
  | 'invalid_handle'
  | 'closed_handle'
  | 'invalid_config'
  | 'invalid_length'
  | 'invalid_argument'
  | 'invalid_base64'
  | 'decode_failed'
  | 'handle_limit'
  | 'out_of_memory'
  | 'native_error'
  | 'invalid_native_result';

export type Lc3FrameStatus = 'ok' | 'plc';

export interface Lc3Failure {
  readonly ok: false;
  readonly code: Lc3ErrorCode;
  readonly message: string;
}

export interface Lc3OpenSuccess {
  readonly ok: true;
  readonly handle: number;
  readonly config: Lc3Config;
}

export interface Lc3ResetSuccess {
  readonly ok: true;
  readonly handle: number;
}

export interface Lc3CloseSuccess {
  readonly ok: true;
}

export interface Lc3DecodedPacket {
  readonly ok: true;
  readonly handle: number;
  readonly config: Lc3Config;
  readonly pcm: Uint8Array;
  readonly pcmBase64: string;
  readonly pcmBytes: number;
  readonly frames: number;
  readonly okFrames: number;
  readonly plcFrames: number;
  readonly frameStatus: readonly Lc3FrameStatus[];
  readonly raw: Uint8Array;
  readonly rawBase64: string;
  readonly rawBytes: number;
  readonly stream: Uint8Array;
  readonly streamBase64: string;
  readonly streamBytes: number;
  readonly metadata: Uint8Array;
  readonly metadataBase64: string;
  readonly metadataBytes: number;
}

export type Lc3OpenResult = Lc3OpenSuccess | Lc3Failure;
export type Lc3ResetResult = Lc3ResetSuccess | Lc3Failure;
export type Lc3CloseResult = Lc3CloseSuccess | Lc3Failure;
export type Lc3DecodeResult = Lc3DecodedPacket | Lc3Failure;

export type Lc3OpenOptions = Partial<Lc3Config>;

export interface EvenLc3NativeModule {
  open(dtUs: number, srHz: number, channels: number, frameBytes: number): Promise<unknown>;
  reset(handle: number): Promise<unknown>;
  decodePacket(handle: number, packetBase64: string): Promise<unknown>;
  close(handle: number): Promise<unknown>;
}

export interface EvenLc3Api {
  isSupported(): boolean;
  open(options?: Lc3OpenOptions): Promise<Lc3OpenResult>;
  reset(handle: number): Promise<Lc3ResetResult>;
  decodePacket(handle: number, packet: Uint8Array): Promise<Lc3DecodeResult>;
  close(handle: number): Promise<Lc3CloseResult>;
}

export const LC3_CONFIG: Lc3Config = {
  dtUs: LC3_DT_US,
  srHz: LC3_SR_HZ,
  channels: LC3_CHANNELS,
  frameBytes: LC3_FRAME_BYTES,
};

export function encodeBase64(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const triple = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    output += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    output += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    output += second === undefined ? '=' : BASE64_ALPHABET[(triple >> 6) & 0x3f];
    output += third === undefined ? '=' : BASE64_ALPHABET[triple & 0x3f];
  }
  return output;
}

export function decodeBase64Strict(value: string): Uint8Array | null {
  if (value.length % 4 !== 0) return null;
  if (value.length === 0) return new Uint8Array(0);
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const output = new Uint8Array((value.length / 4) * 3 - padding);
  let outputIndex = 0;
  for (let index = 0; index < value.length; index += 4) {
    const chunk = value.slice(index, index + 4);
    let accumulator = 0;
    for (let offset = 0; offset < 4; offset += 1) {
      const char = chunk[offset] ?? '';
      const isPadding = char === '=';
      if (isPadding && (index + offset < value.length - padding || offset < 2)) return null;
      const digit = isPadding ? 0 : BASE64_ALPHABET.indexOf(char);
      if (digit < 0) return null;
      accumulator = (accumulator << 6) | digit;
    }
    const bytes = [(accumulator >> 16) & 0xff, (accumulator >> 8) & 0xff, accumulator & 0xff];
    for (let offset = 0; offset < 3 && outputIndex < output.length; offset += 1) {
      output[outputIndex] = bytes[offset] ?? 0;
      outputIndex += 1;
    }
  }
  return output;
}

function failure(code: Lc3ErrorCode, message: string): Lc3Failure {
  return { ok: false, code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isErrorCode(value: unknown): value is Lc3ErrorCode {
  switch (value) {
    case 'module_unavailable':
    case 'invalid_handle':
    case 'closed_handle':
    case 'invalid_config':
    case 'invalid_length':
    case 'invalid_argument':
    case 'invalid_base64':
    case 'decode_failed':
    case 'handle_limit':
    case 'out_of_memory':
    case 'native_error':
    case 'invalid_native_result':
      return true;
    default:
      return false;
  }
}

function isFrameStatus(value: unknown): value is Lc3FrameStatus {
  return value === 'ok' || value === 'plc';
}

function isValidHandle(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 0xffffffff
  );
}

function normalizeFailure(value: unknown): Lc3Failure {
  if (!isRecord(value) || value.ok !== false) {
    return failure('invalid_native_result', 'malformed native failure');
  }
  const code = isErrorCode(value.code) ? value.code : 'invalid_native_result';
  const message = typeof value.message === 'string' ? value.message : code;
  return failure(code, message);
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function parseDecodedPacket(
  handle: number,
  packet: Uint8Array,
  packetBase64: string,
  value: unknown,
): Lc3DecodeResult {
  if (!isRecord(value) || value.ok !== true) return normalizeFailure(value);
  const requiredInteger = (key: string): number | null => {
    const field = value[key];
    return typeof field === 'number' && Number.isInteger(field) && field >= 0
      ? field
      : null;
  };
  const pcmBase64 = value.pcmBase64;
  const rawBase64 = value.rawBase64;
  const streamBase64 = value.streamBase64;
  const metadataBase64 = value.metadataBase64;
  if (
    typeof pcmBase64 !== 'string' ||
    typeof rawBase64 !== 'string' ||
    typeof streamBase64 !== 'string' ||
    typeof metadataBase64 !== 'string' ||
    !Array.isArray(value.frameStatus)
  ) {
    return failure('invalid_native_result', 'malformed decode result');
  }
  const pcm = decodeBase64Strict(pcmBase64);
  const raw = decodeBase64Strict(rawBase64);
  const stream = decodeBase64Strict(streamBase64);
  const metadata = decodeBase64Strict(metadataBase64);
  if (pcm === null || raw === null || stream === null || metadata === null) {
    return failure('invalid_native_result', 'invalid base64 in native result');
  }
  const frames = requiredInteger('frames');
  const okFrames = requiredInteger('okFrames');
  const plcFrames = requiredInteger('plcFrames');
  const pcmBytes = requiredInteger('pcmBytes');
  const rawBytes = requiredInteger('rawBytes');
  const streamBytes = requiredInteger('streamBytes');
  const metadataBytes = requiredInteger('metadataBytes');
  if (
    frames === null ||
    okFrames === null ||
    plcFrames === null ||
    pcmBytes === null ||
    rawBytes === null ||
    streamBytes === null ||
    metadataBytes === null ||
    !value.frameStatus.every(isFrameStatus)
  ) {
    return failure('invalid_native_result', 'missing decode metrics');
  }
  const expectedMetadataBytes = packet.length - LC3_STREAM_BYTES;
  if (
    frames !== LC3_FRAMES_PER_PACKET ||
    value.frameStatus.length !== LC3_FRAMES_PER_PACKET ||
    okFrames + plcFrames !== LC3_FRAMES_PER_PACKET ||
    pcmBytes !== LC3_PCM_BYTES_PER_PACKET ||
    pcm.length !== pcmBytes ||
    rawBytes !== packet.length ||
    raw.length !== rawBytes ||
    streamBytes !== LC3_STREAM_BYTES ||
    stream.length !== streamBytes ||
    metadataBytes !== expectedMetadataBytes ||
    metadata.length !== metadataBytes ||
    !bytesEqual(raw, packet) ||
    !bytesEqual(stream, packet.subarray(0, LC3_STREAM_BYTES)) ||
    !bytesEqual(metadata, packet.subarray(LC3_STREAM_BYTES)) ||
    rawBase64 !== encodeBase64(packet)
  ) {
    return failure('invalid_native_result', 'inconsistent decode result');
  }
  const statusOkFrames = value.frameStatus.filter((status) => status === 'ok').length;
  if (statusOkFrames !== okFrames || value.frameStatus.length - statusOkFrames !== plcFrames) {
    return failure('invalid_native_result', 'inconsistent frame metrics');
  }
  return {
    ok: true,
    handle,
    config: LC3_CONFIG,
    pcm,
    pcmBase64,
    pcmBytes,
    frames,
    okFrames,
    plcFrames,
    frameStatus: value.frameStatus,
    raw,
    rawBase64,
    rawBytes,
    stream,
    streamBase64,
    streamBytes,
    metadata,
    metadataBase64,
    metadataBytes,
  };
}

export function createEvenLc3(native: EvenLc3NativeModule | null, os: Lc3Os): EvenLc3Api {
  const supported = os !== 'other' && native !== null;

  function unavailable(): Lc3Failure {
    return failure('module_unavailable', os === 'other' ? 'unsupported platform' : 'module unavailable');
  }

  async function open(options: Lc3OpenOptions = {}): Promise<Lc3OpenResult> {
    if (!supported || native === null) return unavailable();
    const dtUs = options.dtUs ?? LC3_DT_US;
    const srHz = options.srHz ?? LC3_SR_HZ;
    const channels = options.channels ?? LC3_CHANNELS;
    const frameBytes = options.frameBytes ?? LC3_FRAME_BYTES;
    if (
      dtUs !== LC3_DT_US ||
      srHz !== LC3_SR_HZ ||
      channels !== LC3_CHANNELS ||
      frameBytes !== LC3_FRAME_BYTES
    ) {
      return failure('invalid_config', 'expected 10ms 16kHz mono 40-byte frames');
    }
    try {
      const result = await native.open(dtUs, srHz, channels, frameBytes);
      if (!isRecord(result) || result.ok !== true) return normalizeFailure(result);
      if (!isValidHandle(result.handle)) {
        return failure('invalid_native_result', 'invalid handle from native');
      }
      return { ok: true, handle: result.handle, config: LC3_CONFIG };
    } catch {
      return failure('native_error', 'native open failed');
    }
  }

  async function reset(handle: number): Promise<Lc3ResetResult> {
    if (!supported || native === null) return unavailable();
    if (!isValidHandle(handle)) return failure('invalid_handle', 'invalid handle');
    try {
      const result = await native.reset(handle);
      if (!isRecord(result) || result.ok !== true) return normalizeFailure(result);
      return { ok: true, handle };
    } catch {
      return failure('native_error', 'native reset failed');
    }
  }

  async function decodePacket(handle: number, packet: Uint8Array): Promise<Lc3DecodeResult> {
    if (!supported || native === null) return unavailable();
    if (!isValidHandle(handle)) return failure('invalid_handle', 'invalid handle');
    if (!(packet instanceof Uint8Array)) {
      return failure('invalid_argument', 'packet must be a Uint8Array');
    }
    if (!isLc3PacketLength(packet.length)) {
      return failure('invalid_length', 'packet must be 200, 204, or 205 bytes');
    }
    const packetBase64 = encodeBase64(packet);
    try {
      const result = await native.decodePacket(handle, packetBase64);
      return parseDecodedPacket(handle, packet, packetBase64, result);
    } catch {
      return failure('native_error', 'native decode failed');
    }
  }

  async function close(handle: number): Promise<Lc3CloseResult> {
    if (!supported || native === null) return unavailable();
    if (!isValidHandle(handle)) return failure('invalid_handle', 'invalid handle');
    try {
      const result = await native.close(handle);
      if (!isRecord(result) || result.ok !== true) return normalizeFailure(result);
      return { ok: true };
    } catch {
      return failure('native_error', 'native close failed');
    }
  }

  return {
    isSupported: () => supported,
    open,
    reset,
    decodePacket,
    close,
  };
}
