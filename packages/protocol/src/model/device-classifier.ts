import { DeviceFamily, Side } from './models.js';

const G2_MODEL = /^(S2[0-9]|P1[01])[_-]/;

export class DeviceClassifier {
  private constructor() {}

  static classify(rawName: string): [DeviceFamily, Side | null] {
    const name = rawName.trim();
    const upper = name.toUpperCase();
    const side = DeviceClassifier.sideOf(name);
    let family: DeviceFamily;
    if (
      upper.includes('EVEN R1') ||
      upper.includes('EVEN_R1') ||
      upper.startsWith('B210_') ||
      upper.startsWith('DFUTARG')
    ) {
      family = DeviceFamily.R1;
    } else if (
      upper.includes('EVEN G2') ||
      upper.includes('EVEN_G2') ||
      G2_MODEL.test(upper) ||
      (upper.includes('G2') && (side !== null || upper.includes('G2_')))
    ) {
      family = DeviceFamily.G2;
    } else {
      family = DeviceFamily.UNKNOWN;
    }
    return [family, side];
  }

  static sideOf(name: string): Side | null {
    const upper = name.toUpperCase();
    if (
      upper.includes('_L_') ||
      upper.includes('_L-') ||
      upper.includes('_LEFT_') ||
      upper.endsWith(' L') ||
      upper.endsWith('_L') ||
      upper.endsWith('-L') ||
      upper.includes('LEFT')
    ) {
      return Side.LEFT;
    }
    if (
      upper.includes('_R_') ||
      upper.includes('_R-') ||
      upper.includes('_RIGHT_') ||
      upper.endsWith(' R') ||
      upper.endsWith('_R') ||
      upper.endsWith('-R') ||
      upper.includes('RIGHT')
    ) {
      return Side.RIGHT;
    }
    return null;
  }

  static pairKey(name: string): string {
    let value = name.trim();
    value = value.replaceAll('_L_', '_?_').replaceAll('_R_', '_?_');
    value = value.replaceAll('_LEFT_', '_?_').replaceAll('_RIGHT_', '_?_');
    value = value.replace(/\s+[LR]$/, ' ?');
    return value.toUpperCase();
  }

  static counterpartName(name: string, side: Side | null): string | null {
    if (side === null) return null;
    if (side === Side.LEFT && name.includes('_L_')) {
      return name.replace('_L_', '_R_');
    }
    if (side === Side.RIGHT && name.includes('_R_')) {
      return name.replace('_R_', '_L_');
    }
    if (name.endsWith(' L')) return `${name.slice(0, -2)} R`;
    if (name.endsWith(' R')) return `${name.slice(0, -2)} L`;
    if (name.endsWith('_L')) return `${name.slice(0, -2)}_R`;
    if (name.endsWith('_R')) return `${name.slice(0, -2)}_L`;
    if (name.endsWith('-L')) return `${name.slice(0, -2)}-R`;
    if (name.endsWith('-R')) return `${name.slice(0, -2)}-L`;
    return null;
  }
}
