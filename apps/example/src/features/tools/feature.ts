import { G2Sid } from '@hyperlapse122/odd-realities-protocol';

import {
  type G2FeatureMessage,
  type G2FeatureOwner,
  type R1FeatureMessage,
  type R1FeatureOwner,
  type CompanionSnapshot,
  type ActiveRole,
} from '@hyperlapse122/odd-realities-react-native/session';
import type {
  ConsolePresenter,
  ConsoleScreenActions,
  SettingsPresenter,
  SettingsScreenActions,
  ToolsPresenter,
  ToolsScreenActions,
  ToolsSettingsActions,
  ToolsSettingsPresenters,
} from './contract';
import { AdbBridgeController } from './adb-bridge-controller';
import { FeatureCore, type FeatureCoreOptions } from './core';
import { ConsoleController } from './console-controller';
import { NotificationsController } from './notifications-controller';
import { SettingsController } from './settings-controller';
import { ToolsController } from './tools-controller';
import { createToolsSettingsPresenter } from './presenter';

/**
 * Feature owner for Tools, Settings, and Console.
 *
 * The owner consumes the shared SessionHost, G2Link and R1Link through
 * narrow injected ports. Screens receive explicit presenter objects and this
 * owner's action surface; they never access session internals directly.
 */
export class ToolsSettingsFeature implements G2FeatureOwner, R1FeatureOwner {
  readonly core: FeatureCore;
  readonly console: ConsoleController;
  readonly settings: SettingsController;
  readonly notifications: NotificationsController;
  readonly tools: ToolsController;
  readonly bridge: AdbBridgeController;
  readonly actions: ToolsSettingsActions;

