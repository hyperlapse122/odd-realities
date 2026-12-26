import { describe, expect, it } from 'vitest';
import { createInitialSnapshot, sessionDiagnostics } from '@hyperlapse122/odd-realities-react-native/session';

describe('session diagnostics', () => {
  it('records observed link and setup state without contacting devices', () => {
    const initial = createInitialSnapshot();
    const snapshot = {
      ...initial,
      backend: 'hardware' as const,
      executesFirmware: true,
      bluetooth: { status: 'ready' as const },
      g2: {
        ...initial.g2,
        right: { ...initial.g2.right, phase: 'ready' as const, connected: true, ready: true, mtu: 247, generation: 2 },
        auth: { ...initial.g2.auth, status: 'ok' as const },
        settings: { ...initial.g2.settings, firmwareRight: '2.5.1.12', firmwareLeft: '2.5.0.14' },
      },
    };
    const report = sessionDiagnostics(snapshot);
    expect(report.backend).toBe('hardware');
    expect(report.links).toEqual([
      { role: 'g2_r', phase: 'ready', connected: true, ready: true, generation: 2, mtu: 247, ignoredNotifications: 0, discoveredGatt: null },
      { role: 'g2_l', phase: 'disconnected', connected: false, ready: false, generation: null, mtu: null, ignoredNotifications: 0, discoveredGatt: null },
      { role: 'r1', phase: 'disconnected', connected: false, ready: false, generation: null, mtu: null, ignoredNotifications: 0, discoveredGatt: null },
    ]);
    expect(report.operations.g2Auth).toBe('ok');
    expect(report.g2Firmware).toEqual({ left: '2.5.0.14', right: '2.5.1.12' });
  });

  it('omits arbitrary device text, errors, logs and feature payloads', () => {
    const initial = createInitialSnapshot();
    const snapshot = {
      ...initial,
      configError: 'secret-config',
      bluetooth: { status: 'blocked' as const, code: 'private-code', message: 'secret-message' },
      features: { ai: { transcript: 'private-transcript' } },
      g2: {
        ...initial.g2,
        right: { ...initial.g2.right, error: 'private-address', discoveredGatt: [
          { uuid: '180f', characteristics: ['2a19', 'private-characteristic'] },
          { uuid: 'private-service', characteristics: [] },
        ] },
        settings: { ...initial.g2.settings, firmwareRight: 'private-version' },
      },
    };
    const report = sessionDiagnostics(snapshot);
    expect(report.bluetooth).toBe('blocked');
    expect(report.g2Firmware.right).toBeNull();
    expect(report.links[0]?.discoveredGatt).toEqual([{ uuid: '180f', characteristics: ['2a19'] }]);
    expect(JSON.stringify(report)).not.toMatch(/secret|private/);
    expect(snapshot.g2.settings.firmwareRight).toBe('private-version');
  });
});
