import { ANDROID_CAPABILITIES } from '../../session/fake-transport';
import { describe, expect, it, vi } from 'vitest';
import {
  EfsTransmitProto,
  G2Package,
  G2Sid,
  NotificationFileJson,
  NotificationProto,
  decodeUtf8,
  encodeUtf8,
} from '@hyperlapse122/odd-realities-protocol';

import {
  type CapturedNotificationInput,
  dndBlocks,
  notificationSignature,
  shouldForwardPackage,
  whitelistJsonFromApps,
} from '../../../src/features/tools/notifications';
import {
  DEFAULT_NOTIFICATION_PREFS,
} from '../../../src/features/tools/types';
import {
  bytesEqual,
  createHarness,
  FakeNotificationCapability,
  FIXED_EPOCH_MS,
  settle,
} from './harness';
import { drawAcrossWraparound, holdEveryMagic } from '../../session/magic-fixtures';
import { waitFor } from '../../support/wait';

function concatChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

describe('notification capability port and pure filtering helpers', () => {
  it('applies DND and package ignore policy deterministically', () => {
    expect(dndBlocks(false, 2)).toBe(false);
    expect(dndBlocks(true, null)).toBe(false);
    expect(dndBlocks(true, 1)).toBe(false);
    expect(dndBlocks(true, 2)).toBe(true);
    expect(dndBlocks(true, 3)).toBe(true);
    expect(dndBlocks(true, 4)).toBe(true);
    const ignored = new Set(['android', 'com.android.systemui']);
    expect(shouldForwardPackage('com.app', 'com.self', ignored)).toBe(true);
    expect(shouldForwardPackage('com.self', 'com.self', ignored)).toBe(false);
    expect(shouldForwardPackage('android', 'com.self', ignored)).toBe(false);
    expect(notificationSignature('a', 'b')).toBe('a|b');
    expect(whitelistJsonFromApps(NotificationFileJson.defaultApps())).toBe(
      NotificationFileJson.whitelistJson({ apps: NotificationFileJson.defaultApps() }),
    );
  });

  it('updates notification prefs, clamps duration, and toggles native capture gating', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.actions.updateNotificationPrefs({
        enabled: true,
        autoDisplay: true,
        durationSec: 1,
        avoidDisturb: true,
        forwardIncoming: true,
      });
      expect(harness.state().notificationPrefs).toEqual({
        enabled: true,
        autoDisplay: true,
        durationSec: 3,
        avoidDisturb: true,
        forwardIncoming: true,
      });
      expect(notifications.captureEnabled).toBe(true);
      await harness.feature.actions.updateNotificationPrefs({ durationSec: 999 });
      expect(harness.state().notificationPrefs.durationSec).toBe(30);
      await harness.feature.actions.updateNotificationPrefs({
        durationSec: Number.NaN,
        forwardIncoming: false,
      });
      expect(harness.state().notificationPrefs.durationSec).toBe(
        DEFAULT_NOTIFICATION_PREFS.durationSec,
      );
      expect(notifications.captureEnabled).toBe(false);
      await settle(20);
      expect(harness.state().feedback).toMatchObject({ area: 'notifications', ok: true });
    } finally {
      await harness.dispose();
    }
  });

  it('refresh, access settings, permission, and native failure states stay explicit', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      const { actions } = harness.feature;
      await actions.refreshNotificationAccess();
      expect(harness.state().notificationAccess).toMatchObject({
        supported: true,
        available: true,
        accessGranted: true,
        permissionGranted: true,
      });
      expect(harness.state().dndFilter).toBe(1);
      expect(actions.isNotificationListenerEnabled()).toBe(true);

      notifications.openResult = { ok: false, reason: 'launch_failed' };
      await actions.openNotificationAccessSettings();
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: false,
        message: expect.stringContaining('launch_failed'),
      });

      notifications.openResult = { ok: true, reason: null };
      await actions.openNotificationAccessSettings();
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: true,
        message: 'Opened notification access settings',
      });

      notifications.requestStatus = {
        supported: true,
        available: true,
        accessGranted: false,
        permissionGranted: false,
        reason: null,
      };
      await actions.requestNotificationPermission();
      expect(harness.state().notificationAccess.permissionGranted).toBe(false);
      expect(harness.state().feedback).toMatchObject({ area: 'notifications', ok: false });

      notifications.throwStatus = true;
      await actions.refreshNotificationAccess();
      expect(harness.state().notificationAccess).toMatchObject({
        supported: false,
        available: false,
        reason: 'native_error',
      });
      expect(harness.state().dndFilter).toBeNull();
    } finally {
      await harness.dispose();
    }
  });

  it('reports unavailable notification capability on platforms without a port', async () => {
    const harness = createHarness({ notifications: null });
    try {
      const { actions } = harness.feature;
      await actions.refreshNotificationAccess();
      expect(harness.state().notificationAccess).toMatchObject({
        supported: false,
        available: false,
        reason: 'module_unavailable',
      });
      await actions.openNotificationAccessSettings();
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: false,
        message: expect.stringContaining('unavailable'),
      });
      await actions.requestNotificationPermission();
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: false,
        message: expect.stringContaining('unavailable'),
      });
      expect(actions.isNotificationListenerEnabled()).toBe(false);
    } finally {
      await harness.dispose();
    }
  });
});