  constructor(options: FeatureCoreOptions) {
    this.core = new FeatureCore(options);
    this.console = new ConsoleController(this.core);
    this.settings = new SettingsController(this.core);
    this.notifications = new NotificationsController(this.core, this.console);
    this.tools = new ToolsController(this.core, this.console);
    this.bridge = new AdbBridgeController(this.core);

    const toolsActions: ToolsScreenActions = {
      refreshNotificationAccess: () => this.notifications.refreshNotificationAccess(),
      openNotificationAccessSettings: () => this.notifications.openNotificationAccessSettings(),
      requestNotificationPermission: () => this.notifications.requestNotificationPermission(),
      updateNotificationPrefs: (patch) => this.notifications.updateNotificationPrefs(patch),
      sendSampleNotification: (appName, title, subtitle, message) =>
        this.notifications.sendSampleNotification(appName, title, subtitle, message),
      dismissNotification: (id) => this.notifications.dismissNotification(id),
      clearRecentNotifications: () => this.notifications.clearRecentNotifications(),
      g2WhitelistApps: () => this.notifications.g2WhitelistApps(),
      g2AddWhitelistApp: (appId, appName) =>
        this.notifications.g2AddWhitelistApp(appId, appName),
      g2RemoveWhitelistApp: (appId) => this.notifications.g2RemoveWhitelistApp(appId),
      g2ResetWhitelistApps: () => this.notifications.g2ResetWhitelistApps(),
      g2SetWhitelistDisabled: (disabled) => this.notifications.g2SetWhitelistDisabled(disabled),
      g2PushNotificationSettings: (forceWhitelist) =>
        this.notifications.g2PushNotificationSettings(forceWhitelist),
      isNotificationListenerEnabled: () => this.notifications.isNotificationListenerEnabled(),
      mockTranslate: (input, target) => this.tools.mockTranslate(input, target),
      mockAddNote: (title, body) => this.tools.mockAddNote(title, body),
      mockDeleteNote: (id) => this.tools.mockDeleteNote(id),
      mockShowNote: (id) => this.tools.mockShowNote(id),
      mockAddQuickItem: (text) => this.tools.mockAddQuickItem(text),
      mockToggleQuickItem: (id) => this.tools.mockToggleQuickItem(id),
      mockShowQuicklist: () => this.tools.mockShowQuicklist(),
      mockRefreshBriefing: () => this.tools.mockRefreshBriefing(),
      mockShowBriefing: () => this.tools.mockShowBriefing(),
      setWeather: (weather) => this.tools.setWeather(weather),
      addCalendarEvent: (event) => this.tools.addCalendarEvent(event),
      removeCalendarEvent: (index) => this.tools.removeCalendarEvent(index),
      sendTextToGlasses: (title, body) => this.tools.sendTextToGlasses(title, body),
      startBleBridge: () => this.bridge.start(),
      stopBleBridge: () => this.bridge.stop(),
      startOfflinePairing: () => this.tools.startOfflinePairing(),
      cancelOfflinePairing: () => this.tools.cancelOfflinePairing(),
      g2SendRingInfo: () => this.tools.g2SendRingInfo(),
      g2UnpairRing: () => this.tools.g2UnpairRing(),
      ringUnpair: () => this.tools.ringUnpair(),
      g2RestoreFactory: () => this.settings.g2RestoreFactory(),
      g2UnpairGlasses: () => this.tools.g2UnpairGlasses(),
      g2QuickRestart: () => this.settings.g2QuickRestart(),
      g2RetryAuth: () => this.tools.g2RetryAuth(),
      disconnectG2: () => this.tools.disconnectG2(),
      disconnectR1: () => this.tools.disconnectR1(),
      g2RefreshConfig: () => this.settings.g2RefreshConfig(),
      ringBindToGlasses: () => this.console.ringBindToGlasses().then(() => undefined),
      g2EvenHubClose: () => this.console.g2EvenHubClose(),
      showSampleImage: () => this.console.showSampleImage(),
      rebuildImage: () => this.console.rebuildImage(),
    };

    const settingsActions: SettingsScreenActions = {
      g2SetBrightness: (level, auto) => this.settings.g2SetBrightness(level, auto),
      g2SetAutoBrightness: (auto) => this.settings.g2SetAutoBrightness(auto),
      g2SetSilentMode: (on) => this.settings.g2SetSilentMode(on),
      g2SetWearDetection: (on) => this.settings.g2SetWearDetection(on),
      g2SetHeadUp: (switchValue, angle) => this.settings.g2SetHeadUp(switchValue, angle),
      g2SetHeadUpCalibration: (switchValue, calibration) =>
        this.settings.g2SetHeadUpCalibration(switchValue, calibration),
      g2SetXCoordinate: (level) => this.settings.g2SetXCoordinate(level),
      g2SetYCoordinate: (level) => this.settings.g2SetYCoordinate(level),
      g2SetAppPage: (page) => this.settings.g2SetAppPage(page),
      g2SetShortcutGlasses: (application) => this.settings.g2SetShortcutGlasses(application),
      g2SetShortcutRing: (application, displayOffEnable) =>
        this.settings.g2SetShortcutRing(application, displayOffEnable),
      g2SetDominantHand: (hand) => this.settings.g2SetDominantHand(hand),
      g2SetUniverse: (unitFormat, distanceUnit, timeFormat, dateFormat, temperatureUnit) =>
        this.settings.g2SetUniverse(unitFormat, distanceUnit, timeFormat, dateFormat, temperatureUnit),
      g2SetLanguageIndex: (index) => this.settings.g2SetLanguageIndex(index),
      g2SetDashboardAutoClose: (value) => this.settings.g2SetDashboardAutoClose(value),
      g2QuickRestart: () => this.settings.g2QuickRestart(),
      g2RestoreFactory: () => this.settings.g2RestoreFactory(),
      g2UnpairGlasses: () => this.tools.g2UnpairGlasses(),
      g2RefreshConfig: () => this.settings.g2RefreshConfig(),
      g2SendRingInfo: () => this.tools.g2SendRingInfo(),
      ringUnpair: () => this.tools.ringUnpair(),
    };

    const consoleActions: ConsoleScreenActions = {
      g2EvenHubShow: (title, body) => this.console.g2EvenHubShow(title, body),
      g2EvenHubUpdate: (body) => this.console.g2EvenHubUpdate(body),
      g2EvenHubClose: () => this.console.g2EvenHubClose(),
      g2SendRaw: (hexText) => this.console.g2SendRaw(hexText),
      ringSendRaw: (hexText) => this.console.ringSendRaw(hexText),
      refreshConsoleConfig: () => this.settings.g2RefreshConfig('console'),
      g2SendHeartbeatNow: () => this.console.g2SendHeartbeatNow(),
      ringTimeSync: () => this.console.ringTimeSync(),
      ringReadConfig: () => this.console.ringReadConfig(),
      ringStartHrv: () => this.console.ringStartHrv(),
      ringBindToGlasses: () => this.console.ringBindToGlasses().then(() => undefined),
      clearLogs: () => this.console.clearLogs(),
      showSampleImage: () => this.console.showSampleImage(),
      rebuildImage: () => this.console.rebuildImage(),
    };

    this.actions = { ...toolsActions, ...settingsActions, ...consoleActions };
  }

