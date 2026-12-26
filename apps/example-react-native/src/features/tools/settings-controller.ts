import {
  matchesSettingEcho,
  parseSettingReply,
  ResponseWaiterSet,
  type ActiveLink,
  bytesToHex,
  errorMessageOf,
  failOutcome,
  okOutcome,
  patchSettings,
  type G2SettingsState,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  G2SettingProto,
  G2Sid,
  InfoFromAppBuilder,
  ModuleConfigProto,
  RingProtocol,
  ShortcutApp,
  type G2SettingEvent,
} from '@hyperlapse122/odd-realities-protocol';

import { dashboardOptions, languageOptions, settingLabel } from './setting-options';
import type { Outcome } from '@hyperlapse122/odd-realities-react-native/transport';
import type { FeatureCore } from './core';
import {
  effectiveSettings,
  G2_CORE_SETTING_KEYS,
  type G2ExtendedSettings,
  type G2FeatureSettings,
} from './types';

const VALID_SHORTCUT_APPS = new Set(ShortcutApp.labels.map(([value]) => value));

const SETTING_ACK = 'ack';
const SETTING_REPORT = 'report';

const CORE_KEYS: ReadonlySet<string> = new Set(G2_CORE_SETTING_KEYS);

type SettingsPatch = Partial<G2ExtendedSettings>;

interface SettingCommand {
  readonly info: Uint8Array;
  readonly summary: string;
  readonly confirmed: SettingsPatch;
}

function splitPatch(patch: SettingsPatch): {
  readonly core: Partial<G2SettingsState>;
  readonly feature: Partial<G2FeatureSettings>;
} {
  const core: Record<string, unknown> = {};
  const feature: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    (CORE_KEYS.has(key) ? core : feature)[key] = value;
  }
  return {
    core: core as Partial<G2SettingsState>,
    feature: feature as Partial<G2FeatureSettings>,
  };
}

function flag(value: number | null): boolean | undefined {
  return value === null ? undefined : value !== 0;
}

function present<T>(input: T | null): T | undefined {
  return input === null ? undefined : input;
}

function reportPatch(report: NonNullable<G2SettingEvent['report']>): SettingsPatch {
  return {
    brightness: present(report.autoBrightnessLevel),
    autoBrightness: flag(report.autoBrightnessSwitch),
    xCoordinate: present(report.xCoordinateLevel),
    yCoordinate: present(report.yCoordinateLevel),
    headUpSwitch: flag(report.headUpSwitch),
    headUpAngle: present(report.headUpAngle),
    headUpCalibrationSwitch: flag(report.headUpAngleCalibration),
    headUpCalibration: present(report.headUpRecalibrationSuccess),
    wearDetection: flag(report.wearDetectionSwitch),
    silentMode: flag(report.silentModeSwitch),
    leftCalibration: present(report.leftCalibration),
    rightCalibration: present(report.rightCalibration),
    unreadMessages: present(report.unreadMessageCount),
    battery: present(report.battery),
    chargingStatus: present(report.chargingStatus),
    charging: flag(report.chargingStatus),
    firmwareLeft: present(report.leftSoftwareVersion),
    firmwareRight: present(report.rightSoftwareVersion),
  };
}

function infoPatch(info: NonNullable<G2SettingEvent['info']>): SettingsPatch {
  return {
    autoBrightness: flag(info.autoAdjust),
    brightness: present(info.brightnessLevel),
    leftCalibration: present(info.leftCalibration),
    rightCalibration: present(info.rightCalibration),
    xCoordinate: present(info.xCoordinate),
    yCoordinate: present(info.yCoordinate),
    headUpSwitch: flag(info.headUpSwitch),
    headUpAngle: present(info.headUpAngle),
    headUpCalibrationSwitch: flag(info.headUpCalibrationSwitch),
    headUpCalibration: present(info.headUpCalibration),
    wearDetection: flag(info.wearDetection),
    silentMode: flag(info.silentMode),
    appPage: present(info.appPage),
    unitFormat: present(info.unitFormat),
    distanceUnit: present(info.distanceUnit),
    timeFormat: present(info.timeFormat),
    dateFormat: present(info.dateFormat),
    temperatureUnit: present(info.temperatureUnit),
    dominantHand: present(info.dominantHand),
    shortcutGlassesApp: present(info.shortcutGlassesApp),
    shortcutRingApp: present(info.shortcutRingApp),
    shortcutRingDisplayOff: present(info.shortcutRingDisplayOff),
  };
}

