import { matchesSettingEcho, parseSettingReply } from './setting-echo.js';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  G2SettingCommand,
  G2SettingProto,
  G2Sid,
  GlassesRole,
  InfoFromAppBuilder,
  type DevCfgEvent,
  type G2Message,
  type G2SettingEvent,
} from '@hyperlapse122/odd-realities-protocol';

import type { AppError, GattNotification, Outcome } from '../transport.js';
import type { G2Link } from './g2-link.js';
import { MAX_PENDING_ROLE_OPERATIONS } from './operation-queue.js';
import { bytesToHex } from './redaction.js';
import type { ResponseWaiterEntry } from './response-waiters.js';
import { ResponseWaiterSet } from './response-waiters.js';
import type { ActiveLink, ProtocolOwner, SessionHost } from './session-host.js';
import {
  errorCodeOf,
  errorMessageOf,
  failOutcome,
  okOutcome,
  roleTag,
} from './session-utils.js';
import {
  clearError,
  idleG2TimeSync,
  idleOperation,
  linkFor,
  patchG2,
  patchLink,
  patchSettings,
  type ActiveRole,
  type CompanionSnapshot,
} from './types.js';

const G2_AUTH_ATTEMPTS = 3;
export const G2_BRIGHTNESS_DEFAULT = 80;

/** A complete G2 message; rejected when its outer result code is nonzero. */
export interface G2Inbound {
  readonly accepted: boolean;
  readonly message: G2Message;
}
const G2_SETTING_APP_RESPOND = 5;

type G2SettingAccepted = 'report' | 'ack';

function g2DevCfgLabel(commandId: number): string {
  switch (commandId) {
    case DevCfgCmd.AUTH:
      return 'G2_AUTH_RX';
    case DevCfgCmd.PIPE_ROLE_CHANGE:
      return 'G2_PIPE_ROLE_RX';
    case DevCfgCmd.TIME_SYNC:
      return 'G2_TIME_SYNC_RX';
    case DevCfgCmd.BASE_HEARTBEAT:
      return 'G2_HEARTBEAT_RX';
    case DevCfgCmd.HEARTBEAT_REPORT:
      return 'G2_HEARTBEAT_REPORT_RX';
    case DevCfgCmd.RING_INFO:
      return 'G2_RING_INFO_RX';
    default:
      return 'G2_DEVCFG_RX';
  }
}

function summarizeDevCfg(event: DevCfgEvent): string {
  const parts: string[] = [`DevCfg cmd=${event.commandId} magic=${event.magic}`];
  if (event.authMgr !== null) {
    parts.push(`auth secAuth=${String(event.authMgr.secAuth)} phone=${event.authMgr.phoneType} result=${event.authMgr.result}`);
  }
  if (event.roleChange !== null) {
    parts.push(`role=${event.roleChange.asCmdRole} result=${event.roleChange.result}`);
  }
  if (event.timeSync !== null) {
    parts.push(`timestamp=${String(event.timeSync.timestamp)} timezone=${String(event.timeSync.timezone)} result=${event.timeSync.result}`);
  }
  if (event.heartbeatReport !== null) {
    parts.push(`utc=${String(event.heartbeatReport.utc)} right=${event.heartbeatReport.rightSoc} left=${event.heartbeatReport.leftSoc}`);
  }
  if (event.ringInfo !== null) {
    parts.push(`ring connect=${String(event.ringInfo.connectRing)} result=${event.ringInfo.result}`);
  }
  if (event.result !== null) parts.push(`result=${event.result}`);
  return parts.join(' ');
}

function g2SettingLabel(event: G2SettingEvent): string {
  if (event.report !== null) return 'G2_CFG_REPORT_RX';
  if (event.deviceRespond !== null || event.appRespond !== null) return 'G2_SETTING_ACK_RX';
  if (event.sendInfo !== null) return 'G2_DEVICE_SEND_INFO_RX';
  if (event.info !== null) return 'G2_SETTING_INFO_RX';
  return 'G2_SETTING_RX';
}

function summarizeG2Setting(event: G2SettingEvent): string {
  const parts: string[] = [`G2Setting cmd=${event.commandId} magic=${event.magic}`];
  if (event.report !== null) {
    parts.push(
      `brightness=${event.report.autoBrightnessLevel ?? '-'} auto=${event.report.autoBrightnessSwitch ?? '-'} silent=${event.report.silentModeSwitch ?? '-'} wear=${event.report.wearDetectionSwitch ?? '-'} battery=${event.report.battery ?? '-'}`,
    );
  }
  if (event.info !== null) {
    const info = event.info;
    parts.push(
      `info brightness=${info.brightnessLevel ?? '-'} silent=${info.silentMode ?? '-'} wear=${info.wearDetection ?? '-'}`,
    );
  }
  if (event.sendInfo !== null) {
    parts.push(`silent=${event.sendInfo.silentModeSwitch ?? '-'}`);
  }
  const respond = event.deviceRespond ?? event.appRespond;
  if (respond !== null) {
    parts.push(`packageId=${respond.packageId} receiveFlag=${respond.receiveFlag}`);
  }
  return parts.join(' ');
}