  presenters(snapshot: CompanionSnapshot = this.core.getSnapshot()): ToolsSettingsPresenters {
    return createToolsSettingsPresenter(snapshot);
  }

  presentTools(snapshot: CompanionSnapshot = this.core.getSnapshot()): ToolsPresenter {
    return this.presenters(snapshot).tools;
  }

  presentSettings(snapshot: CompanionSnapshot = this.core.getSnapshot()): SettingsPresenter {
    return this.presenters(snapshot).settings;
  }

  presentConsole(snapshot: CompanionSnapshot = this.core.getSnapshot()): ConsolePresenter {
    return this.presenters(snapshot).console;
  }

  async load(): Promise<void> {
    await this.core.loadStorage();
    await this.notifications.load();
  }

  reset(): void {
    this.core.reset();
  }

  async dispose(): Promise<void> {
    await this.core.disposeAll();
  }

  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    this.core.cancelRole(role, code, message);
  }

  cancelAllWaiters(code: string, message: string): void {
    this.core.cancelAll(code, message);
  }

  handleG2Message(input: G2FeatureMessage): void {
    if (input.role !== 'g2_r') return;
    const { epoch, generation, link, message } = input;
    const current = this.core.host.isCurrentLink(
      input.role,
      epoch,
      generation,
      link.connection,
    );
    const payload = message.payload;
    switch (message.serviceId) {
      case G2Sid.UI_EVENHUB:
        this.console.handleG2EvenHub(epoch, generation, payload, current);
        return;
      case G2Sid.UI_SETTING:
        this.settings.handleG2SettingMessage(epoch, generation, payload, current);
        return;
      case G2Sid.SERVICE_MODULE_CONFIGURE:
        this.settings.handleG2ModuleConfig(epoch, generation, payload, current);
        return;
      case G2Sid.UI_NOTIFICATION:
        this.notifications.handleG2NotificationMessage(epoch, generation, payload, current);
        return;
      case G2Sid.UX_EVEN_FILE_CMD:
        this.notifications.handleG2FileResponse(epoch, generation, false, payload, current);
        return;
      case G2Sid.UX_EVEN_FILE_EXPORT:
        this.notifications.handleG2FileResponse(epoch, generation, true, payload, current);
        return;
      case G2Sid.UX_EVEN_FILE_RAW:
        this.notifications.handleG2FileRawResponse(epoch, generation, payload, current);
        return;
      default:
        return;
    }
  }

  /**
   * A G2 frame with a nonzero outer result code never reaches handleG2Message.
   * Fail the waiter it answers now instead of letting it time out.
   */
  handleG2Rejected(input: G2FeatureMessage): void {
    if (input.role !== 'g2_r') return;
    const { epoch, generation, link, message } = input;
    if (!this.core.host.isCurrentLink(input.role, epoch, generation, link.connection)) return;
    const text = `G2 svc=0x${message.serviceId.toString(16)} returned result code ${message.resultCode}`;
    const payload = message.payload;
    switch (message.serviceId) {
      case G2Sid.UI_SETTING:
        this.settings.rejectG2Setting(epoch, generation, payload, text);
        return;
      case G2Sid.UI_EVENHUB:
        this.console.rejectG2EvenHub(epoch, generation, payload, text);
        return;
      case G2Sid.UI_NOTIFICATION:
        this.notifications.rejectG2Notification(epoch, generation, payload, text);
        return;
      case G2Sid.UX_EVEN_FILE_CMD:
        this.notifications.rejectG2File(epoch, generation, payload, text);
        return;
      default:
        return;
    }
  }

  handleR1Message(input: R1FeatureMessage): void {
    this.console.handleRingBindingReply(input);
  }
}

export function createToolsSettingsFeature(options: FeatureCoreOptions): ToolsSettingsFeature {
  return new ToolsSettingsFeature(options);
}
