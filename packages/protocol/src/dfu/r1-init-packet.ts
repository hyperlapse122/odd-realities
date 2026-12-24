import { sha256 } from '../byte/sha256.js';

export class R1InitPacketError extends Error {
  readonly code = 'invalid_init_packet';

  constructor(message: string) {
    super(message);
    this.name = 'R1InitPacketError';
  }
}

export interface R1InitPacket {
  readonly applicationVersion: number;
  readonly hardwareVersion: number;
  readonly softdeviceFirmwareIds: readonly number[];
  readonly firmwareSize: number;
  readonly fwHash: Uint8Array;
  readonly hashType: number | null;
  readonly signature: Uint8Array;
  readonly signed: boolean;
  readonly packetType: number | null;
  readonly bootValidationTypes?: readonly number[];
  readonly signatureType: number | null;
  readonly rawSize: number;
}

type ProtoValue =
  | { readonly kind: 'varint'; readonly value: number }
  | { readonly kind: 'bytes'; readonly value: Uint8Array };

interface ProtoField {
  readonly fieldNo: number;
  readonly wireType: number;
  readonly value: ProtoValue;
}

function readVarint(data: Uint8Array, start: number): { value: number; next: number } {
  let result = 0n;
  let position = start;
  for (let index = 0; index < 10; index += 1) {
    if (position >= data.length) throw new R1InitPacketError('truncated protobuf varint');
    const byte = data[position]!;
    position += 1;
    const low = BigInt(byte & 0x7f);
    if (index === 9 && low > 1n) throw new R1InitPacketError('protobuf varint overflow');
    result |= low << BigInt(7 * index);
    if ((byte & 0x80) === 0) {
      if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new R1InitPacketError('protobuf varint exceeds safe integer');
      }
      return { value: Number(result), next: position };
    }
  }
  throw new R1InitPacketError('protobuf varint too long');
}

function parseFields(data: Uint8Array): ProtoField[] {
  const fields: ProtoField[] = [];
  let position = 0;
  while (position < data.length) {
    const key = readVarint(data, position);
    position = key.next;
    const fieldNo = Math.floor(key.value / 8);
    const wireType = key.value % 8;
    if (fieldNo === 0) throw new R1InitPacketError('invalid protobuf field number 0');
    if (wireType === 0) {
      const value = readVarint(data, position);
      position = value.next;
      fields.push({
        fieldNo,
        wireType,
        value: { kind: 'varint', value: value.value },
      });
    } else if (wireType === 1) {
      if (position + 8 > data.length) throw new R1InitPacketError('truncated fixed64');
      fields.push({
        fieldNo,
        wireType,
        value: { kind: 'bytes', value: data.slice(position, position + 8) },
      });
      position += 8;
    } else if (wireType === 2) {
      const length = readVarint(data, position);
      position = length.next;
      if (length.value > data.length - position) {
        throw new R1InitPacketError('truncated length-delimited field');
      }
      const end = position + length.value;
      fields.push({
        fieldNo,
        wireType,
        value: { kind: 'bytes', value: data.slice(position, end) },
      });
      position = end;
    } else if (wireType === 5) {
      if (position + 4 > data.length) throw new R1InitPacketError('truncated fixed32');
      fields.push({
        fieldNo,
        wireType,
        value: { kind: 'bytes', value: data.slice(position, position + 4) },
      });
      position += 4;
    } else {
      throw new R1InitPacketError(`unsupported protobuf wire type ${wireType}`);
    }
  }
  return fields;
}

function fieldBytes(fields: readonly ProtoField[], fieldNo: number): Uint8Array | null {
  for (const field of fields) {
    if (field.fieldNo === fieldNo && field.wireType === 2 && field.value.kind === 'bytes') {
      return field.value.value;
    }
  }
  return null;
}

function fieldVarint(fields: readonly ProtoField[], fieldNo: number): number | null {
  for (const field of fields) {
    if (field.fieldNo === fieldNo && field.wireType === 0 && field.value.kind === 'varint') {
      return field.value.value;
    }
  }
  return null;
}

function parsePackedVarints(data: Uint8Array): number[] {
  const result: number[] = [];
  let position = 0;
  while (position < data.length) {
    const value = readVarint(data, position);
    position = value.next;
    result.push(value.value);
  }
  return result;
}

/**
 * Parses the signed Nordic Secure DFU init packet wrapper used by
 * application.dat: outer field 2 wrapper -> field 1 command -> field 2 init.
 */
