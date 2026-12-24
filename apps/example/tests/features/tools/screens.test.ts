import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  createToolsSettingsFeature,
  presentConsoleScreen,
  presentSettingsScreen,
  presentToolsScreen,
} from '../../../src/features/tools';
import { createHarness, FakeNotificationCapability, settle } from './harness';

interface ParityAction {
  readonly testID: string;
  readonly tab: string;
  readonly legacyHandler: string;
}

const screenFiles: Readonly<Record<'tools' | 'settings' | 'console', string>> = {
  tools: 'src/screens/ToolsScreen.tsx',
  settings: 'src/screens/SettingsScreen.tsx',
  console: 'src/screens/ConsoleScreen.tsx',
};

const root = resolve(__dirname, '../../..');

describe('Tools/Settings/Console screen contracts', () => {
  it('keeps every parity action testID in its owned screen and uses only injected presenter/actions', () => {
    const parity = JSON.parse(
      readFileSync(resolve(root, 'parity/actions.json'), 'utf8'),
    ) as { actions: ParityAction[] };
    for (const [tab, file] of Object.entries(screenFiles)) {
      const source = readFileSync(resolve(root, file), 'utf8');
      for (const action of parity.actions.filter((entry) => entry.tab === tab)) {
        expect(source, `${tab}:${action.legacyHandler}`).toContain(action.testID);
      }
      expect(source).toContain("from './ui'");
      expect(source).toContain('features/tools/contract');
      expect(source).not.toContain('CompanionSession');
      expect(source).not.toContain('../session/');
      expect(source).not.toMatch(/\bany\b/);
    }
    const settingsSource = readFileSync(resolve(root, screenFiles.settings), 'utf8');
    // A switch press sends the opposite of what the switch shows, never a separately defaulted value.
    expect(settingsSource).not.toMatch(/!\(settings\./);
  });

  it('reports current links after a completed offline pairing', async () => {
    const harness = createHarness();
    try {
      harness.feature.core.update((state) => ({
        ...state,
        offlinePairing: { ...state.offlinePairing, active: false, status: 'Complete: G2 + R1 offline pairing/binding', step: 'Complete' },
      }));
      const snapshot = harness.snapshot();
      const disconnected = {
        ...snapshot,
        r1: { ...snapshot.r1, link: { ...snapshot.r1.link, connected: false, ready: false } },
      };
      expect(presentToolsScreen(disconnected).pairingStatusText).toBe('Pairing: G2 ready, R1 disconnected');
    } finally {
      await harness.dispose();
    }
  });

  it('exports the feature entry point and presenter helpers for parent wiring', async () => {
    expect(typeof createToolsSettingsFeature).toBe('function');
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      const presenters = harness.feature.presenters();
      expect(presenters.tools.errors).toEqual([]);
      expect(presenters.settings.hasG2).toBe(true);
      expect(presenters.console.g2Ready).toBe(true);
      expect(presentToolsScreen(harness.snapshot()).storageText).toContain('memory only');
      expect(presentSettingsScreen(harness.snapshot()).batteryText).toContain('Battery');
      expect(presentConsoleScreen(harness.snapshot()).formatLogs({
        query: '',
        format: 'hex',
        direction: 'ALL',
      })).toEqual([]);

      await harness.feature.actions.updateNotificationPrefs({ forwardIncoming: true });
      await settle(20);
      expect(notifications.captureEnabled).toBe(true);
      await harness.feature.dispose();
      expect(notifications.captureEnabled).toBe(false);
      await harness.feature.dispose();
    } finally {
      await harness.dispose();
    }
  });
});