describe('notification settings push and EFS whitelist protocol', () => {
  it('writes exact control/whitelist/check bytes and completes the start+data+finish lifecycle', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.g2PushNotificationSettings(true);
      const payloads = harness.responder.seenNotificationPayloads;
      expect(payloads).toHaveLength(3);
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          NotificationProto.control(1, true, true, false, 8),
        ),
      ).toBe(true);
      expect(
        bytesEqual(
          payloads[1] ?? new Uint8Array(),
          NotificationProto.whitelistCtrl(2, false),
        ),
      ).toBe(true);
      const whitelistBytes = encodeUtf8(
        whitelistJsonFromApps(NotificationFileJson.defaultApps()),
      );
      const crc = EfsTransmitProto.crc(whitelistBytes) >>> 0;
      expect(
        bytesEqual(
          payloads[2] ?? new Uint8Array(),
          NotificationProto.whitelistCheck(3, crc | 0),
        ),
      ).toBe(true);
      const commands = harness.responder.seenFileCommands;
      expect(commands).toHaveLength(3);
      expect(
        bytesEqual(
          commands[0] ?? new Uint8Array(),
          EfsTransmitProto.buildStartPayload(
            EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
            whitelistBytes,
            'user/notify_whitelist.json',
          ),
        ),
      ).toBe(true);
      expect(Array.from(commands[1] ?? [])).toEqual([1]);
      expect(Array.from(commands[2] ?? [])).toEqual([2]);
      expect(concatChunks(harness.responder.seenFileRawChunks)).toEqual(whitelistBytes);
      expect(harness.state().fileService).toMatchObject({
        lastFileType: EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
        lastFileName: 'user/notify_whitelist.json',
        lastSize: whitelistBytes.length,
        lastRsp: EfsTransmitProto.Rsp.SUCCESS,
        whitelistCrc: crc,
        whitelistStatus: NotificationProto.WhitelistCheck.SUCCESS,
        uploadProgress: 100,
        lastError: null,
      });
      expect(harness.state().fileService.status).toContain('Transfer complete');
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: true,
        message: 'Notification settings sent',
      });
      const labels = harness.snapshot().logs.map((entry) => entry.label);
      expect(labels).toEqual(expect.arrayContaining([
        'EFS_START',
        'EFS_COMPLETE',
        'NOTIFICATION_CTRL_SENT',
        'WHITELIST_CTRL_SENT',
        'WHITELIST_CHECK_SENT',
      ]));
    } finally {
      await harness.dispose();
    }
  });

  it('resends whitelist once when glasses report FILE_INEXIST or FAIL', async () => {
    const harness = createHarness({
      firmware: {
        notificationCheckStatus: NotificationProto.WhitelistCheck.FILE_INEXIST,
      },
    });
    try {
      await harness.feature.actions.g2PushNotificationSettings(true);
      expect(harness.responder.seenFileCommands).toHaveLength(6);
      const labels = harness.snapshot().logs.map((entry) => entry.label);
      expect(labels).toContain('WHITELIST_MISMATCH');
      expect(labels).toContain('WHITELIST_RESEND');
      expect(harness.state().fileService.whitelistStatus).toBe(
        NotificationProto.WhitelistCheck.FILE_INEXIST,
      );
    } finally {
      await harness.dispose();
    }
  });

  it('manages whitelist apps, disabled flag, limits, and reset', async () => {
    const harness = createHarness();
    try {
      const { actions, core } = harness.feature;
      await actions.g2AddWhitelistApp('   ', 'Blank');
      expect(harness.state().whitelistApps).toHaveLength(6);
      expect(harness.state().feedback).toMatchObject({ area: 'notifications', ok: false });

      await actions.g2AddWhitelistApp('com.example.new', 'Example');
      await settle(40);
      expect(harness.state().whitelistApps.some((app) => app.id === 'com.example.new')).toBe(true);
      expect(actions.g2WhitelistApps().some((app) => app.id === 'com.example.new')).toBe(true);
      expect(harness.responder.seenFileRawChunks.length).toBeGreaterThan(0);
      const firstUpload = decodeUtf8(concatChunks(harness.responder.seenFileRawChunks));
      expect(firstUpload).toContain('com.example.new');

      await actions.g2AddWhitelistApp('com.example.new', 'Duplicate');
      expect(
        harness.state().whitelistApps.filter((app) => app.id === 'com.example.new'),
      ).toHaveLength(1);

      await actions.g2RemoveWhitelistApp('com.example.new');
      await settle(40);
      expect(harness.state().whitelistApps.some((app) => app.id === 'com.example.new')).toBe(false);

      await actions.g2SetWhitelistDisabled(true);
      expect(harness.state().fileService.whitelistDisabled).toBe(true);
      const lastPacket = harness.responder.seenNotificationPackets[
        harness.responder.seenNotificationPackets.length - 1
      ];
      expect(lastPacket?.whitelistCtrlDisable).toBe(1);
      await settle(40);

      await actions.g2ResetWhitelistApps();
      await settle(40);
      expect(harness.state().whitelistApps).toEqual(NotificationFileJson.defaultApps());

      core.update((state) => ({
        ...state,
        whitelistApps: Array.from({ length: 60 }, (_, index) => ({
          id: `com.app.${index}`,
          name: `App ${index}`,
        })),
      }));
      const before = harness.responder.seenFileCommands.length;
      await actions.g2AddWhitelistApp('com.overflow', 'Overflow');
      expect(harness.state().whitelistApps).toHaveLength(60);
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: false,
        message: expect.stringContaining('60'),
      });
      expect(harness.responder.seenFileCommands.length).toBe(before);
    } finally {
      await harness.dispose();
    }
  });
});

