import { describe, expect, it } from 'vitest';
import { DeviceClassifier } from '../src/model/device-classifier.js';
import { DeviceFamily, Side } from '../src/model/models.js';

describe('DeviceClassifierTest', () => {
  it('classifiesG2NamesAndSides', () => {
    const [f1, s1] = DeviceClassifier.classify('Even G2_XX_R_123456');
    expect(f1).toBe(DeviceFamily.G2);
    expect(s1).toBe(Side.RIGHT);
    const [f2, s2] = DeviceClassifier.classify('Even G2_XX_L_123456');
    expect(f2).toBe(DeviceFamily.G2);
    expect(s2).toBe(Side.LEFT);
    const [f3, s3] = DeviceClassifier.classify('Even_G2_L_Debug');
    expect(f3).toBe(DeviceFamily.G2);
    expect(s3).toBe(Side.LEFT);
    expect(DeviceClassifier.counterpartName('Even G2_XX_L_123456', Side.LEFT)).toBe(
      'Even G2_XX_R_123456',
    );
  });

  it('classifiesRingAndIgnoresG1', () => {
    const [f3] = DeviceClassifier.classify('EVEN R1');
    expect(f3).toBe(DeviceFamily.R1);
    const [f4, s4] = DeviceClassifier.classify('Even G2_XX_L_123456');
    expect(f4).toBe(DeviceFamily.G2);
    expect(DeviceClassifier.counterpartName('Even G2_XX_L_123456', s4)).toBe(
      'Even G2_XX_R_123456',
    );
    expect(DeviceClassifier.counterpartName('EVEN R1', null)).toBeNull();
    expect(DeviceClassifier.classify('Even G1_12_R_ABC123')[0]).toBe(DeviceFamily.UNKNOWN);
    expect(DeviceClassifier.classify('S100_L_XYZ')[0]).toBe(DeviceFamily.UNKNOWN);
  });

  it('pairKeyMatchesLeftAndRight', () => {
    expect(DeviceClassifier.pairKey('Even G2_XX_L_123456')).toBe(
      DeviceClassifier.pairKey('Even G2_XX_R_123456'),
    );
  });
});