export function parseR1InitPacket(data: Uint8Array): R1InitPacket {
  if (data.length === 0) throw new R1InitPacketError('empty init packet');
  const outer = parseFields(data);
  const wrapperMessage = fieldBytes(outer, 2);
  let wrapperFields: ProtoField[];
  let wrapperRaw: Uint8Array;
  if (wrapperMessage === null) {
    if (fieldBytes(outer, 1) === null) {
      throw new R1InitPacketError('init packet missing field 2 wrapper');
    }
    wrapperFields = outer;
    wrapperRaw = data;
  } else {
    wrapperFields = parseFields(wrapperMessage);
    wrapperRaw = wrapperMessage;
  }
  const commandMessage = fieldBytes(wrapperFields, 1) ?? wrapperRaw;
  const commandFields = parseFields(commandMessage);
  const packetType = fieldVarint(commandFields, 1);
  const initMessage = fieldBytes(commandFields, 2) ?? commandMessage;
  const initFields = parseFields(initMessage);
  const applicationVersion = fieldVarint(initFields, 1);
  const hardwareVersion = fieldVarint(initFields, 2);
  if (applicationVersion === null || hardwareVersion === null) {
    throw new R1InitPacketError('init command missing applicationVersion/hardwareVersion');
  }
  const softdeviceFirmwareIds: number[] = [];
  for (const field of initFields) {
    if (field.fieldNo !== 3) continue;
    if (field.wireType === 2 && field.value.kind === 'bytes') {
      softdeviceFirmwareIds.push(...parsePackedVarints(field.value.value));
    } else if (field.wireType === 0 && field.value.kind === 'varint') {
      softdeviceFirmwareIds.push(field.value.value);
    }
  }
  const firmwareSize = fieldVarint(initFields, 7) ?? 0;
  let hashType: number | null = null;
  let fwHash: Uint8Array = new Uint8Array(0);
  const hashMessage = fieldBytes(initFields, 8);
  if (hashMessage !== null) {
    const hashFields = parseFields(hashMessage);
    hashType = fieldVarint(hashFields, 1);
    fwHash = fieldBytes(hashFields, 2) ?? new Uint8Array(0);
  }
  const signatureType = fieldVarint(wrapperFields, 2);
  const bootValidationTypes: number[] = [];
  for (const field of initFields) {
    if (field.fieldNo !== 10 || field.value.kind !== 'bytes') continue;
    const type = fieldVarint(parseFields(field.value.value), 1);
    if (type !== null) bootValidationTypes.push(type);
  }
  const signature = fieldBytes(wrapperFields, 3) ?? fieldBytes(outer, 3) ?? new Uint8Array(0);
  return {
    applicationVersion,
    hardwareVersion,
    softdeviceFirmwareIds,
    firmwareSize,
    fwHash,
    hashType,
    signature,
    signed: signature.length > 0,
    packetType,
    signatureType,
    bootValidationTypes,
    rawSize: data.length,
  };
}

export interface R1InitValidationOptions {
  readonly firmware?: Uint8Array;
  readonly firmwareLength?: number;
  readonly requireSigned?: boolean;
  readonly applicationVersion?: number;
  readonly hardwareVersion?: number;
}

export function validateR1InitPacket(
  packet: R1InitPacket,
  options: R1InitValidationOptions = {},
): string[] {
  const errors: string[] = [];
  if (options.applicationVersion !== undefined && packet.applicationVersion !== options.applicationVersion) {
    errors.push(`applicationVersion mismatch: ${packet.applicationVersion} != ${options.applicationVersion}`);
  }
  if (options.hardwareVersion !== undefined && packet.hardwareVersion !== options.hardwareVersion) {
    errors.push(`hardwareVersion mismatch: ${packet.hardwareVersion} != ${options.hardwareVersion}`);
  }
  if (packet.softdeviceFirmwareIds.some((id) => id < 0)) {
    errors.push('negative softdevice firmware id');
  }
  if (packet.firmwareSize <= 0) errors.push('firmware_size must be positive');
  if (packet.firmwareSize > 0 && options.firmwareLength !== undefined && packet.firmwareSize !== options.firmwareLength) {
    errors.push(`firmware size mismatch: actual ${options.firmwareLength} != init packet ${packet.firmwareSize}`);
  }
  if (options.requireSigned === true && !packet.signed) {
    errors.push('init packet is not signed');
  }
  if (packet.signed && packet.signature.length !== 64) {
    errors.push(`signature length ${packet.signature.length} != 64`);
  }
  if (packet.fwHash.length === 0) errors.push('init packet missing firmware hash');
  if (options.firmware !== undefined) {
    if (packet.firmwareSize !== options.firmware.length) errors.push('firmware size mismatch');
    if (packet.hashType !== 3 || packet.fwHash.length !== 32) {
      errors.push('expected Nordic SHA-256 firmware hash');
    } else {
      const digest = sha256(options.firmware);
      if (packet.fwHash.some((value, index) => value !== digest[31 - index])) {
        errors.push('init packet firmware hash mismatch');
      }
    }
  }
  return errors;
}

export function assertValidR1InitPacket(
  packet: R1InitPacket,
  options: R1InitValidationOptions = {},
): void {
  const errors = validateR1InitPacket(packet, options);
  if (errors.length > 0) throw new R1InitPacketError(errors.join('; '));
}