describe('sample and captured notification lifecycle', () => {
  it('sends a sample through the official notification JSON file lifecycle', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.sendSampleNotification(
        'Test App',
        'Hello',
        'Subtitle',
        'Line one\nLine two',
      );
      expect(harness.state().recentNotifications).toHaveLength(1);
      const recent = harness.state().recentNotifications[0];
      expect(recent).toMatchObject({
        id: 2,
        appName: 'Test App',
        title: 'Hello',
        message: 'Line one\nLine two',
      });
      expect(harness.responder.seenFileCommands).toHaveLength(3);
      expect(harness.responder.seenFileCommands[0]?.[0]).toBe(0);
      const raw = concatChunks(harness.responder.seenFileRawChunks);
      const jsonText = decodeUtf8(raw);
      const parsed = JSON.parse(jsonText) as {
        android_notification: Record<string, unknown>;
      };
      expect(parsed.android_notification).toMatchObject({
        msg_id: 2,
        action: 0,
        app_identifier: 'com.oddrealities.example.sample',
        title: 'Hello',
        subtitle: 'Subtitle',
        message: 'Line one|Line two',
        time_s: Math.floor(FIXED_EPOCH_MS / 1000),
        display_name: 'Test App',
      });
      expect(parsed.android_notification.date).toMatch(/^\d{8}T\d{6}$/);
      expect(
        bytesEqual(
          harness.responder.seenFileCommands[0] ?? new Uint8Array(),
          EfsTransmitProto.buildStartPayload(
            EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION,
            raw,
            'user/notify_whitelist.json',
          ),
        ),
      ).toBe(true);
      expect(harness.state().fileService.status).toContain('Transfer complete');
      expect(harness.state().fileService.lastFileType).toBe(
        EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION,
      );
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: true,
        message: 'Notification sent',
      });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'NOTIFICATION_FILE_SENT')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('rejects blank samples and handles invalid session clock without fallback clock', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.sendSampleNotification('App', '  ', '', '  ');
      expect(harness.state().recentNotifications).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: false,
        message: expect.stringContaining('enter a title and message'),
      });
      const originalNow = harness.host.clock.date.now;
      Object.defineProperty(harness.host.clock.date, 'now', {
        value: () => new Date(Number.NaN),
        configurable: true,
      });
      try {
        await harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      } finally {
        Object.defineProperty(harness.host.clock.date, 'now', {
          value: originalNow,
          configurable: true,
        });
      }
      expect(harness.state().recentNotifications).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({
        area: 'notifications',
        ok: false,
        message: expect.stringContaining('invalid date'),
      });
      expect(harness.responder.seenFileCommands).toHaveLength(0);
    } finally {
      await harness.dispose();
    }
  });

  it('processes captured queue in order, deduplicates, updates changed content, and dismisses removals', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.load();
      await harness.feature.actions.updateNotificationPrefs({
        forwardIncoming: true,
        autoDisplay: false,
      });
      await settle(40);
      expect(notifications.captureEnabled).toBe(true);
      const sendBase = {
        packageName: 'com.kakao.talk',
        appName: 'KakaoTalk',
        subtitle: '',
        timeMs: FIXED_EPOCH_MS,
      };
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k1',
        title: 'Alex',
        message: 'first',
      });
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k1',
        title: 'Alex',
        message: 'first',
      });
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k1',
        title: 'Alex',
        message: 'second',
      });
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k2',
        packageName: 'com.google.android.gm',
        appName: 'Gmail',
        title: 'Mail',
        message: 'hi',
      });
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k3',
        packageName: 'android',
        appName: 'Android',
        title: 'Ignored',
        message: 'ignored',
      });
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k4',
        packageName: 'com.oddrealities.example',
        appName: 'Self',
        title: 'Self',
        message: 'self',
      });
      notifications.emit({
        ...sendBase,
        type: 'posted',
        key: 'k5',
        title: '   ',
        message: '   ',
      });
      notifications.emit({
        ...sendBase,
        type: 'removed',
        key: 'k1',
        title: '',
        message: '',
      });
      await waitFor(
        () => harness.state().notificationQueue.pending === 0
          && harness.state().notificationQueue.processed === 8,
      );
      await settle(10);
      expect(harness.state().notificationQueue).toMatchObject({
        pending: 0,
        processed: 8,
        dropped: 0,
        lastCapture: 'removed:k1',
      });
      expect(harness.state().recentNotifications).toHaveLength(1);
      expect(harness.state().recentNotifications[0]).toMatchObject({
        appName: 'Gmail',
        title: 'Mail',
        message: 'hi',
      });
      const labels = harness.snapshot().logs.map((entry) => entry.label);
      expect(labels.filter((label) => label === 'NOTIFICATION_RECORDED')).toHaveLength(3);
      expect(labels).not.toContain('NOTIFICATION_SENT');
      expect(labels).toContain('NOTIFICATION_CLOSED');
      const remainingId = harness.state().recentNotifications[0]?.id ?? -1;
      await harness.feature.actions.dismissNotification(remainingId);
      expect(harness.state().recentNotifications).toHaveLength(0);
      await harness.feature.actions.sendSampleNotification('A', 'T', '', 'M');
      expect(harness.state().recentNotifications).toHaveLength(1);
      await harness.feature.actions.clearRecentNotifications();
      expect(harness.state().recentNotifications).toHaveLength(0);
    } finally {
      await harness.dispose();
    }
  });

  it('bounds the pending queue and reports dropped events', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.load();
      await harness.feature.actions.updateNotificationPrefs({
        forwardIncoming: true,
        autoDisplay: false,
      });
      await settle(40);
      for (let index = 0; index < 66; index += 1) {
        notifications.emit({
          type: 'posted',
          key: `e${index}`,
          packageName: 'com.example.app',
          appName: 'App',
          title: `T${index}`,
          subtitle: '',
          message: `M${index}`,
          timeMs: FIXED_EPOCH_MS + index,
        });
      }
      await waitFor(
        () => harness.state().notificationQueue.pending === 0
          && harness.state().notificationQueue.processed === 65
          && harness.state().notificationQueue.dropped === 1,
      );
      expect(harness.state().notificationQueue.pending).toBe(0);
      expect(harness.state().recentNotifications[0]?.message).toBe('M65');
      expect(harness.state().recentNotifications[11]?.message).toBe('M54');
    } finally {
      await harness.dispose();
    }
  });

  it('skips notifications under DND, and shows local feedback without G2', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.actions.updateNotificationPrefs({
        avoidDisturb: true,
        autoDisplay: false,
      });
      await settle(40);
      notifications.filter = 2;
      await harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      expect(harness.state().recentNotifications).toHaveLength(0);
      expect(harness.state().feedback?.message).toContain('Do not disturb');
      expect(harness.snapshot().logs.some((entry) => entry.label === 'NOTIFICATION_DND_SKIP')).toBe(true);
      notifications.filter = 1;
      await harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      expect(harness.state().recentNotifications).toHaveLength(1);
    } finally {
      await harness.dispose();
    }
  });

  it('auto-adds an unknown app to the whitelist before the notification file', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.load();
      await harness.feature.actions.updateNotificationPrefs({
        forwardIncoming: true,
        autoDisplay: true,
      });
      await settle(40);
      harness.responder.seenFileCommands.length = 0;
      harness.responder.seenFileRawChunks.length = 0;
      const completion = notifications.emit({
        type: 'posted',
        key: 'new-app-1',
        packageName: 'com.example.new',
        appName: 'New App',
        title: 'Hello',
        subtitle: '',
        message: 'World',
        timeMs: FIXED_EPOCH_MS,
      });
      void completion;
      await waitFor(() => harness.state().recentNotifications.length === 1);
      await settle(30);
      expect(harness.state().whitelistApps.some((app) => app.id === 'com.example.new')).toBe(true);
      expect(harness.responder.seenFileCommands).toHaveLength(6);
      const chunks = harness.responder.seenFileRawChunks;
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(decodeUtf8(chunks[0] ?? new Uint8Array())).toContain('com.example.new');
      const notificationJson = decodeUtf8(concatChunks(chunks.slice(1)));
      expect(notificationJson).toContain('"app_identifier":"com.example.new"');
      expect(notificationJson).toContain('"display_name":"New App"');
      expect(harness.snapshot().logs.some((entry) => entry.label === 'WHITELIST_APP_AUTO_ADD')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('refreshes both Renode text containers for consecutive notifications without EFS retries', async () => {
    const harness = createHarness({
      capabilities: { ...ANDROID_CAPABILITIES, backend: 'renode', executesFirmware: true },
    });
    try {
      const write = vi.spyOn(harness.feature.core, 'writeG2');
      for (const name of ['Delivery', 'Calendar', 'Sample \ud14c\uc2a4\ud2b8']) {
        await harness.feature.actions.sendSampleNotification(name, name, '', name === 'Sample \ud14c\uc2a4\ud2b8' ? '\ud14c\uc2a4\ud2b8' : 'Message');
        expect(harness.state().feedback?.message).toBe('Notification sent');
      }
      expect(harness.responder.seenFileCommands).toHaveLength(0);
      const updates = write.mock.calls.filter((call) => call[3].label === 'G2_EVENHUB_TEXT_TX');
      expect(updates).toHaveLength(6);
      expect(decodeUtf8(updates[5]![2])).toContain('Sample \ud14c\uc2a4\ud2b8\n\ud14c\uc2a4\ud2b8');
      expect(decodeUtf8(updates[2]![2])).toContain('Notifications · Calendar');
      expect(decodeUtf8(updates[3]![2])).toContain('Calendar\nMessage');
    } finally {
      await harness.dispose();
    }
  });

  it('reports local-only delivery while Even AI owns the display', async () => {
    const harness = createHarness({ featureOptions: { isEvenAiActive: () => true } });
    try {
      await harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      expect(harness.state().feedback).toMatchObject({ ok: false, message: 'Saved locally. Even AI is active' });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'NOTIFICATION_SENT')).toBe(false);
    } finally {
      await harness.dispose();
    }
  });

  it('closes an overlay dismissed while its write is pending', async () => {
    const harness = createHarness({
      capabilities: { ...ANDROID_CAPABILITIES, backend: 'renode', executesFirmware: true },
    });
    try {
      const send = harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      await harness.feature.actions.dismissNotification(harness.state().recentNotifications[0]!.id);
      await send;
      await settle(40);
      expect(harness.state().evenHub.pageOpen).toBe(false);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'G2_EVENHUB_CLOSE_TX')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('shuts down a page when the first text refresh fails after creation', async () => {
    const harness = createHarness({
      capabilities: { ...ANDROID_CAPABILITIES, backend: 'renode', executesFirmware: true },
    });
    try {
      const core = harness.feature.core;
      const write = core.writeG2.bind(core);
      const spy = vi.spyOn(core, 'writeG2').mockImplementation((...args) => {
        if (args[3].label === 'G2_EVENHUB_TEXT_TX') {
          return Promise.resolve({ ok: false, error: { code: 'write_failed', message: 'failed', retryable: true } });
        }
        return write(...args);
      });
      await harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      await settle(40);
      expect(spy.mock.calls.some((call) => call[3].label === 'G2_EVENHUB_CLOSE_TX')).toBe(true);
      expect(harness.state().evenHub.pageOpen).toBe(false);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'NOTIFICATION_SENT')).toBe(false);
    } finally {
      await harness.dispose();
    }
  });

  it('closes a failed replacement and retries the same external notification', async () => {
    const harness = createHarness({
      capabilities: { ...ANDROID_CAPABILITIES, backend: 'renode', executesFirmware: true },
    });
    try {
      harness.feature.core.update((state) => ({
        ...state, notificationPrefs: { ...state.notificationPrefs, forwardIncoming: true },
      }));
      await harness.feature.actions.sendSampleNotification('App', 'Title', '', 'Message');
      const show = vi.spyOn(harness.feature.console, 'showTextPage').mockResolvedValueOnce(false);
      const forward = () => harness.feature.notifications.forwardAndroidNotification(
        'retry', 'com.example.app', 'App', 'New', '', 'Retry me', FIXED_EPOCH_MS,
      );
      await forward();
      await settle(40);
      expect(harness.state().evenHub.pageOpen).toBe(false);
      await forward();
      expect(show).toHaveBeenCalledTimes(2);
      expect(harness.state().evenHub.pageOpen).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('falls back to EvenHub overlay when whitelist limit blocks notification file send', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.load();
      await harness.feature.actions.updateNotificationPrefs({
        forwardIncoming: true,
        autoDisplay: true,
      });
      await settle(40);
      harness.feature.core.update((state) => ({
        ...state,
        whitelistApps: Array.from({ length: 60 }, (_, index) => ({
          id: `com.full.${index}`,
          name: `Full ${index}`,
        })),
      }));
      harness.responder.seenFileCommands.length = 0;
      notifications.emit({
        type: 'posted',
        key: 'overflow-app',
        packageName: 'com.overflow.app',
        appName: 'Overflow',
        title: 'Title',
        subtitle: '',
        message: 'Message',
        timeMs: FIXED_EPOCH_MS,
      });
      await waitFor(() => harness.state().recentNotifications.length === 1);
      await settle(40);
      expect(harness.responder.seenFileCommands).toHaveLength(0);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'WHITELIST_LIMIT')).toBe(true);
      expect(
        harness.snapshot().logs.some((entry) => entry.label === 'NOTIFICATION_FILE_FALLBACK'),
      ).toBe(true);
      expect(harness.state().evenHub.pageOpen).toBe(true);
    } finally {
      await harness.dispose();
    }
  });
});