function matchesG2SettingEvent(
  accepted: G2SettingAccepted,
  magic: number,
  event: G2SettingEvent,
): boolean {
  if (accepted === 'report') {
    return event.commandId === G2SettingCommand.DEVICE_RECEIVE_REQUEST
      && event.report !== null
      && event.magic === magic;
  }
  if (event.commandId === G2SettingCommand.DEVICE_RESPOND_TO_APP) {
    const respond = event.deviceRespond ?? event.appRespond;
    return respond !== null && respond.packageId === magic;
  }
  if (event.commandId === G2_SETTING_APP_RESPOND) {
    return event.appRespond !== null && event.appRespond.packageId === magic;
  }
  return false;
}

/**
 * G2 DevCfg/G2Setting protocol owner. It owns waiter correlation, session
 * setup/settings flows, G2 notification state, and the validated G2 message
 * boundary that feature owners receive from.
 */
export class G2Protocol implements ProtocolOwner {
  private settingPendingCount = 0;
  private settingPendingEpoch = 0;
  private readonly devCfgWaiters: ResponseWaiterSet<DevCfgEvent, void>;
  private readonly settingWaiters: ResponseWaiterSet<G2SettingEvent, G2SettingAccepted>;

  constructor(
    private readonly host: SessionHost,
    readonly link: G2Link,
    private readonly onVersionReadback?: (record: ActiveLink, report: G2SettingEvent['report']) => void,
  ) {
    this.devCfgWaiters = new ResponseWaiterSet(this.host.notificationTimeoutMs);
    this.settingWaiters = new ResponseWaiterSet(this.host.notificationTimeoutMs);
  }

  resetSettingPending(epoch: number): void {
    this.settingPendingCount = 0;
    this.settingPendingEpoch = epoch;
  }

  private beginSettingPending(epoch: number): void {
    if (!this.host.isCurrentEpoch('g2_r', epoch)) return;
    if (this.settingPendingEpoch !== epoch) {
      this.settingPendingEpoch = epoch;
      this.settingPendingCount = 0;
    }
    this.settingPendingCount += 1;
    this.host.apply((current) => patchSettings(current, { pending: true }));
  }

  private endSettingPending(epoch: number): void {
    if (this.settingPendingEpoch !== epoch || this.settingPendingCount === 0) return;
    this.settingPendingCount -= 1;
    if (this.settingPendingCount > 0) return;
    this.host.apply((current) => patchSettings(current, { pending: false }));
  }

  private rejectSettingBusy(label: string, action: string): void {
    const message = `${action} rejected: operation queue is full (${MAX_PENDING_ROLE_OPERATIONS} pending)`;
    this.host.apply((current) => {
      const patched = patchSettings(current, {
        lastAck: {
          label,
          ok: false,
          receiveFlag: null,
          error: this.host.clean(message),
        },
      });
      const logged = this.host.withLog(patched, {
        dir: 'SYS',
        tag: roleTag('g2_r'),
        label: 'OPERATION_BUSY',
        summary: `${label}: ${message}`,
      });
      return this.host.withError(logged, 'g2_r', 'operation_busy', message);
    });
  }

  private computeG2Time(): { unixSec: number; timezoneQuarterHours: number } {
    const nowMs = this.host.clock.date.now().getTime();
    if (!Number.isFinite(nowMs)) throw new RangeError('Session clock returned an invalid date');
    const offsetMinutes = this.host.clock.timeZone.offsetMinutesAt(nowMs);
    if (!Number.isFinite(offsetMinutes)) {
      throw new RangeError('Session clock returned an invalid timezone offset');
    }
    return {
      unixSec: Math.trunc(nowMs / 1000),
      timezoneQuarterHours: Math.trunc(offsetMinutes / 15),
    };
  }

  private waitForDevCfg(
    role: ActiveRole,
    epoch: number,
    generation: number,
    commandId: number,
    magic: number,
  ) {
    return this.devCfgWaiters.wait({
      role,
      epoch,
      generation,
      tag: undefined,
      timeoutMessage: `Timed out waiting for G2 DevCfg command ${commandId} magic ${magic}`,
      cancelMessage: 'G2 DevCfg waiter cancelled',
      matches: (event) => event.commandId === commandId && event.magic === magic,
    });
  }

