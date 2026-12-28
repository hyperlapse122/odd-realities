import { G2OtaProto, R1DfuProto } from '@hyperlapse122/odd-realities-protocol';

import { BLE_PLX_UUIDS } from './ble-plx-uuids.js';
import type { AppError, DeviceRole, FirmwareLinkProfile } from './types.js';

/** One service and the characteristics discovery must find inside it. */
export interface GattRequirement {
  readonly service: string;
  readonly characteristics: readonly string[];
}

export interface FirmwareProfileSpec {
  readonly roles: readonly Exclude<DeviceRole, 'unknown'>[];
  readonly required: readonly GattRequirement[];
}

const G2_CONTROL: GattRequirement = {
  service: BLE_PLX_UUIDS.g2Service,
  characteristics: [BLE_PLX_UUIDS.g2Write, BLE_PLX_UUIDS.g2Notify],
};

/** The app services a session link must discover per role, on hardware and on the emulator alike. */
export const APP_LINK_REQUIREMENTS: Readonly<Record<Exclude<DeviceRole, 'unknown'>, readonly GattRequirement[]>> = {
  g2_r: [G2_CONTROL],
  g2_l: [G2_CONTROL, { service: BLE_PLX_UUIDS.g2RawService, characteristics: [BLE_PLX_UUIDS.g2RawNotify] }],
  r1: [{ service: BLE_PLX_UUIDS.ringService, characteristics: [BLE_PLX_UUIDS.ringWrite, BLE_PLX_UUIDS.ringNotify] }],
};

/** The services each firmware link needs. G2 OTA includes the control channel for its heartbeat. */
export const FIRMWARE_LINK_PROFILES: Readonly<Record<FirmwareLinkProfile, FirmwareProfileSpec>> = {
  g2_ota: {
    roles: ['g2_r', 'g2_l'],
    required: [
      { service: G2OtaProto.DATA_SERVICE, characteristics: [G2OtaProto.DATA_WRITE, G2OtaProto.DATA_NOTIFY] },
      { service: G2OtaProto.CTRL_SERVICE, characteristics: [G2OtaProto.CTRL_WRITE, G2OtaProto.CTRL_NOTIFY] },
    ],
  },
  r1_dfu_buttonless: {
    roles: ['r1'],
    required: [{ service: R1DfuProto.DFU_SERVICE, characteristics: [R1DfuProto.DFU_BUTTONLESS] }],
  },
  r1_dfu_bootloader: {
    roles: ['r1'],
    required: [
      { service: R1DfuProto.DFU_SERVICE, characteristics: [R1DfuProto.DFU_CONTROL, R1DfuProto.DFU_PACKET] },
    ],
  },
};

/**
 * Checks discovered services against requirements. UUIDs must already be
 * lower-case full UUIDs; `serviceByCharacteristic` maps each characteristic to
 * the service it was discovered in.
 */
export function missingGattRequirement(
  required: readonly GattRequirement[],
  serviceUuids: ReadonlySet<string>,
  serviceByCharacteristic: ReadonlyMap<string, string>,
): AppError | null {
  for (const requirement of required) {
    if (!serviceUuids.has(requirement.service)) {
      return {
        code: 'service_not_found',
        message: `Required service not found: ${requirement.service}`,
        retryable: false,
      };
    }
    for (const characteristic of requirement.characteristics) {
      if (serviceByCharacteristic.get(characteristic) !== requirement.service) {
        return {
          code: 'characteristic_not_found',
          message: `Required characteristic not found: ${characteristic} in ${requirement.service}`,
          retryable: false,
        };
      }
    }
  }
  return null;
}