describe('EFS upload lifecycle, retries, failures, and cancellation', () => {
  it('records exact start/header/check bytes and chunk data for an explicit path', async () => {
    const harness = createHarness();
    try {
      const data = encodeUtf8('hello');
      const ok = await harness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        data,
        'custom/path.bin',
      );
      expect(ok).toBe(true);
      const commands = harness.responder.seenFileCommands;
      expect(commands).toHaveLength(3);
      expect(
        bytesEqual(
          commands[0] ?? new Uint8Array(),
          EfsTransmitProto.buildStartPayload(
            EfsTransmitProto.FileType.OTHER_FILE,
            data,
            'custom/path.bin',
          ),
        ),
      ).toBe(true);
      expect(Array.from(commands[1] ?? [])).toEqual([1]);
      expect(Array.from(commands[2] ?? [])).toEqual([2]);
      expect(concatChunks(harness.responder.seenFileRawChunks)).toEqual(data);
      expect(harness.state().fileService).toMatchObject({
        status: 'Transfer complete (custom/path.bin)',
        lastFileType: EfsTransmitProto.FileType.OTHER_FILE,
        lastFileName: 'custom/path.bin',
        lastSize: 5,
        lastRsp: 0,
        uploadProgress: 100,
        lastError: null,
      });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'EFS_COMPLETE')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('retries a failed start or check step and succeeds within retry budget', async () => {
    const startHarness = createHarness({ firmware: { fileFailStartTimes: 1 } });
    try {
      const ok = await startHarness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('retry-start'),
        null,
      );
      expect(ok).toBe(true);
      expect(startHarness.responder.seenFileCommands.map((command) => command[0])).toEqual([
        0, 0, 1, 2,
      ]);
      expect(startHarness.snapshot().logs.some((entry) => entry.label === 'EFS_STEP_REJECTED')).toBe(true);
      expect(startHarness.state().fileService.lastRsp).toBe(EfsTransmitProto.Rsp.SUCCESS);
      expect(startHarness.state().fileService.lastError).toBeNull();
    } finally {
      await startHarness.dispose();
    }

    const checkHarness = createHarness({ firmware: { fileFailCheckTimes: 1 } });
    try {
      const ok = await checkHarness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('retry-check'),
        null,
      );
      expect(ok).toBe(true);
      expect(checkHarness.responder.seenFileCommands.map((command) => command[0])).toEqual([
        0, 1, 2, 2,
      ]);
    } finally {
      await checkHarness.dispose();
    }
  });

  it('aborts after exhausted START/RESULT_CHECK retries or an unanswered chunk with explicit status', async () => {
    const startHarness = createHarness({
      firmware: { fileFailStartTimes: 2 },
      featureOptions: { fileRetries: 2 },
    });
    try {
      const ok = await startHarness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('fail-start'),
        null,
      );
      expect(ok).toBe(false);
      expect(startHarness.responder.seenFileCommands).toHaveLength(2);
      expect(startHarness.state().fileService).toMatchObject({
        status: 'START failed',
        lastError: 'File START failed',
      });
      expect(startHarness.snapshot().logs.some((entry) => entry.label === 'EFS_START_FAILED')).toBe(true);
    } finally {
      await startHarness.dispose();
    }

    const silentHarness = createHarness({
      firmware: { fileDataSilent: true },
      featureOptions: { fileTimeoutMs: 20 },
    });
    try {
      const ok = await silentHarness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('no-data-answer'),
        null,
      );
      expect(ok).toBe(false);
      expect(silentHarness.responder.seenFileCommands.map((command) => command[0])).toEqual([0, 1]);
      expect(silentHarness.state().fileService).toMatchObject({
        status: 'Data transfer failed',
        lastError: 'C5 data transfer failed',
      });
    } finally {
      await silentHarness.dispose();
    }

    const checkHarness = createHarness({
      firmware: { fileFailCheckTimes: 2 },
      featureOptions: { fileRetries: 2 },
    });
    try {
      const ok = await checkHarness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('fail-check'),
        null,
      );
      expect(ok).toBe(false);
      expect(checkHarness.state().fileService).toMatchObject({
        status: 'RESULT_CHECK failed',
        lastError: 'File result check failed',
      });
      expect(checkHarness.snapshot().logs.some((entry) => entry.label === 'EFS_CHECK_FAILED')).toBe(true);
    } finally {
      await checkHarness.dispose();
    }
  });

  it('aborts multi-chunk data transfer on a C5 failure response', async () => {
    const harness = createHarness({ firmware: { fileDataFailNext: true } });
    try {
      const data = new Uint8Array(EfsTransmitProto.SEND_CHUNK_SIZE + 10).fill(0x41);
      const ok = await harness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        data,
        null,
      );
      expect(ok).toBe(false);
      expect(harness.responder.seenFileCommands.map((command) => command[0])).toEqual([0, 1]);
      expect(harness.responder.seenFileRawChunks).toHaveLength(1);
      expect(harness.state().fileService).toMatchObject({
        status: 'Data transfer failed',
        lastError: 'File data response DATA_CRC_ERR',
      });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'EFS_DATA_FAILED')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('cancels pending EFS waiters on reset without late completion', async () => {
    const harness = createHarness({
      firmware: { suppressFileResponses: true },
      featureOptions: { fileTimeoutMs: 5000, fileRetries: 1 },
    });
    try {
      const upload = harness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('cancel-me'),
        null,
      );
      await waitFor(() => harness.responder.seenFileCommands.length > 0);
      harness.feature.reset();
      await expect(upload).resolves.toBe(false);
      expect(harness.state().fileService.status).not.toContain('Transfer complete');
    } finally {
      await harness.dispose();
    }
  });
});

