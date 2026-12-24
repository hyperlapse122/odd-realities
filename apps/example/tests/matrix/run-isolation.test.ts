import { describe, expect, it } from 'vitest';

import { DEFAULT_ANDROID_SERIAL, DEFAULT_IOS_SIM_UDID, deviceFile, deviceFor, newRunId, outDirName } from '../../scripts/run-context.mjs';

describe('output directories', () => {
  it('keep the platform name on the default device and the planted suffix', () => {
    expect(outDirName('ios', DEFAULT_IOS_SIM_UDID)).toBe('ios');
    expect(outDirName('android', DEFAULT_ANDROID_SERIAL, true)).toBe('android-planted');
    expect(outDirName('node', null)).toBe('node');
  });

  it('differ for two devices of one platform', () => {
    const first = outDirName('android', 'emulator-5556');
    const second = outDirName('android', 'emulator-5558');
    expect(first).not.toBe(second);
    expect(first).not.toBe(outDirName('android', DEFAULT_ANDROID_SERIAL));
    expect(outDirName('ios', '11111111-AAAA-4BBB-8CCC-222222222222')).not.toBe(outDirName('ios', DEFAULT_IOS_SIM_UDID));
  });
});

describe('run identity', () => {
  it('gives each run its own id unless a parent fixed it', () => {
    expect(newRunId({})).not.toBe(newRunId({}));
    expect(newRunId({ MATRIX_RUN_ID: 'fixed' })).toBe('fixed');
  });

  it('names an on-device file by run', () => {
    expect(deviceFile('abc', 'window.xml')).not.toBe(deviceFile('def', 'window.xml'));
  });

  it('takes the device from the environment', () => {
    expect(deviceFor('android', { ANDROID_SERIAL: 'emulator-5556' })).toBe('emulator-5556');
    expect(deviceFor('ios', {})).toBe(DEFAULT_IOS_SIM_UDID);
    expect(deviceFor('node', {})).toBeNull();
  });
});
