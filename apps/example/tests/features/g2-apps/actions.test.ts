import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  G2_APPS_ACTIONS,
  actionsForSection,
} from '../../../src/features/g2-apps/actions';
import { G2_APPS_SECTIONS } from '../../../src/features/g2-apps/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = join(HERE, '../../..');

function source(relativePath: string): string {
  return readFileSync(join(APP_ROOT, relativePath), 'utf8');
}

function uiSources(): string[] {
  const dir = join(APP_ROOT, 'src/features/g2-apps/ui/sections');
  return readdirSync(dir)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => readFileSync(join(dir, name), 'utf8'));
}

describe('G2 Apps action inventory', () => {
  it('covers every glassapps parity action plus the shared console actions', () => {
    const parity = JSON.parse(source('parity/actions.json')) as {
      actions: Array<{ id: string; tab: string }>;
    };
    const expected = new Set(
      parity.actions
        .filter((action) => action.tab === 'glassapps')
        .map((action) => action.id),
    );
    for (const id of [
      'action.console.g2-even-hub-show',
      'action.console.g2-even-hub-close',
      'action.console.ring-read-config',
      'action.console.ring-start-hrv',
      'action.console.ring-time-sync',
    ]) {
      expected.add(id);
    }
    const actual = new Set(G2_APPS_ACTIONS.map((action) => action.id));
    expect(actual.size).toBe(G2_APPS_ACTIONS.length);
    expect([...expected].sort()).toEqual([...actual].sort());
  });

  it('keeps ids, testIDs and labels unique and stable', () => {
    const testIDs = G2_APPS_ACTIONS.map((action) => action.testID);
    expect(new Set(testIDs).size).toBe(testIDs.length);
    for (const action of G2_APPS_ACTIONS) {
      expect(action.testID).toBe(action.id.replace(/\./g, '-'));
      expect(action.label.length).toBeGreaterThan(2);
      expect(action.section).toBeDefined();
    }
  });

  it('assigns every action to one of the 12 sections and exposes them through the inventory', () => {
    expect(G2_APPS_SECTIONS).toHaveLength(12);
    expect(new Set(G2_APPS_SECTIONS.map((section) => section.id)).size).toBe(12);
    for (const section of G2_APPS_SECTIONS) {
      const actions = actionsForSection(section.id);
      expect(actions.length).toBeGreaterThan(0);
      expect(actions.every((action) => action.section === section.id)).toBe(true);
    }
    expect(G2_APPS_ACTIONS.filter((action) => action.wiring === 'delegated').length).toBeGreaterThan(10);
  });

  it('renders every action through a stable actionId reference in typed section components', () => {
    const combined = uiSources().join('\n');
    const referenced = new Set([
      ...[...combined.matchAll(/actionId="([^"]+)"/g)].map((match) => match[1] ?? ''),
      ...[...combined.matchAll(/actionId=\{?'([^']+)'/g)].map((match) => match[1] ?? ''),
    ]);
    for (const action of G2_APPS_ACTIONS) {
      expect(referenced.has(action.id), `${action.id} not rendered`).toBe(true);
    }
    for (const id of referenced) {
      expect(G2_APPS_ACTIONS.some((action) => action.id === id), `${id} not in inventory`).toBe(
        true,
      );
    }
  });

  it('uses typed section components and all 12 section tabs in AppsScreen', () => {
    const screen = source('src/screens/AppsScreen.tsx');
    for (const section of G2_APPS_SECTIONS) {
      expect(screen).toContain(`case '${section.id}':`);
      expect(screen).toContain(`apps-section-tab-\${candidate.id}`);
    }
    for (const component of [
      'TranslateSection',
      'NoteSection',
      'QuicklistSection',
      'TelepromptSection',
      'TranscribeSection',
      'ConversateSection',
      'NavigationSection',
      'TerminalSection',
      'DashboardSection',
      'ImageHubSection',
      'HealthDeviceSection',
      'FirmwareSection',
    ]) {
      expect(screen).toContain(component);
    }
    expect(screen).not.toMatch(/not migrated/i);
    expect(screen).toContain('presenter: G2AppsPresenter');
  });

  it('documents hardware and OS constraints in the action catalog', () => {
    const constraints = G2_APPS_ACTIONS.map((action) => ('constraint' in action ? action.constraint : '')).join('\n');
    expect(constraints).toMatch(/2\.5\.0\.14|DashboardExt/);
    expect(constraints).toMatch(/MAC|UUID|iOS/);
    expect(constraints).toMatch(/gallery|picker|shell/i);
    expect(constraints).toMatch(/firmware|bundle/i);
  });
});
