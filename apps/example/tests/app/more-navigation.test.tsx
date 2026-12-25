import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';

const push = vi.hoisted(() => vi.fn());

vi.mock('expo-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('react-native', () => import('./react-native-stub'));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView' }));
vi.mock('../../src/session-navigation', () => ({
  SessionConnectionBar: () => null,
  SessionGearShortcut: ({ onPress }: { onPress: () => void }) =>
    createElement('GearShortcut', { testID: 'home-devices', onPress }),
}));

import MoreRoute from '../../src/app/(tabs)/more';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('opens Gear destinations through their existing automation IDs', async () => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<MoreRoute />);
  });

  for (const id of ['devices', 'status', 'settings', 'tools', 'console', 'info', 'diagnostics']) {
    const button = renderer.root.find((node) => typeof node.type === 'string' && node.props.testID === `tab-${id}`);
    expect(button.props.accessibilityLabel).toBe(`${id[0]!.toUpperCase()}${id.slice(1)} tab`);
    await act(async () => button.props.onPress());
    expect(push).toHaveBeenLastCalledWith(`/more/${id}`);
  }

  await act(async () => renderer.unmount());
});

it('opens the selected app in its own route', async () => {
  const { default: AppsRoute } = await import('../../src/app/(tabs)/apps');
  const { G2_APPS_SECTIONS } = await import('../../src/features/g2-apps/types');
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<AppsRoute />); });
  for (const { id } of G2_APPS_SECTIONS) {
    const row = renderer.root.find((node) => typeof node.type === 'string' && node.props.testID === `apps-section-tab-${id}`);
    await act(async () => row.props.onPress());
    expect(push).toHaveBeenLastCalledWith({ pathname: '/apps/[section]', params: { section: id } });
  }
  await act(async () => renderer.unmount());
});

it('keeps diagnostics collapsed until requested', async () => {
  const { DetailSection, NativeText } = await import('../../src/screens/ui');
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<DetailSection title="Details" testID="device"><NativeText testID="detail-body">Diagnostics</NativeText></DetailSection>);
  });
  const toggle = renderer.root.find((node) => typeof node.type === 'string' && node.props.testID === 'device-toggle');
  expect(renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === "detail-body")).toHaveLength(0);
  await act(async () => toggle.props.onPress());
  expect(renderer.root.findAll((node) => typeof node.type === "string" && node.props.testID === "detail-body")).toHaveLength(1);
  await act(async () => renderer.unmount());
});

it('opens the primary Home tasks without going through the library or Gear menus', async () => {
  const { default: HomeRoute } = await import('../../src/app/(tabs)');
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<HomeRoute />); });
  const shortcuts = [
    ['talk', '/ai'],
    ['transcribe', { pathname: '/apps/[section]', params: { section: 'transcribe' } }],
    ['conversate', { pathname: '/apps/[section]', params: { section: 'conversate' } }],
    ['image-hub', { pathname: '/apps/[section]', params: { section: 'image-hub' } }],
    ['note', { pathname: '/apps/[section]', params: { section: 'note' } }],
    ['translate', { pathname: '/apps/[section]', params: { section: 'translate' } }],
    ['devices', '/more/devices'],
    ['status', '/more/status'],
  ] as const;
  for (const [id, href] of shortcuts) {
    const shortcut = renderer.root.find((node) => typeof node.type === 'string' && node.props.testID === `home-${id}`);
    await act(async () => shortcut.props.onPress());
    expect(push.mock.lastCall?.[0]).toEqual(href);
    if (id !== 'talk') expect(push.mock.lastCall?.[1]).toEqual({ withAnchor: true });
  }
  await act(async () => renderer.unmount());
});

it.each(['tools', 'settings'] as const)('routes each %s task to an individual page', async (area) => {
  const { TaskMenu, tasks, sectionId } = await import('../../src/screens/task-pages');
  let renderer!: ReactTestRenderer;
  await act(async () => { renderer = create(<TaskMenu area={area} />); });
  const ids = new Set<string>();
  for (const [, items] of tasks[area]) {
    for (const [task] of items) {
      const id = sectionId(area, task);
      ids.add(id);
      const row = renderer.root.find((node) => typeof node.type === 'string' && node.props.testID === `${id}-toggle`);
      await act(async () => row.props.onPress());
      expect(push).toHaveBeenLastCalledWith({ pathname: '/more/[area]/[task]', params: { area, task } });
    }
  }
  expect(ids.size).toBe(area === 'tools' ? 12 : 7);
  await act(async () => renderer.unmount());
});

it('mounts only the active task and keeps other forms off the page', async () => {
  const { ActiveTask, TaskSection } = await import('../../src/screens/ui');
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <ActiveTask.Provider value="settings-head">
        <TaskSection testID="settings-head" title="Head gestures">Head</TaskSection>
        <TaskSection testID="settings-advanced" title="Advanced">Advanced</TaskSection>
      </ActiveTask.Provider>
    );
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('settings-head');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('settings-advanced');
  await act(async () => renderer.unmount());
});

it('exposes the open state of expandable rows', async () => {
  const { TaskSection } = await import('../../src/screens/ui');
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<TaskSection title="Head gestures" testID="gestures">Options</TaskSection>);
  });
  const toggle = () => renderer.root.find((node) =>
    typeof node.type === 'string' && node.props.testID === 'gestures-toggle');
  expect(toggle().props.accessibilityState).toEqual({ expanded: false });
  await act(async () => toggle().props.onPress());
  expect(toggle().props.accessibilityState).toEqual({ expanded: true });
  expect(JSON.stringify(renderer.toJSON())).toContain('Options');
  await act(async () => renderer.unmount());
});