describe('notification lifecycle across G2 loss, EFS completion, capture delivery, and replies', () => {
  function captured(
    sequence: number,
    type: 'posted' | 'removed',
    key: string,
    message: string,
  ): CapturedNotificationInput {
    return {
      type,
      sequence,
      key,
      packageName: 'com.kakao.talk',
      appName: 'KakaoTalk',
      title: 'Alex',
      subtitle: '',
      message,
      timeMs: FIXED_EPOCH_MS + sequence,
    };
  }

  it('drops the overlay timer when the G2 link dies, so no close is written later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.load();
      await harness.feature.actions.updateNotificationPrefs({ forwardIncoming: true, autoDisplay: true });
      harness.feature.core.update((state) => ({
        ...state,
        whitelistApps: Array.from({ length: 60 }, (_, index) => ({ id: `com.full.${index}`, name: `Full ${index}` })),
      }));
      notifications.emit({
        type: 'posted',
        key: 'overflow-app',
        packageName: 'com.overflow.app',
        appName: 'Overflow',
        title: 'Title',
        subtitle: '',
        message: 'Message',
        timeMs: FIXED_EPOCH_MS,
      });
      for (let round = 0; round < 50 && !harness.state().evenHub.pageOpen; round += 1) {
        await vi.advanceTimersByTimeAsync(5);
      }
      expect(harness.state().evenHub.pageOpen).toBe(true);

      harness.feature.cancelWaitersForRole('g2_r', 'disconnected', 'g2_r disconnected');
      expect(harness.state().evenHub.pageOpen).toBe(false);
      await vi.advanceTimersByTimeAsync(30_000);

      const labels = harness.snapshot().logs.map((entry) => entry.label);
      expect(labels).not.toContain('G2_EVENHUB_CLOSE_TX');
    } finally {
      vi.useRealTimers();
      await harness.dispose();
    }
  });

  it('fails an upload when a C5 data error lands while RESULT_CHECK is in flight', async () => {
    const harness = createHarness();
    try {
      const respond = harness.g2Connection.onG2Message;
      harness.g2Connection.onG2Message = (message, connection) => {
        if (
          message.serviceId === G2Sid.UX_EVEN_FILE_CMD
          && message.payload[0] === EfsTransmitProto.SendCid.SEND_RESULT_CHECK
        ) {
          connection.emitG2(G2Sid.UX_EVEN_FILE_RAW, Uint8Array.of(1, 2));
        }
        respond?.(message, connection);
      };
      const ok = await harness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('late crc error'),
        null,
      );
      expect(ok).toBe(false);
      expect(harness.state().fileService).toMatchObject({
        status: 'Data transfer failed',
        lastError: 'File data response DATA_CRC_ERR',
      });
    } finally {
      await harness.dispose();
    }
  });

  it('does not pin a C5 error that arrives after a transfer onto that transfer', async () => {
    const harness = createHarness();
    try {
      const ok = await harness.feature.notifications.uploadFile(
        EfsTransmitProto.FileType.OTHER_FILE,
        encodeUtf8('done'),
        null,
      );
      expect(ok).toBe(true);
      harness.g2Connection.emitG2(G2Sid.UX_EVEN_FILE_RAW, Uint8Array.of(1, 2));
      expect(harness.state().fileService.status).toContain('Transfer complete');
      expect(harness.state().fileService.lastError).toBeNull();
    } finally {
      await harness.dispose();
    }
  });

  it('delivers drained and live captures once each, in native sequence order', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.actions.updateNotificationPrefs({ forwardIncoming: true, autoDisplay: false });
      await settle(40);

      notifications.emitCaptured(captured(1, 'posted', 'k0', 'already live'));
      let openGate: () => void = () => {};
      notifications.drainGate = new Promise<void>((resolve) => {
        openGate = resolve;
      });
      notifications.events = [
        captured(1, 'posted', 'k0', 'already live'),
        captured(2, 'posted', 'k1', 'original'),
      ];
      const loading = harness.feature.load();
      await settle(10);
      notifications.emitCaptured(captured(3, 'posted', 'k1', 'edited'));
      openGate();
      await loading;

      await waitFor(() => harness.state().notificationQueue.pending === 0
        && harness.state().notificationQueue.processed === 3);
      await settle(10);
      expect(harness.state().notificationQueue.processed).toBe(3);
      const k1 = harness.state().recentNotifications.find((entry) => entry.message !== 'already live');
      expect(k1?.message).toBe('edited');
    } finally {
      await harness.dispose();
    }
  });

  it('keeps queued captures when a live one arrives before the first drain', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    try {
      await harness.feature.actions.updateNotificationPrefs({ forwardIncoming: true, autoDisplay: false });
      notifications.events = [
        captured(1, 'posted', 'k1', 'queued one'),
        captured(2, 'posted', 'k2', 'queued two'),
      ];
      notifications.emitCaptured(captured(3, 'posted', 'k3', 'live before load'));
      await settle(10);
      await harness.feature.load();

      await waitFor(() => harness.state().notificationQueue.processed === 3);
      expect(harness.state().recentNotifications.map((entry) => entry.message).sort())
        .toEqual(['live before load', 'queued one', 'queued two']);
    } finally {
      await harness.dispose();
    }
  });

  it('does not deliver a capture again to a Tools owner recreated after it was delivered live', async () => {
    const notifications = new FakeNotificationCapability();
    const first = createHarness({ notifications });
    try {
      await first.feature.actions.updateNotificationPrefs({ forwardIncoming: true, autoDisplay: false });
      await first.feature.load();
      notifications.emitCaptured(captured(1, 'posted', 'k0', 'delivered live'));
      await waitFor(() => first.state().notificationQueue.processed === 1);
    } finally {
      await first.dispose();
    }

    const second = createHarness({ notifications });
    try {
      await second.feature.actions.updateNotificationPrefs({ forwardIncoming: true, autoDisplay: false });
      await second.feature.load();
      notifications.emitCaptured(captured(2, 'posted', 'k1', 'new'));
      await waitFor(() => second.state().notificationQueue.processed >= 1);
      await settle(20);

      expect(second.state().notificationQueue.processed).toBe(1);
      expect(second.state().recentNotifications.map((entry) => entry.message)).toEqual(['new']);
    } finally {
      await second.dispose();
    }
  });

  it('leaves capture off when the feature is disposed while load is draining', async () => {
    const notifications = new FakeNotificationCapability();
    const harness = createHarness({ notifications });
    await harness.feature.actions.updateNotificationPrefs({ enabled: true, forwardIncoming: true });
    await settle(10);
    let openGate: () => void = () => {};
    notifications.drainGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const loading = harness.feature.load();
    await settle(10);
    await harness.dispose();
    expect(notifications.captureEnabled).toBe(false);
    openGate();
    await loading;
    await settle(10);
    expect(notifications.captureEnabled).toBe(false);
  });

  it('rejects a notification reply with the wrong magic or a nonzero error code', async () => {
    const wrongMagic = createHarness();
    try {
      wrongMagic.g2Connection.onG2Message = (message, connection) => {
        if (message.serviceId !== G2Sid.UI_NOTIFICATION) return;
        const request = NotificationProto.parsePacket(message.payload);
        connection.emitG2(G2Sid.UI_NOTIFICATION, NotificationProto.commResponse((request.magic + 40) & 0xff, request.cmd, 0));
      };
      await wrongMagic.feature.actions.g2SetWhitelistDisabled(true);
      expect(wrongMagic.snapshot().logs.find((entry) => entry.label === 'WHITELIST_CTRL_FAILED')?.summary)
        .toContain('timeout');
    } finally {
      await wrongMagic.dispose();
    }

    const errored = createHarness();
    try {
      errored.g2Connection.onG2Message = (message, connection) => {
        if (message.serviceId !== G2Sid.UI_NOTIFICATION) return;
        const request = NotificationProto.parsePacket(message.payload);
        connection.emitG2(G2Sid.UI_NOTIFICATION, NotificationProto.commResponse(request.magic, request.cmd, 5));
      };
      await errored.feature.actions.g2SetWhitelistDisabled(true);
      expect(errored.snapshot().logs.find((entry) => entry.label === 'WHITELIST_CTRL_FAILED')?.summary)
        .toContain('g2_notification_rejected');
      expect(errored.state().feedback).toMatchObject({ area: 'notifications', ok: false });
    } finally {
      await errored.dispose();
    }

    const otherKind = createHarness();
    try {
      otherKind.g2Connection.onG2Message = (message, connection) => {
        if (message.serviceId !== G2Sid.UI_NOTIFICATION) return;
        const request = NotificationProto.parsePacket(message.payload);
        connection.emitG2(
          G2Sid.UI_NOTIFICATION,
          G2Package.build(NotificationProto.Cmd.WHITELIST_CHK, request.magic, 7, new Uint8Array(0)),
        );
      };
      await otherKind.feature.actions.g2SetWhitelistDisabled(true);
      expect(otherKind.snapshot().logs.some((entry) => entry.label === 'WHITELIST_CTRL_SENT')).toBe(false);
    } finally {
      await otherKind.dispose();
    }
  });

  it('keeps an in-flight notification command magic reserved until it settles', async () => {
    const harness = createHarness();
    try {
      let magic = 0;
      let drawn: number[] = [];
      harness.g2Connection.onG2Message = (message) => {
        if (message.serviceId === G2Sid.UI_NOTIFICATION && magic === 0) {
          magic = NotificationProto.parsePacket(message.payload).magic;
          drawn = drawAcrossWraparound(harness.g2Link);
        }
        harness.responder.handleMessage(message);
      };

      await harness.feature.actions.g2SetWhitelistDisabled(true);

      expect(magic).toBeGreaterThan(0);
      expect(drawn).not.toContain(magic);
      expect(drawAcrossWraparound(harness.g2Link)).toContain(magic);
    } finally {
      await harness.dispose();
    }
  });

  it('fails a notification command without sending it when every magic is in flight', async () => {
    const harness = createHarness();
    try {
      const sent: number[] = [];
      harness.g2Connection.onG2Message = (message) => {
        sent.push(message.serviceId);
      };
      const release = holdEveryMagic(harness.g2Link);
      await harness.feature.actions.g2SetWhitelistDisabled(true);
      await release();

      expect(sent).not.toContain(G2Sid.UI_NOTIFICATION);
      expect(harness.snapshot().logs.find((entry) => entry.label === 'WHITELIST_CTRL_FAILED')?.summary)
        .toContain('g2_magic_exhausted');
      expect(harness.state().feedback).toMatchObject({ area: 'notifications', ok: false });
    } finally {
      await harness.dispose();
    }
  });

  it('fails a notification command at once when its reply carries a nonzero outer result code', async () => {
    const harness = createHarness({ featureOptions: { notificationTimeoutMs: 60_000 } });
    try {
      harness.g2Connection.g2ResultCode = 9;
      await harness.feature.actions.g2SetWhitelistDisabled(true);
      expect(harness.snapshot().logs.find((entry) => entry.label === 'WHITELIST_CTRL_FAILED')?.summary)
        .toContain('g2_result_code');
    } finally {
      await harness.dispose();
    }
  });
});