function requireInt(value: number, label: string, min: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new RangeError(`${label} must be an integer`);
  }
  if (value < min || value > max) {
    throw new RangeError(`${label} must be between ${min} and ${max}`);
  }
  return value;
}

function clampInt(value: number, label: string, min: number, max: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`${label} must be a finite number`);
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export class SettingsController {
  private readonly waiters: ResponseWaiterSet<G2SettingEvent, 'ack' | 'report'>;
  private pendingCount = 0;
  private seededLink: string | null = null;

  constructor(private readonly core: FeatureCore) {
    this.waiters = new ResponseWaiterSet(this.core.host.notificationTimeoutMs);
    this.core.registerHooks({
      cancelRole: (role, code, message) => {
        this.waiters.cancelRole(role, code, message);
        if (role === 'g2_r') this.resetPending();
      },
      cancelAll: (code, message) => {
        this.waiters.cancelAll(code, message);
        this.resetPending();
      },
      onDispose: () => this.waiters.cancelAll('disposed', 'Feature was disposed'),
      onReset: () => {
        this.waiters.cancelAll('reset', 'Feature was reset');
        this.resetPending();
      },
    });
  }

  private view(): G2ExtendedSettings {
    return effectiveSettings(this.core.getSnapshot(), this.core.state.settings);
  }

  /** Stores a confirmed patch: core-owned fields in the session, the rest in Tools. */
  private applyConfirmed(patch: SettingsPatch): void {
    const { core, feature } = splitPatch(patch);
    if (Object.keys(core).length > 0) this.core.host.apply((current) => patchSettings(current, core));
    this.applyFeatureFields(feature);
  }

  private applyFeatureFields(feature: Partial<G2FeatureSettings>): void {
    if (Object.keys(feature).length === 0) return;
    this.core.update((state) => ({ ...state, settings: { ...state.settings, ...feature } }));
  }

  private resetPending(): void {
    this.pendingCount = 0;
    this.core.update((state) => (state.settingsPending ? { ...state, settingsPending: false } : state));
  }

  private adjustPending(delta: number): void {
    this.pendingCount = Math.max(0, this.pendingCount + delta);
    const pending = this.pendingCount > 0;
    this.core.update((state) => (state.settingsPending === pending ? state : { ...state, settingsPending: pending }));
  }

  private waitForAck(record: ActiveLink, magic: number, label: string, expected: NonNullable<G2SettingEvent['info']>) {
    return this.waiters.wait({
      role: record.role,
      epoch: record.epoch,
      generation: record.generation,
      tag: SETTING_ACK,
      timeoutMessage: `Timed out waiting for G2 setting acknowledgement (${label})`,
      cancelMessage: 'G2 setting waiter cancelled',
      matches: (event) => {
        const respond = event.deviceRespond ?? event.appRespond;
        if (respond !== null && respond.packageId === magic) return true;
        return record.connection.capabilities.backend === 'renode' && matchesSettingEcho(event, magic, expected);
      },
    });
  }

  private waitForReport(record: ActiveLink, magic: number) {
    return this.waiters.wait({
      role: record.role,
      epoch: record.epoch,
      generation: record.generation,
      tag: SETTING_REPORT,
      timeoutMessage: `Timed out waiting for G2 setting report (magic ${magic})`,
      cancelMessage: 'G2 setting report waiter cancelled',
      matches: (event) => event.report !== null && event.magic === magic,
    });
  }

  private async sendSettingInfo(
    record: ActiveLink,
    info: Uint8Array,
    label: string,
    summary: string,
  ): Promise<Outcome<G2SettingEvent>> {
    return this.core.g2Link.withMagic(async (magic) => {
      const payload = G2SettingProto.infoPackage(magic, info);
      const expected = G2SettingProto.parse(payload).info;
      if (expected === null) return failOutcome('invalid_setting', 'Missing setting payload');
      const waiter = this.waitForAck(record, magic, label, expected);
      try {
        const write = await this.core.writeG2(record, G2Sid.UI_SETTING, payload, {
          syncBoth: true,
          label,
          summary: `${summary} magic=${magic}`,
        });
        if (!write.ok) return write;
        const outcome = await waiter.promise;
        if (!outcome.ok) return outcome;
        const respond = outcome.value.deviceRespond ?? outcome.value.appRespond;
        if (respond === null && record.connection.capabilities.backend === 'renode' && outcome.value.info !== null) return outcome;
        if (respond === null || respond.receiveFlag !== 0) {
          const flag = respond?.receiveFlag ?? -1;
          return failOutcome(
            'g2_setting_rejected',
            `G2 rejected ${label} (receiveFlag ${flag})`,
            false,
          );
        }
        return outcome;
      } finally {
        waiter.cancel();
      }
    });
  }

  private recordSettingFailure(label: string, code: string, errorMessage: string, area: 'settings' | 'console' = 'settings'): void {
    const message = this.core.host.clean(errorMessage);
    this.core.setFeedback(area, false, `${label}: ${message}`);
    this.core.host.apply((current) => {
      const failed = patchSettings(current, {
        lastAck: { label, ok: false, receiveFlag: null, error: message },
      });
      const logged = this.core.host.withLog(failed, {
        dir: 'SYS',
        tag: 'G2',
        label: 'G2_SETTING_FAILED',
        summary: `${label}: ${code}: ${message}`,
      });
      return this.core.host.withError(logged, 'g2_r', code, message);
    });
  }

  /**
   * Sends one InfoFromApp setting. `prepare` runs inside the queued task so it
   * reads the settings current when the write goes out, not when it was queued.
   */
  private runSetting(label: string, prepare: (settings: G2ExtendedSettings) => SettingCommand): Promise<void> {
    return this.core.enqueueG2(label, 'settings', async (record) => {
      let command: SettingCommand;
      try {
        command = prepare(this.view());
      } catch (error) {
        this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
        return okOutcome(undefined);
      }
      this.adjustPending(1);
      try {
        const outcome = await this.sendSettingInfo(record, command.info, label, command.summary);
        if (!this.core.isCurrent(record)) return okOutcome(undefined);
        if (!outcome.ok) {
          this.recordSettingFailure(label, outcome.error.code, outcome.error.message);
          return okOutcome(undefined);
        }
        this.applyConfirmed({
          ...command.confirmed,
          lastAck: { label, ok: true, receiveFlag: 0, error: null },
        });
        this.core.setFeedback('settings', true, `${label} saved`);
        this.core.logSys('G2', 'G2_SETTING_SAVED', `Settings saved: ${label}`);
        return okOutcome(undefined);
      } finally {
        this.adjustPending(-1);
      }
    }, { internal: true }).then(() => undefined);
  }

  g2SetBrightness(level: number, auto: boolean | null = null): Promise<void> {
    let clamped: number;
    try {
      clamped = clampInt(level, 'Brightness', 2, 100);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.runSetting('G2_BRIGHTNESS_TX', (settings) => {
      const useAuto = auto ?? settings.autoBrightness;
      const autoAdjust = useAuto === null ? null : useAuto ? 1 : 0;
      return {
        info: new InfoFromAppBuilder().brightness(autoAdjust, clamped).build(),
        summary: `G2 brightness level=${clamped} auto=${autoAdjust ?? 'unchanged'}`,
        confirmed: {
          brightness: clamped,
          ...(useAuto !== null ? { autoBrightness: useAuto } : {}),
        },
      };
    });
  }

  g2SetAutoBrightness(auto: boolean): Promise<void> {
    return this.runSetting('G2_AUTO_BRIGHTNESS_TX', (settings) => ({
      info: new InfoFromAppBuilder().brightness(auto ? 1 : 0, settings.brightness).build(),
      summary: `G2 auto brightness ${auto ? 'on' : 'off'}`,
      confirmed: { autoBrightness: auto },
    }));
  }

  g2SetSilentMode(on: boolean): Promise<void> {
    return this.runSetting('G2_SILENT_TX', () => ({
      info: new InfoFromAppBuilder().silentMode(on).build(),
      summary: `G2 silent mode ${on ? 'on' : 'off'}`,
      confirmed: { silentMode: on },
    }));
  }

  g2SetWearDetection(on: boolean): Promise<void> {
    return this.runSetting('G2_WEAR_TX', () => ({
      info: new InfoFromAppBuilder().wearDetection(on).build(),
      summary: `G2 wear detection ${on ? 'on' : 'off'}`,
      confirmed: { wearDetection: on },
    }));
  }

  g2SetHeadUp(switchValue: boolean | null, angle: number | null): Promise<void> {
    let requestedAngle: number | null;
    try {
      requestedAngle = angle === null ? null : clampInt(angle, 'Head-up angle', 0, 60);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    const current = this.view();
    if ((switchValue ?? current.headUpSwitch) === null && (requestedAngle ?? current.headUpAngle) === null) {
      this.core.rejectLocal(
        'settings',
        'no_headup_value',
        'No head-up value yet. Refresh settings first',
        'G2_HEADUP_REJECTED',
      );
      return Promise.resolve();
    }
    return this.runSetting('G2_HEADUP_TX', (settings) => {
      const nextSwitch = switchValue ?? settings.headUpSwitch;
      const nextAngle = requestedAngle ?? settings.headUpAngle;
      return {
        info: new InfoFromAppBuilder().headUp(nextSwitch === null ? null : nextSwitch ? 1 : 0, nextAngle).build(),
        summary: `G2 head-up switch=${nextSwitch === null ? 'unchanged' : nextSwitch ? 1 : 0} angle=${nextAngle ?? 'unchanged'}`,
        confirmed: {
          ...(switchValue !== null ? { headUpSwitch: switchValue } : {}),
          ...(requestedAngle !== null ? { headUpAngle: requestedAngle } : {}),
        },
      };
    });
  }

  g2SetHeadUpCalibration(switchValue: boolean | null, calibration: number | null = null): Promise<void> {
    let requestedCalibration: number | null;
    try {
      requestedCalibration = calibration === null
        ? null
        : requireInt(calibration, 'Head-up calibration', 0, 255);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    const current = this.view();
    if (
      (switchValue ?? current.headUpCalibrationSwitch) === null
      && (requestedCalibration ?? current.headUpCalibration) === null
    ) {
      this.core.rejectLocal('settings', 'no_headup_value', 'No head-up calibration value yet', 'G2_HEADUP_REJECTED');
      return Promise.resolve();
    }
    return this.runSetting('G2_HEADUP_CAL_TX', (settings) => {
      const nextSwitch = switchValue ?? settings.headUpCalibrationSwitch;
      const nextCalibration = requestedCalibration ?? settings.headUpCalibration;
      return {
        info: new InfoFromAppBuilder()
          .headUp(null, null, nextSwitch === null ? null : nextSwitch ? 1 : 0, nextCalibration)
          .build(),
        summary: `G2 head-up calibration switch=${nextSwitch === null ? 'unchanged' : nextSwitch ? 1 : 0} value=${nextCalibration ?? 'unchanged'}`,
        confirmed: {
          ...(switchValue !== null ? { headUpCalibrationSwitch: switchValue } : {}),
          ...(requestedCalibration !== null ? { headUpCalibration: requestedCalibration } : {}),
        },
      };
    });
  }

  g2SetXCoordinate(level: number): Promise<void> {
    let value: number;
    try {
      value = clampInt(level, 'X coordinate', 0, 10);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.runSetting('G2_X_COORD_TX', () => ({
      info: new InfoFromAppBuilder().xCoordinate(value).build(),
      summary: `G2 X coordinate level=${value}`,
      confirmed: { xCoordinate: value },
    }));
  }

  g2SetYCoordinate(level: number): Promise<void> {
    let value: number;
    try {
      value = clampInt(level, 'Y coordinate', 0, 10);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.runSetting('G2_Y_COORD_TX', () => ({
      info: new InfoFromAppBuilder().yCoordinate(value).build(),
      summary: `G2 Y coordinate level=${value}`,
      confirmed: { yCoordinate: value },
    }));
  }

  g2SetAppPage(page: number): Promise<void> {
    let value: number;
    try {
      value = clampInt(page, 'App page', 0, 10);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.runSetting('G2_APP_PAGE_TX', () => ({
      info: new InfoFromAppBuilder().appPage(value).build(),
      summary: `G2 app page=${value}`,
      confirmed: { appPage: value },
    }));
  }

  g2SetShortcutGlasses(application: number): Promise<void> {
    let app: number;
    try {
      app = requireInt(application, 'Glasses shortcut app', 0, 12);
      if (!VALID_SHORTCUT_APPS.has(app)) throw new RangeError(`Unsupported glasses shortcut app ${app}`);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.runSetting('G2_SHORTCUT_GLASSES_TX', () => ({
      info: new InfoFromAppBuilder().shortcutGlasses(app, 2).build(),
      summary: `G2 right glasses shortcut app=${app}`,
      confirmed: { shortcutGlassesApp: app },
    }));
  }

  g2SetShortcutRing(application: number, displayOffEnable: boolean | null = null): Promise<void> {
    let app: number;
    try {
      app = requireInt(application, 'Ring shortcut app', 0, 12);
      if (!VALID_SHORTCUT_APPS.has(app)) throw new RangeError(`Unsupported ring shortcut app ${app}`);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    if (this.view().shortcutRingApp === null && displayOffEnable !== null) {
      this.core.rejectLocal(
        'settings',
        'shortcut_ring_unknown',
        'Select a ring shortcut app first (avoids sending NONE in an unknown state)',
        'G2_SHORTCUT_REJECTED',
      );
      return Promise.resolve();
    }
    return this.runSetting('G2_SHORTCUT_RING_TX', (settings) => {
      const displayOff = displayOffEnable ?? settings.shortcutRingDisplayOff;
      return {
        info: new InfoFromAppBuilder().shortcutRing(app, displayOff).build(),
        summary: `G2 ring shortcut app=${app} displayOff=${displayOff === null ? 'unchanged' : displayOff}`,
        confirmed: {
          shortcutRingApp: app,
          ...(displayOff !== null ? { shortcutRingDisplayOff: displayOff } : {}),
        },
      };
    });
  }

  g2SetDominantHand(hand: number): Promise<void> {
    let value: number;
    try {
      value = requireInt(hand, 'Dominant hand', 0, 1);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    const address = this.core.activeG2DeviceAddress();
    const ringAddress = this.core.getSnapshot().r1.link.device?.address
      ?? this.core.state.ownership.pairedRingAddress
      ?? address;
    const ringMac = RingProtocol.macBytesReversedOrNull(
      this.core.getSnapshot().r1.link.device?.address ?? this.core.state.ownership.pairedRingAddress ?? ringAddress,
    );
    return this.runSetting('G2_DOMINANT_HAND_TX', () => ({
      info: new InfoFromAppBuilder().dominantHand(value, ringMac).build(),
      summary: `G2 dominant hand=${value} ringMac=${ringMac === null ? 'none' : 'set'}`,
      confirmed: { dominantHand: value },
    }));
  }

  g2SetUniverse(
    unitFormat: number,
    distanceUnit: number,
    timeFormat: number,
    dateFormat: number,
    temperatureUnit: number,
  ): Promise<void> {
    let values: [number, number, number, number, number];
    try {
      values = [
        requireInt(unitFormat, 'Unit format', 0, 255),
        requireInt(distanceUnit, 'Distance unit', 0, 255),
        requireInt(timeFormat, 'Hour format', 0, 255),
        requireInt(dateFormat, 'Date format', 0, 255),
        requireInt(temperatureUnit, 'Temperature unit', 0, 255),
      ];
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    const [unit, distance, time, date, temperature] = values;
    return this.runSetting('G2_UNIVERSE_TX', () => ({
      info: new InfoFromAppBuilder().universe(unit, distance, time, date, temperature).build(),
      summary: `G2 universe unit=${unit} distance=${distance} time=${time} date=${date} temperature=${temperature}`,
      confirmed: {
        unitFormat: unit,
        distanceUnit: distance,
        timeFormat: time,
        dateFormat: date,
        temperatureUnit: temperature,
      },
    }));
  }

  g2SetLanguageIndex(index: number): Promise<void> {
    let value: number;
    try {
      value = requireInt(index, 'Language index', 0, 255);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.core.enqueueG2('Module language', 'settings', async (record) => {
      const magic = this.core.g2Link.fireAndForgetMagic();
      const payload = ModuleConfigProto.systemGeneralSetting(magic, value);
      const outcome = await this.core.writeG2(record, ModuleConfigProto.SID, payload, {
        syncBoth: true,
        label: 'G2_MODULE_LANGUAGE_TX',
        summary: `ModuleConfig systemGeneralSetting language=${value} magic=${magic}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('settings', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.update((state) => ({
        ...state,
        settings: { ...state.settings, languageIndex: value },
      }));
      this.core.setFeedback('settings', true, `Sent glasses language: ${settingLabel(languageOptions, value)}`);
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  g2SetDashboardAutoClose(value: number): Promise<void> {
    let autoClose: number;
    try {
      autoClose = value === 0xff55 ? value : requireInt(value, 'Dashboard auto close', 0, 255);
    } catch (error) {
      this.core.rejectLocal('settings', 'invalid_setting', errorMessageOf(error), 'G2_SETTING_REJECTED');
      return Promise.resolve();
    }
    return this.core.enqueueG2('Dashboard auto close', 'settings', async (record) => {
      const magic = this.core.g2Link.fireAndForgetMagic();
      const payload = ModuleConfigProto.dashboardAutoClose(magic, autoClose);
      const outcome = await this.core.writeG2(record, ModuleConfigProto.SID, payload, {
        syncBoth: true,
        label: 'G2_MODULE_AUTOCLOSE_TX',
        summary: `ModuleConfig dashboardAutoClose value=${autoClose} magic=${magic}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('settings', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.update((state) => ({
        ...state,
        settings: { ...state.settings, dashboardAutoClose: autoClose },
      }));
      this.core.setFeedback('settings', true, `Sent dashboard timeout: ${settingLabel(dashboardOptions, autoClose)}`);
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  g2RefreshConfig(area: 'settings' | 'console' = 'settings'): Promise<void> {
    return this.core.enqueueG2('Reload settings', area, async (record) => {
      return this.core.g2Link.withMagic(async (magic) => {
        const waiter = this.waitForReport(record, magic);
        try {
          const payload = G2SettingProto.requestPackage(magic, 1);
          const write = await this.core.writeG2(record, G2Sid.UI_SETTING, payload, {
            syncBoth: true,
            label: 'G2_CFG_REQUEST_TX',
            summary: `G2Setting config request type=1 magic=${magic}`,
          });
          if (!write.ok) {
            if (this.core.isCurrent(record)) this.core.setFeedback(area, false, write.error.message);
            return okOutcome(undefined);
          }
          const outcome = await waiter.promise;
          if (!this.core.isCurrent(record)) return okOutcome(undefined);
          if (!outcome.ok) {
            this.recordSettingFailure('G2_CFG_REQUEST_TX', outcome.error.code, outcome.error.message, area);
            return okOutcome(undefined);
          }
          this.core.setFeedback(area, true, 'Settings refreshed from glasses');
          this.core.logSys('G2', 'G2_CONFIG_REFRESHED', 'G2 config report received');
          return okOutcome(undefined);
        } finally {
          waiter.cancel();
        }
      });
    }).then(() => undefined);
  }

  g2QuickRestart(): Promise<void> {
    return this.devCfgOnly('Quick restart G2', 15, 14, new Uint8Array(0), 'G2_QUICK_RESTART_TX', 'DevCfg QUICK_RESTART');
  }

  g2RestoreFactory(): Promise<void> {
    return this.devCfgOnly('Factory reset G2', 13, 12, new Uint8Array(0), 'G2_RESTORE_FACTORY_TX', 'DevCfg RESTORE_FACTORY');
  }

  private devCfgOnly(
    action: string,
    commandId: number,
    payloadField: number,
    body: Uint8Array,
    label: string,
    summary: string,
  ): Promise<void> {
    return this.core.enqueueG2(action, 'settings', async (record) => {
      const outcome = await this.core.sendDevCfg(record, commandId, payloadField, body, true, label, summary);
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('settings', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.setFeedback('settings', true, `${action} sent`);
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  handleG2SettingMessage(
    epoch: number,
    generation: number,
    payload: Uint8Array,
    current: boolean,
  ): void {
    // The session protocol logs the frame; Tools only applies it.
    const event = parseSettingReply(payload, this.core.getSnapshot().capabilities?.backend === 'renode');
    if (!current) return;
    const matched = this.waiters.matching('g2_r', epoch, generation, event);
    if (event.report !== null) {
      const patch = reportPatch(event.report);
      if (matched.some((waiter) => waiter.tag === SETTING_REPORT)) {
        this.applyConfirmed(patch);
      } else if (this.seedsFromCoreReport(epoch, generation)) {
        this.applyFeatureFields(splitPatch(patch).feature);
      }
    }
    if (event.info !== null) {
      // Core applies its own fields from pushed info; Tools keeps only the rest.
      this.applyFeatureFields(splitPatch(infoPatch(event.info)).feature);
    }
    for (const waiter of matched) waiter.settle(okOutcome(event));
  }

  /**
   * The core protocol correlates the connect-time config report and marks
   * `configRequested` before features see the frame. Tools takes its own
   * fields from that one report per link; any other uncorrelated report is
   * ignored, the same rule the core applies.
   */
  private seedsFromCoreReport(epoch: number, generation: number): boolean {
    const link = `${epoch}:${generation}`;
    if (this.seededLink === link || !this.core.getSnapshot().g2.configRequested) return false;
    this.seededLink = link;
    return true;
  }

  rejectG2Setting(epoch: number, generation: number, payload: Uint8Array, message: string): void {
    const event = parseSettingReply(payload, this.core.getSnapshot().capabilities?.backend === 'renode');
    for (const waiter of this.waiters.matching('g2_r', epoch, generation, event)) {
      waiter.settle(failOutcome('g2_result_code', message, false));
    }
  }

  handleG2ModuleConfig(
    _epoch: number,
    _generation: number,
    payload: Uint8Array,
    current: boolean,
  ): void {
    const packet = ModuleConfigProto.parse(payload);
    if (!current) return;
    this.core.logRx(
      'CFG',
      'G2_MODULE_CONFIG_RX',
      `ModuleConfig cmd=${packet.cmd} magic=${packet.magic} language=${packet.languageIndex ?? '-'} autoClose=${packet.autoCloseValue ?? '-'}`,
      bytesToHex(payload),
    );
    this.core.update((state) => ({
      ...state,
      settings: {
        ...state.settings,
        ...(packet.languageIndex !== null ? { languageIndex: packet.languageIndex } : {}),
        ...(packet.autoCloseValue !== null ? { dashboardAutoClose: packet.autoCloseValue } : {}),
      },
    }));
  }

}