  private waitForSetting(
    role: ActiveRole,
    epoch: number,
    generation: number,
    accepted: G2SettingAccepted,
    magic: number,
    expected: G2SettingEvent['info'] = null,
  ) {
    return this.settingWaiters.wait({
      role,
      epoch,
      generation,
      tag: accepted,
      timeoutMessage: `Timed out waiting for G2 setting ${accepted}`,
      cancelMessage: 'G2 setting waiter cancelled',
      matches: (event) => matchesG2SettingEvent(accepted, magic, event) || matchesSettingEcho(event, magic, expected),
    });
  }

  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    this.devCfgWaiters.cancelRole(role, code, message);
    this.settingWaiters.cancelRole(role, code, message);
  }

  cancelAllWaiters(code: string, message: string): void {
    this.devCfgWaiters.cancelAll(code, message);
    this.settingWaiters.cancelAll(code, message);
  }

  private async sendDevCfg(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
    options: {
      readonly commandId: number;
      readonly payloadField: number;
      readonly body: Uint8Array;
      readonly syncBoth: boolean;
      readonly label: string;
      readonly summary: string;
      readonly redacted?: boolean;
    },
  ): Promise<Outcome<DevCfgEvent>> {
    return this.link.withMagic(async (magic) => {
      const waiter = this.waitForDevCfg(role, epoch, generation, options.commandId, magic);
      try {
        const payload = DevCfgProto.packageWith(
          options.commandId,
          magic,
          options.payloadField,
          options.body,
        );
        const write = await this.link.writePayload(
          role,
          epoch,
          generation,
          record,
          G2Sid.UX_DEVICE_SETTINGS,
          payload,
          {
            syncBoth: options.syncBoth,
            label: options.label,
            summary: `${options.summary} magic=${magic}`,
            ...(options.redacted === true ? { redacted: true } : {}),
          },
        );
        if (!write.ok) return write;
        return await waiter.promise;
      } finally {
        waiter.cancel();
      }
    });
  }

  private async sendSettingRequest(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
  ): Promise<Outcome<G2SettingEvent>> {
    return this.link.withMagic(async (magic) => {
      const waiter = this.waitForSetting(role, epoch, generation, 'report', magic);
      try {
        const payload = G2SettingProto.requestPackage(magic, 1);
        const write = await this.link.writePayload(
          role,
          epoch,
          generation,
          record,
          G2Sid.UI_SETTING,
          payload,
          {
            syncBoth: true,
            label: 'G2_CFG_REQUEST_TX',
            summary: `G2Setting config request type=1 magic=${magic}`,
          },
        );
        if (!write.ok) return write;
        const outcome = await waiter.promise;
        if (outcome.ok && this.host.isCurrentLink(role, epoch, generation, record.connection)) {
          this.host.apply((current) => patchG2(current, { configRequested: true }));
        }
        return outcome;
      } finally {
        waiter.cancel();
      }
    });
  }

  private async sendSettingInfo(
    role: ActiveRole,
    epoch: number,
    generation: number,
    record: ActiveLink,
    info: Uint8Array,
    label: string,
    summary: string,
  ): Promise<Outcome<G2SettingEvent>> {
    return this.link.withMagic(async (magic) => {
      const payload = G2SettingProto.infoPackage(magic, info);
      const expected = record.connection.capabilities.backend === 'renode' ? G2SettingProto.parse(payload).info : null;
      const waiter = this.waitForSetting(role, epoch, generation, 'ack', magic, expected);
      try {
        const write = await this.link.writePayload(
          role,
          epoch,
          generation,
          record,
          G2Sid.UI_SETTING,
          payload,
          {
            syncBoth: true,
            label,
            summary: `${summary} magic=${magic}`,
          },
        );
        if (!write.ok) return write;
        const outcome = await waiter.promise;
        if (!outcome.ok) return outcome;
        const respond = outcome.value.deviceRespond ?? outcome.value.appRespond;
        if (matchesSettingEcho(outcome.value, magic, expected)) return outcome;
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

  async runSession(epoch: number, record: ActiveLink): Promise<void> {
    let versionReport: G2SettingEvent['report'] = null;
    const role: ActiveRole = 'g2_r';
    const generation = record.generation;
    const connection = record.connection;
    const current = (): boolean => this.host.isCurrentLink(role, epoch, generation, connection);
    this.host.apply((state) => {
      const cleared = clearError(state, 'g2_r');
      const patched = patchLink(cleared, 'g2_r', {
        phase: 'authenticating',
        connected: true,
        ready: false,
        error: null,
      });
      const reset = patchG2(patched, {
        auth: { status: 'pending', result: null, error: null },
        pipeRole: idleOperation(),
        timeSync: idleG2TimeSync(),
        configRequested: false,
      });
      return this.host.withLog(reset, {
        dir: 'SYS',
        tag: 'G2',
        label: 'G2_SESSION_START',
        summary: `G2 auth/config sequence on generation ${generation}`,
      });
    });
    try {
      let authenticated = false;
      let authError: AppError = { code: 'g2_auth_failed', message: 'G2 auth did not complete', retryable: true };
      for (let attempt = 1; attempt <= G2_AUTH_ATTEMPTS; attempt += 1) {
        if (!current()) return;
        this.host.appendLog({
          dir: 'SYS',
          tag: 'G2',
          label: 'G2_AUTH_ATTEMPT',
          summary: `AUTH request ${attempt}/${G2_AUTH_ATTEMPTS}`,
        });
        const outcome = await this.sendDevCfg(role, epoch, generation, record, {
          commandId: DevCfgCmd.AUTH,
          payloadField: DevCfgCmd.FIELD_AUTH,
          body: DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID),
          syncBoth: true,
          label: 'G2_AUTH_TX',
          summary: 'DevCfg AUTH secAuth=true phone=PHONE_ANDROID',
          redacted: true,
        });
        if (!current()) return;
        if (outcome.ok) {
          const auth = outcome.value.authMgr;
          if (auth !== null && auth.result === 0) {
            authenticated = true;
            break;
          }
          authError = {
            code: 'g2_auth_rejected',
            message: `G2 auth rejected (result ${auth?.result ?? 'missing'})`,
            retryable: false,
          };
          break;
        }
        authError = outcome.error;
        if (outcome.error.code !== 'timeout') break;
      }
      if (!authenticated) {
        this.failSequence(record, epoch, { ...authError, message: this.host.clean(authError.message) }, 'auth');
        return;
      }

      this.host.apply((state) =>
        patchLink(state, 'g2_r', { phase: 'configuring' }),
      );
      const pipe = await this.sendDevCfg(role, epoch, generation, record, {
        commandId: DevCfgCmd.PIPE_ROLE_CHANGE,
        payloadField: DevCfgCmd.FIELD_PIPE_ROLE,
        body: DevCfgProto.pipeRoleChange(GlassesRole.RIGHT),
        syncBoth: true,
        label: 'G2_PIPE_ROLE_TX',
        summary: 'DevCfg PIPE_ROLE_CHANGE RIGHT',
      });
      if (!current()) return;
      if (!pipe.ok) {
        this.failSequence(record, epoch, pipe.error, 'pipe_role');
        return;
      }
      if (pipe.value.roleChange === null || pipe.value.roleChange.result !== 0) {
        this.failSequence(
          record,
          epoch,
          {
            code: 'g2_pipe_role_failed',
            message: `G2 pipe role result ${pipe.value.roleChange?.result ?? 'missing'}`,
            retryable: true,
          },
          'pipe_role',
        );
        return;
      }

      const time = this.computeG2Time();
      this.host.apply((state) =>
        patchG2(patchLink(state, 'g2_r', {}), {
          timeSync: {
            status: 'pending',
            result: null,
            error: null,
            unixSec: time.unixSec,
            timezoneQuarterHours: time.timezoneQuarterHours,
          },
        }),
      );
      const timeOutcome = await this.sendDevCfg(role, epoch, generation, record, {
        commandId: DevCfgCmd.TIME_SYNC,
        payloadField: DevCfgCmd.FIELD_TIME_SYNC,
        body: DevCfgProto.timeSync(
          BigInt(time.unixSec),
          BigInt(time.timezoneQuarterHours),
        ),
        syncBoth: true,
        label: 'G2_TIME_SYNC_TX',
        summary: `DevCfg TIME_SYNC unix=${time.unixSec} tz=${time.timezoneQuarterHours}q`,
      });
      if (!current()) return;
      if (!timeOutcome.ok) {
        this.failSequence(record, epoch, timeOutcome.error, 'time_sync');
        return;
      }
      if (timeOutcome.value.timeSync === null || timeOutcome.value.timeSync.result !== 0) {
        this.failSequence(
          record,
          epoch,
          {
            code: 'g2_time_sync_failed',
            message: `G2 time sync result ${timeOutcome.value.timeSync?.result ?? 'missing'}`,
            retryable: true,
          },
          'time_sync',
        );
        return;
      }

      let report = await this.sendSettingRequest(role, epoch, generation, record);
      // A random seed can still collide with the firmware's cached request.
      // Retry only this read, with a fresh magic, on the same live connection.
      if (!report.ok && report.error.code === 'timeout' && current()
        && record.connection.capabilities.backend === 'renode') {
        report = await this.sendSettingRequest(role, epoch, generation, record);
      }
      if (!current()) return;
      if (!report.ok) {
        this.failSequence(record, epoch, report.error, 'config');
        return;
      }

      this.host.apply((state) => {
        const cleared = clearError(state, 'g2_r');
        const patched = patchLink(cleared, 'g2_r', {
          phase: 'ready',
          connected: true,
          ready: true,
          error: null,
        });
        return this.host.withLog(patched, {
          dir: 'SYS',
          tag: 'G2',
          label: 'G2_READY',
          summary: `G2 authenticated and configured on generation ${generation}`,
        });
      });
      versionReport = report.value.report;
    } catch (error) {
      if (current()) {
        this.failSequence(
          record,
          epoch,
          {
            code: errorCodeOf(error, 'g2_sequence_failed'),
            message: errorMessageOf(error),
            retryable: true,
          },
          'session',
        );
      }
    } finally {
      if (current()) this.onVersionReadback?.(record, versionReport);
    }
  }

  private failSequence(
    record: ActiveLink,
    epoch: number,
    error: AppError,
    step: 'auth' | 'pipe_role' | 'time_sync' | 'config' | 'session' | 'operation',
  ): void {
    if (!this.host.isCurrentEpoch(record.role, epoch)) return;
    this.host.apply((state) => {
      let next = state;
      const link = linkFor(next, 'g2_r');
      const message = this.host.clean(error.message);
      if (this.host.activeLink('g2_r') === record && link.generation === record.generation) {
        next = patchLink(next, 'g2_r', {
          phase: 'error',
          connected: record.connection.connected,
          ready: false,
          error: message,
        });
      }
      if (step === 'auth') {
        next = patchG2(next, {
          auth: { status: 'failed', result: null, error: message },
        });
      } else if (step === 'pipe_role') {
        next = patchG2(next, {
          pipeRole: { status: 'failed', result: null, error: message },
        });
      } else if (step === 'time_sync') {
        next = patchG2(next, {
          timeSync: {
            ...next.g2.timeSync,
            status: 'failed',
            error: message,
          },
        });
      }
      const logged = this.host.withLog(next, {
        dir: 'SYS',
        tag: 'G2',
        label: 'G2_SESSION_FAILED',
        summary: `${step}: ${error.code}: ${error.message}`,
      });
      return this.host.withError(logged, 'g2_r', error.code, error.message);
    });
  }

  retryAuth(): Promise<void> {
    const record = this.host.activeLink('g2_r');
    if (record === undefined) {
      this.host.reportFailure('g2_r', 'not_connected', 'G2 right lens is not connected', 'G2_AUTH_REJECTED');
      return Promise.resolve();
    }
    const epoch = record.epoch;
    return this.host.enqueueRole('g2_r', async () => {
      if (!this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) return;
      await this.runSession(epoch, record);
    }, {
      onRejected: () => {
        this.host.reportOperationBusy('g2_r', 'G2 auth retry');
      },
    });
  }

  private requireReady(label: string, allowPhaseErrorForRetry = false): ActiveLink | null {
    const snapshot = this.host.getSnapshot();
    const record = this.host.activeLink('g2_r');
    const link = snapshot.g2.right;
    const usable = record !== undefined
      && record.connection.connected
      && (allowPhaseErrorForRetry || (link.ready && snapshot.g2.auth.status === 'ok'));
    if (!usable) {
      this.host.reportFailure(
        'g2_r',
        'g2_not_ready',
        `${label} requires a ready authenticated G2 right lens`,
        'G2_ACTION_REJECTED',
      );
      return null;
    }
    return record;
  }

  sendTimeSync(): Promise<void> {
    const precheck = this.requireReady('G2 time sync');
    if (precheck === null) return Promise.resolve();
    const epoch = precheck.epoch;
    return this.host.enqueueRole('g2_r', async () => {
      const record = this.host.activeLink('g2_r');
      if (record === undefined || !this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) {
        return;
      }
      if (!this.host.getSnapshot().g2.right.ready) return;
      try {
        const time = this.computeG2Time();
        this.host.apply((state) => {
          const cleared = clearError(state, 'g2_r');
          return patchG2(cleared, {
            timeSync: {
              status: 'pending',
              result: null,
              error: null,
              unixSec: time.unixSec,
              timezoneQuarterHours: time.timezoneQuarterHours,
            },
          });
        });
        const outcome = await this.sendDevCfg('g2_r', epoch, record.generation, record, {
          commandId: DevCfgCmd.TIME_SYNC,
          payloadField: DevCfgCmd.FIELD_TIME_SYNC,
          body: DevCfgProto.timeSync(BigInt(time.unixSec), BigInt(time.timezoneQuarterHours)),
          syncBoth: true,
          label: 'G2_TIME_SYNC_TX',
          summary: `DevCfg TIME_SYNC unix=${time.unixSec} tz=${time.timezoneQuarterHours}q`,
        });
        if (!this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) return;
        if (!outcome.ok) {
          this.failSequence(record, epoch, outcome.error, 'time_sync');
          return;
        }
        if (outcome.value.timeSync === null || outcome.value.timeSync.result !== 0) {
          this.failSequence(
            record,
            epoch,
            {
              code: 'g2_time_sync_failed',
              message: `G2 time sync result ${outcome.value.timeSync?.result ?? 'missing'}`,
              retryable: true,
            },
            'time_sync',
          );
        }
      } catch (error) {
        if (this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) {
          this.failSequence(
            record,
            epoch,
            { code: 'g2_time_sync_failed', message: errorMessageOf(error), retryable: true },
            'time_sync',
          );
        }
      }
    }, {
      onRejected: () => {
        this.host.reportOperationBusy('g2_r', 'G2 time sync');
      },
    });
  }

  sendBrightness(level: number = G2_BRIGHTNESS_DEFAULT): Promise<void> {
    const clamped = Math.min(100, Math.max(2, Math.trunc(level)));
    const precheck = this.requireReady('G2 brightness');
    if (precheck === null) return Promise.resolve();
    const epoch = precheck.epoch;
    return this.host.enqueueRole('g2_r', async () => {
      try {
        const record = this.host.activeLink('g2_r');
        if (record === undefined || !this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) {
          return;
        }
        if (!this.host.getSnapshot().g2.right.ready) return;
        const auto = this.host.getSnapshot().g2.settings.autoBrightness;
        const autoAdjust = auto === null ? null : auto ? 1 : 0;
        const info = new InfoFromAppBuilder().brightness(autoAdjust, clamped).build();
        await this.runSettingCommand(
          record,
          epoch,
          info,
          'G2_BRIGHTNESS_TX',
          `G2 brightness level=${clamped} auto=${autoAdjust ?? 'unchanged'}`,
          (state) => patchSettings(state, { brightness: clamped }),
        );
      } finally {
        this.endSettingPending(epoch);
      }
    }, {
      onAdmitted: () => this.beginSettingPending(epoch),
      onRejected: () => this.rejectSettingBusy('G2_BRIGHTNESS_TX', `G2 brightness level=${clamped}`),
    });
  }

  toggleSilentMode(): Promise<void> {
    const precheck = this.requireReady('G2 silent mode');
    if (precheck === null) return Promise.resolve();
    const epoch = precheck.epoch;
    return this.host.enqueueRole('g2_r', async () => {
      try {
        const record = this.host.activeLink('g2_r');
        if (record === undefined || !this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) {
          return;
        }
        if (!this.host.getSnapshot().g2.right.ready) return;
        const current = this.host.getSnapshot().g2.settings.silentMode;
        const target = current === null ? true : !current;
        const info = new InfoFromAppBuilder().silentMode(target).build();
        await this.runSettingCommand(
          record,
          epoch,
          info,
          'G2_SILENT_TX',
          `G2 silent mode ${target ? 'on' : 'off'}`,
          (state) => patchSettings(state, { silentMode: target }),
        );
      } finally {
        this.endSettingPending(epoch);
      }
    }, {
      onAdmitted: () => this.beginSettingPending(epoch),
      onRejected: () => this.rejectSettingBusy('G2_SILENT_TX', 'G2 silent mode'),
    });
  }

  toggleWearDetection(): Promise<void> {
    const precheck = this.requireReady('G2 wear detection');
    if (precheck === null) return Promise.resolve();
    const epoch = precheck.epoch;
    return this.host.enqueueRole('g2_r', async () => {
      try {
        const record = this.host.activeLink('g2_r');
        if (record === undefined || !this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection)) {
          return;
        }
        if (!this.host.getSnapshot().g2.right.ready) return;
        const current = this.host.getSnapshot().g2.settings.wearDetection;
        const target = current === null ? true : !current;
        const info = new InfoFromAppBuilder().wearDetection(target).build();
        await this.runSettingCommand(
          record,
          epoch,
          info,
          'G2_WEAR_TX',
          `G2 wear detection ${target ? 'on' : 'off'}`,
          (state) => patchSettings(state, { wearDetection: target }),
        );
      } finally {
        this.endSettingPending(epoch);
      }
    }, {
      onAdmitted: () => this.beginSettingPending(epoch),
      onRejected: () => this.rejectSettingBusy('G2_WEAR_TX', 'G2 wear detection'),
    });
  }

  private async runSettingCommand(
    record: ActiveLink,
    epoch: number,
    info: Uint8Array,
    label: string,
    summary: string,
    applyConfirmed: (state: CompanionSnapshot) => CompanionSnapshot,
  ): Promise<void> {
    const current = (): boolean =>
      this.host.isCurrentLink('g2_r', epoch, record.generation, record.connection);
    try {
      this.host.apply((state) => clearError(state, 'g2_r'));
      const outcome = await this.sendSettingInfo(
        'g2_r',
        epoch,
        record.generation,
        record,
        info,
        label,
        summary,
      );
      if (!current()) return;
      if (!outcome.ok) {
        this.host.apply((state) => {
          const failed = patchSettings(state, {
            lastAck: {
              label,
              ok: false,
              receiveFlag: null,
              error: this.host.clean(outcome.error.message),
            },
          });
          const logged = this.host.withLog(failed, {
            dir: 'SYS',
            tag: 'G2',
            label: 'G2_SETTING_FAILED',
            summary: `${label}: ${outcome.error.code}: ${outcome.error.message}`,
          });
          return this.host.withError(logged, 'g2_r', outcome.error.code, outcome.error.message);
        });
        return;
      }
      this.host.apply((state) => {
        const confirmed = applyConfirmed(state);
        return patchSettings(confirmed, {
          lastAck: {
            label,
            ok: true,
            receiveFlag: 0,
            error: null,
          },
        });
      });
    } catch (error) {
      if (current()) {
        this.host.reportFailure(
          'g2_r',
          errorCodeOf(error, 'g2_setting_failed'),
          errorMessageOf(error),
          'G2_SETTING_FAILED',
        );
      }
    }
  }

  /**
   * Applies a G2 notification to core state and returns the complete message
   * for feature fan-out, marked rejected when it carries a nonzero outer result
   * code, or null when the frame is partial or invalid.
   */
  handleNotification(record: ActiveLink, notification: GattNotification): G2Inbound | null {
    const { role, epoch, generation } = record;
    const message = this.link.readNotification(role, epoch, generation, record, notification);
    if (message === null) return null;
    if (message.resultCode !== 0) {
      this.rejectMessage(record, message);
      return { accepted: false, message };
    }
    if (message.serviceId === G2Sid.UX_DEVICE_SETTINGS) {
      const event = DevCfgProto.parse(message.payload);
      const waiters = this.devCfgWaiters.matching(role, epoch, generation, event);
      this.handleDevCfgEvent(role, epoch, event, message.payload, waiters);
      for (const waiter of waiters) waiter.settle(okOutcome(event));
    } else if (message.serviceId === G2Sid.UI_SETTING) {
      const event = parseSettingReply(message.payload, record.connection.capabilities.backend === 'renode');
      const waiters = this.settingWaiters.matching(role, epoch, generation, event);
      this.handleSettingEvent(role, epoch, event, message.payload, waiters);
      for (const waiter of waiters) waiter.settle(okOutcome(event));
    } else {
      this.host.appendLog({
        dir: 'RX',
        tag: roleTag(role),
        label: 'G2_MESSAGE_RX',
        summary: `G2 svc=0x${message.serviceId.toString(16)} sync=${message.syncId} payload=${message.payload.length}B`,
        hex: bytesToHex(message.payload),
      });
    }
    return { accepted: true, message };
  }

  private rejectMessage(record: ActiveLink, message: G2Message): void {
    const { role, epoch, generation } = record;
    const text = `G2 svc=0x${message.serviceId.toString(16)} sync=${message.syncId} returned result code ${message.resultCode}`;
    if (message.serviceId === G2Sid.UX_DEVICE_SETTINGS) {
      const event = DevCfgProto.parse(message.payload);
      for (const waiter of this.devCfgWaiters.matching(role, epoch, generation, event)) {
        waiter.settle(failOutcome('g2_result_code', text, false));
      }
    } else if (message.serviceId === G2Sid.UI_SETTING) {
      const event = parseSettingReply(message.payload, record.connection.capabilities.backend === 'renode');
      for (const waiter of this.settingWaiters.matching(role, epoch, generation, event)) {
        waiter.settle(failOutcome('g2_result_code', text, false));
      }
    }
    this.host.apply((current) => {
      const logged = this.host.withLog(current, {
        dir: 'RX',
        tag: roleTag(role),
        label: 'G2_RESULT_REJECTED',
        summary: text,
        hex: bytesToHex(message.payload),
      });
      return this.host.withError(logged, role, 'g2_result_code', text);
    });
  }

  private handleDevCfgEvent(
    role: ActiveRole,
    epoch: number,
    event: DevCfgEvent,
    payload: Uint8Array,
    matchedWaiters: readonly ResponseWaiterEntry<DevCfgEvent, void>[],
  ): void {
    const ownsRightOperation = role === 'g2_r' && matchedWaiters.length > 0;
    this.host.apply((current) => {
      if (!this.host.isCurrentEpoch(role, epoch)) return current;
      let next = current;
      if (ownsRightOperation) {
        if (event.authMgr !== null) {
          const auth = event.authMgr;
          const ok = auth.result === 0;
          next = patchG2(next, {
            auth: {
              status: ok ? 'ok' : 'failed',
              result: auth.result,
              error: ok ? null : `result ${auth.result}`,
            },
          });
          if (!ok) {
            next = this.host.withError(next, 'g2_r', 'g2_auth_rejected', `G2 auth rejected (result ${auth.result})`);
          }
        }
        if (event.roleChange !== null) {
          const roleChange = event.roleChange;
          const ok = roleChange.result === 0;
          next = patchG2(next, {
            pipeRole: {
              status: ok ? 'ok' : 'failed',
              result: roleChange.result,
              error: ok ? null : `result ${roleChange.result}`,
            },
          });
          if (!ok) {
            next = this.host.withError(next, 'g2_r', 'g2_pipe_role_failed', `G2 pipe role result ${roleChange.result}`);
          }
        }
        if (event.timeSync !== null) {
          const timeSync = event.timeSync;
          const ok = timeSync.result === 0;
          next = patchG2(next, {
            timeSync: {
              status: ok ? 'ok' : 'failed',
              result: timeSync.result,
              error: ok ? null : `result ${timeSync.result}`,
              unixSec: Number(timeSync.timestamp),
              timezoneQuarterHours: Number(timeSync.timezone),
            },
          });
          if (!ok) {
            next = this.host.withError(next, 'g2_r', 'g2_time_sync_failed', `G2 time sync result ${timeSync.result}`);
          }
        }
      }
      if (event.heartbeatReport !== null) {
        const soc = Math.max(event.heartbeatReport.rightSoc, event.heartbeatReport.leftSoc);
        if (soc > 0) next = patchSettings(next, { battery: soc });
      }
      next = this.host.withLog(next, {
        dir: 'RX',
        tag: roleTag(role),
        label: g2DevCfgLabel(event.commandId),
        summary: summarizeDevCfg(event),
        hex: bytesToHex(payload),
        redacted: event.commandId === DevCfgCmd.AUTH,
      });
      return next;
    });
  }

  private handleSettingEvent(
    role: ActiveRole,
    epoch: number,
    event: G2SettingEvent,
    payload: Uint8Array,
    matchedWaiters: readonly ResponseWaiterEntry<G2SettingEvent, G2SettingAccepted>[],
  ): void {
    const correlatedReport = matchedWaiters.some((waiter) => waiter.tag === 'report');
    const correlatedAck = matchedWaiters.some((waiter) => waiter.tag === 'ack');
    this.host.apply((current) => {
      if (!this.host.isCurrentEpoch(role, epoch)) return current;
      let next = current;
      if (event.report !== null) {
        const isRightReport = role === 'g2_r' && correlatedReport;
        const isPairedLeftReport = role === 'g2_l';
        if (isRightReport || isPairedLeftReport) {
          const report = event.report;
          const settings = next.g2.settings;
          const updatedSettings = {
            ...settings,
            brightness: report.autoBrightnessLevel ?? settings.brightness,
            autoBrightness: report.autoBrightnessSwitch !== null
              ? report.autoBrightnessSwitch !== 0
              : settings.autoBrightness,
            silentMode: report.silentModeSwitch !== null
              ? report.silentModeSwitch !== 0
              : settings.silentMode,
            wearDetection: report.wearDetectionSwitch !== null
              ? report.wearDetectionSwitch !== 0
              : settings.wearDetection,
            battery: report.battery ?? settings.battery,
            firmwareLeft: report.leftSoftwareVersion ?? settings.firmwareLeft,
            firmwareRight: report.rightSoftwareVersion ?? settings.firmwareRight,
          };
          next = isRightReport
            ? patchG2(next, { configRequested: true, settings: updatedSettings })
            : patchSettings(next, updatedSettings);
        }
      }
      if (role === 'g2_r') {
        if (event.info !== null) {
          const info = event.info;
          const settings = next.g2.settings;
          next = patchSettings(next, {
            brightness: info.brightnessLevel ?? settings.brightness,
            autoBrightness: info.autoAdjust !== null ? info.autoAdjust !== 0 : settings.autoBrightness,
            silentMode: info.silentMode !== null ? info.silentMode !== 0 : settings.silentMode,
            wearDetection: info.wearDetection !== null ? info.wearDetection !== 0 : settings.wearDetection,
          });
        }
        if (event.sendInfo !== null && event.sendInfo.silentModeSwitch !== null) {
          next = patchSettings(next, {
            silentMode: event.sendInfo.silentModeSwitch !== 0,
          });
        }
        if (correlatedAck) {
          const respond = event.deviceRespond ?? event.appRespond;
          if (respond !== null) {
            const ok = respond.receiveFlag === 0;
            next = patchSettings(next, {
              lastAck: {
                label: g2SettingLabel(event),
                ok,
                receiveFlag: respond.receiveFlag,
                error: ok ? null : `receiveFlag ${respond.receiveFlag}`,
              },
            });
            if (!ok) {
              next = this.host.withError(
                next,
                'g2_r',
                'g2_setting_rejected',
                `G2 setting rejected (receiveFlag ${respond.receiveFlag})`,
              );
            }
          }
        }
      }
      next = this.host.withLog(next, {
        dir: 'RX',
        tag: roleTag(role),
        label: g2SettingLabel(event),
        summary: summarizeG2Setting(event),
        hex: bytesToHex(payload),
      });
      return next;
    });
  }
}
