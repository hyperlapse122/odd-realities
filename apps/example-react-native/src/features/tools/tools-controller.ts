import {
  evaluateG2Binding,
  errorMessageOf,
  okOutcome,
  deviceClock,
  type DeviceTimer,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  MockBackend,
  RingProtocol,
} from '@hyperlapse122/odd-realities-protocol';

import type { FeatureCore } from './core';
import type { ConsoleController } from './console-controller';
import {
  idleOfflinePairing,
  type CalendarEventState,
  type WeatherState,
} from './types';

export class ToolsController {
  private offlineTimer: DeviceTimer | null = null;
  private offlineDeadline = 0;
  private offlineRun = 0;
  private offlineG2Started = false;
  private offlineLeftStarted = false;
  private offlineR1Started = false;
  private offlineBindAttempted = false;

  constructor(
    private readonly core: FeatureCore,
    private readonly console: ConsoleController,
  ) {
    core.registerHooks({
      cancelRole: (role) => {
        if (role === 'g2_r' || role === 'r1') {
          // Offline pairing owns its own polling loop and cancels explicitly.
        }
      },
      cancelAll: () => {
        this.clearOfflineTimer();
      },
      onDispose: () => {
        this.clearOfflineTimer();
      },
      onReset: () => {
        this.clearOfflineTimer();
        this.offlineG2Started = false;
        this.offlineR1Started = false;
        this.offlineBindAttempted = false;
        this.core.update((state) => ({
          ...state,
          offlinePairing: idleOfflinePairing(),
        }));
      },
    });
  }

  private clearOfflineTimer(): void {
    this.offlineRun += 1;
    this.offlineTimer = this.core.cancelTimer(this.offlineTimer);
  }

  async mockTranslate(input: string, target: string): Promise<void> {
    const normalizedTarget = target.trim().toLowerCase();
    if (normalizedTarget.length === 0) {
      this.core.setFeedback('tools', false, 'Enter a target language');
      return;
    }
    const output = MockBackend.translate(input, normalizedTarget);
    this.core.update((state) => ({
      ...state,
      lastTranslation: { input, output, target: normalizedTarget },
    }));
    this.core.persist();
    this.core.logSys(
      'TRANSLATE',
      'TRANSLATE_LOCAL',
      `Local translation [${normalizedTarget}]: ${output.slice(0, 80)}`,
    );
    this.core.setFeedback('tools', true, `Translated to ${normalizedTarget.toUpperCase()}`);
  }

  async mockAddNote(title: string, body: string): Promise<void> {
    const trimmedBody = body.trim();
    if (trimmedBody.length === 0) {
      this.core.logSys('MOCK', 'NOTE_EMPTY', 'Enter note content');
      this.core.setFeedback('tools', false, 'Enter note content');
      return;
    }
    const trimmedTitle = title.trim() || 'Untitled';
    this.core.update((state) => {
      const nextId = state.notes.reduce((max, note) => Math.max(max, note.id), 0) + 1;
      return {
        ...state,
        notes: [{ id: nextId, title: trimmedTitle, body: trimmedBody }, ...state.notes],
      };
    });
    this.core.persist();
    this.core.logSys('MOCK', 'NOTE_SAVED', `Note saved: ${trimmedTitle}`);
    this.core.setFeedback('tools', true, `Note saved: ${trimmedTitle}`);
  }

  async mockDeleteNote(id: number): Promise<void> {
    this.core.update((state) => ({
      ...state,
      notes: state.notes.filter((note) => note.id !== id),
    }));
    this.core.persist();
    this.core.logSys('MOCK', 'NOTE_DELETED', `Note deleted: id=${id}`);
    this.core.setFeedback('tools', true, 'Note deleted');
  }

  async mockShowNote(id: number): Promise<void> {
    const note = this.core.state.notes.find((entry) => entry.id === id);
    if (note === undefined) {
      this.core.setFeedback('tools', false, 'Note not found');
      return;
    }
    await this.sendTextToGlasses(`Notes · ${note.title}`, note.body);
  }

  async mockAddQuickItem(text: string): Promise<void> {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      this.core.setFeedback('tools', false, 'Enter a quick list item');
      return;
    }
    this.core.update((state) => {
      const nextId = state.quicklist.reduce((max, item) => Math.max(max, item.id), 0) + 1;
      return {
        ...state,
        quicklist: [...state.quicklist, { id: nextId, text: trimmed, done: false }],
      };
    });
    this.core.persist();
    this.core.logSys('MOCK', 'QUICKLIST_ADDED', `Quicklist item added: ${trimmed}`);
    this.core.setFeedback('tools', true, 'Quick list item added');
  }

  async mockToggleQuickItem(id: number): Promise<void> {
    this.core.update((state) => ({
      ...state,
      quicklist: state.quicklist.map((item) =>
        item.id === id ? { ...item, done: !item.done } : item,
      ),
    }));
    this.core.persist();
    this.core.setFeedback('tools', true, 'Quick list item updated');
  }

  async mockShowQuicklist(): Promise<void> {
    const text = MockBackend.quicklistText(this.core.state.quicklist);
    await this.sendTextToGlasses('Quicklist', text);
  }

  async mockRefreshBriefing(): Promise<void> {
    const weather = MockBackend.weather();
    const events = MockBackend.calendar().map((event) => ({ ...event }));
    this.core.update((state) => ({ ...state, weather, events }));
    this.core.persist();
    this.core.logSys(
      'MOCK',
      'BRIEFING_REFRESHED',
      `Weather/schedule (mock) refreshed: ${weather.city} ${weather.tempC}°C, schedule ${events.length}`,
    );
    this.core.setFeedback('tools', true, 'Briefing data refreshed');
  }

  async mockShowBriefing(): Promise<void> {
    const briefing = MockBackend.briefingText(this.core.state.weather, this.core.state.events);
    await this.sendTextToGlasses("Today's briefing", briefing);
  }

  async setWeather(weather: WeatherState): Promise<void> {
    if (weather.city.trim().length === 0 || weather.condition.trim().length === 0) {
      this.core.setFeedback('tools', false, 'Weather city and condition are required');
      return;
    }
    if (!Number.isFinite(weather.tempC)) {
      this.core.setFeedback('tools', false, 'Weather temperature must be a number');
      return;
    }
    const next: WeatherState = {
      city: weather.city.trim(),
      tempC: Math.trunc(weather.tempC),
      condition: weather.condition.trim(),
      icon: Number.isFinite(weather.icon) ? Math.trunc(weather.icon) : 0,
    };
    this.core.update((state) => ({ ...state, weather: next }));
    this.core.persist();
    this.core.logSys('MOCK', 'WEATHER_EDITED', `Weather edited: ${next.city} ${next.tempC}°C ${next.condition}`);
    this.core.setFeedback('tools', true, 'Weather updated');
  }

  async addCalendarEvent(event: CalendarEventState): Promise<void> {
    if (event.title.trim().length === 0) {
      this.core.setFeedback('tools', false, 'Event title is required');
      return;
    }
    const next: CalendarEventState = {
      title: event.title.trim(),
      time: event.time.trim(),
      location: event.location.trim(),
    };
    this.core.update((state) => ({ ...state, events: [...state.events, next] }));
    this.core.persist();
    this.core.logSys('MOCK', 'EVENT_ADDED', `Calendar event added: ${next.title}`);
    this.core.setFeedback('tools', true, 'Calendar event added');
  }

  async removeCalendarEvent(index: number): Promise<void> {
    if (!Number.isInteger(index) || index < 0 || index >= this.core.state.events.length) {
      this.core.setFeedback('tools', false, 'Calendar event index is out of range');
      return;
    }
    this.core.update((state) => ({
      ...state,
      events: state.events.filter((_, current) => current !== index),
    }));
    this.core.persist();
    this.core.setFeedback('tools', true, 'Calendar event removed');
  }

  async sendTextToGlasses(title: string, body: string): Promise<void> {
    if (!this.core.g2Ready()) {
      this.core.logSys('TOOL', 'TOOL_NO_G2', 'No G2 connected; cannot display on glasses');
      this.core.setFeedback('tools', false, 'No G2 connected; cannot display on glasses');
      return;
    }
    await this.console.g2EvenHubShow(title.slice(0, 28), body.slice(0, 420));
    if (this.core.state.evenHub.lastError === null) {
      this.core.logSys('TOOL', 'TOOL_TEXT_SHOWN', `Shown on G2 glasses: ${title}`);
      this.core.setFeedback('tools', true, `Shown on G2 glasses: ${title}`);
    }
  }

  g2SendRingInfo(): Promise<void> {
    return this.core.enqueueG2('Send RING_INFO', 'tools', async (record) => {
      const snapshot = this.core.getSnapshot();
      const r1 = snapshot.r1.link;
      const address = r1.device?.address ?? this.core.state.ownership.pairedRingAddress;
      const name = r1.device?.name ?? this.core.state.ownership.pairedRingName;
      const mac = RingProtocol.macBytesReversedOrNull(address);
      const connectRing = r1.ready || r1.connected;
      const body = DevCfgProto.ringInfo(connectRing, mac, name);
      const outcome = await this.core.sendDevCfg(
        record,
        DevCfgCmd.RING_INFO,
        DevCfgCmd.FIELD_RING_INFO,
        body,
        true,
        'G2_RING_INFO_TX',
        `DevCfg RING_INFO connect=${connectRing} name="${name ?? ''}"`,
      );
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('tools', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.logSys('G2', 'RING_INFO_SENT', 'RING_INFO sent (reported R1 connection state to glasses)');
      this.core.setFeedback('tools', true, 'RING_INFO sent');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  private async tryUnbond(address: string | null): Promise<string> {
    if (address === null || address.trim().length === 0) return 'OS bond removal unavailable (no address)';
    const unbond = this.core.sessionControl?.unbond;
    if (unbond === undefined) return 'OS bond removal unavailable/already absent';
    try {
      const result = await unbond(address);
      if (result.removed === true) return 'OS SMP bond removal requested';
      if (result.supported === false) return `OS bond removal unavailable (${result.reason ?? 'unsupported'})`;
      return `OS bond removal unavailable/already absent (${result.reason ?? 'not removed'})`;
    } catch (error) {
      return `OS bond removal failed: ${errorMessageOf(error)}`;
    }
  }

  async ringUnpair(): Promise<void> {
    this.core.logSys(
      'R1',
      'R1_UNPAIR',
      'R1 unpair: clearing local connection/binding/OS bonding + G2 UNPAIR(dev=RING) — offline unpair',
    );
    const snapshot = this.core.getSnapshot();
    const mac = snapshot.r1.link.device?.address ?? this.core.state.ownership.pairedRingAddress;
    const bondText = await this.tryUnbond(mac);
    this.core.logSys('R1', 'R1_UNPAIR_BOND', bondText);
    this.core.update((state) => ({
      ...state,
      ownership: {
        ...state.ownership,
        pairedRingAddress: null,
        pairedRingName: null,
        linkedToGlasses: false,
      },
    }));
    this.core.persist();
    if (this.core.g2Ready()) {
      await this.core.enqueueG2(
        'Unpair R1 via G2',
        'pairing',
        async (record) => {
          const body = DevCfgProto.unpairInfo(
            DeviceKind.RING,
            RingProtocol.macBytesReversedOrNull(mac),
          );
          const outcome = await this.core.sendDevCfg(
            record,
            DevCfgCmd.UNPAIR,
            DevCfgCmd.FIELD_UNPAIR,
            body,
            true,
            'G2_UNPAIR_RING_TX',
            `DevCfg UNPAIR dev=RING mac=${mac ?? '-'}`,
          );
          if (!this.core.isCurrent(record)) return okOutcome(undefined);
          if (!outcome.ok) this.core.setFeedback('pairing', false, outcome.error.message);
          return okOutcome(undefined);
        },
        { internal: true, silentPrecheck: true },
      );
    }
    const disconnect = this.core.sessionControl?.disconnect;
    if (disconnect !== undefined) {
      try {
        await disconnect('r1');
      } catch (error) {
        this.core.logSys('R1', 'R1_DISCONNECT_FAILED', `R1 disconnect failed: ${errorMessageOf(error)}`);
      }
    }
    this.core.update((state) => ({
      ...state,
      offlinePairing: {
        ...state.offlinePairing,
        active: false,
        r1Bonded: false,
        ...(state.offlinePairing.active ? { status: 'Canceled', step: 'Idle' } : {}),
      },
    }));
    this.core.setFeedback('pairing', true, 'R1 unpair requested');
  }

  g2UnpairRing(): Promise<void> {
    return this.ringUnpair();
  }

  g2UnpairGlasses(): Promise<void> {
    return this.core.enqueueG2('Unpair G2', 'tools', async (record) => {
      const outcome = await this.core.sendDevCfg(
        record,
        DevCfgCmd.UNPAIR,
        DevCfgCmd.FIELD_UNPAIR,
        DevCfgProto.unpairInfo(DeviceKind.GLASSES),
        true,
        'G2_UNPAIR_TX',
        'DevCfg UNPAIR dev=GLASSES',
      );
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('tools', false, outcome.error.message);
        return okOutcome(undefined);
      }
      const snapshot = this.core.getSnapshot();
      const address = snapshot.g2.right.device?.address
        ?? this.core.state.ownership.lastDeviceAddress
        ?? snapshot.g2.left.device?.address
        ?? null;
      const bondText = await this.tryUnbond(address);
      this.core.logSys('G2', 'G2_UNPAIR_BOND', bondText);
      this.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          lastDeviceName: null,
          lastDeviceAddress: null,
          lastDeviceFamily: null,
        },
        offlinePairing: idleOfflinePairing(),
      }));
      this.core.persist();
      this.core.logSys('G2', 'G2_UNPAIR_SENT', 'G2 unpair command sent (cleared local storage/OS bonding)');
      this.core.setFeedback('tools', true, 'G2 unpair command sent');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  g2RetryAuth(): Promise<void> {
    const retry = this.core.sessionControl?.retryG2Auth;
    if (retry === undefined) {
      this.core.rejectLocal(
        'tools',
        'session_control_unavailable',
        'G2 auth retry requires session control',
        'G2_AUTH_RETRY_UNAVAILABLE',
      );
      return Promise.resolve();
    }
    return retry()
      .then(() => {
        this.core.setFeedback('tools', true, 'G2 auth retry requested');
      })
      .catch((error) => {
        this.core.setFeedback('tools', false, `G2 auth retry failed: ${errorMessageOf(error)}`);
      });
  }

  disconnectG2(): Promise<void> {
    const disconnect = this.core.sessionControl?.disconnect;
    if (disconnect === undefined) {
      this.core.rejectLocal('tools', 'session_control_unavailable', 'Disconnect G2 requires session control', 'DISCONNECT_UNAVAILABLE');
      return Promise.resolve();
    }
    return Promise.all([disconnect('g2_r'), disconnect('g2_l')])
      .then(() => {
        this.core.setFeedback('tools', true, 'G2 disconnected');
      })
      .catch((error) => {
        this.core.setFeedback('tools', false, `G2 disconnect failed: ${errorMessageOf(error)}`);
      });
  }

  disconnectR1(): Promise<void> {
    const disconnect = this.core.sessionControl?.disconnect;
    if (disconnect === undefined) {
      this.core.rejectLocal('tools', 'session_control_unavailable', 'Disconnect R1 requires session control', 'DISCONNECT_UNAVAILABLE');
      return Promise.resolve();
    }
    return disconnect('r1')
      .then(() => {
        this.core.setFeedback('tools', true, 'R1 disconnected');
      })
      .catch((error) => {
        this.core.setFeedback('tools', false, `R1 disconnect failed: ${errorMessageOf(error)}`);
      });
  }

  startOfflinePairing(): Promise<void> {
    const control = this.core.sessionControl;
    if (control === null || control.startScan === undefined || control.connect === undefined) {
      this.core.rejectLocal(
        'pairing',
        'offline_pairing_unavailable',
        'Offline pairing requires session scan and connect control',
        'OFFLINE_PAIRING_UNAVAILABLE',
      );
      return Promise.resolve();
    }
    this.clearOfflineTimer();
    this.offlineG2Started = this.core.getSnapshot().g2.right.ready;
    this.offlineLeftStarted = this.core.getSnapshot().g2.left.ready;
    this.offlineR1Started = this.core.r1Ready();
    this.offlineBindAttempted = false;
    this.offlineDeadline = deviceClock.now() + this.core.offlinePairingTimeoutMs;
    this.core.update((state) => ({
      ...state,
      offlinePairing: {
        active: true,
        status: 'Scanning for G2/R1...',
        step: 'BLE scan',
        g2Ready: state.offlinePairing.g2Ready,
        r1Ready: state.offlinePairing.r1Ready,
        r1Bonded: state.offlinePairing.r1Bonded,
      },
    }));
    this.core.logSys(
      'PAIR',
      'OFFLINE_PAIRING_START',
      'Offline pairing started — connecting G2 (local AUTH) + R1 (SMP bonding+pairAuth) without Even app/internet',
    );
    control.startScan();
    this.scheduleOfflineTick();
    return Promise.resolve();
  }

  private scheduleOfflineTick(): void {
    this.offlineTimer = this.core.schedule(() => {
      this.offlineTimer = null;
      void this.runOfflineTick();
    }, this.core.offlinePairingPollMs);
  }

  private bindingReady(): boolean {
    const snapshot = this.core.getSnapshot();
    const capabilities = snapshot.capabilities;
    if (capabilities === null) return false;
    if (capabilities.backend !== 'hardware') return this.core.r1Ready() && evaluateG2Binding(snapshot).available;
    if (!capabilities.macAddress || !capabilities.bondControl) return false;
    if (!snapshot.g2.right.device?.address || !snapshot.g2.left.device?.address) return false;
    return this.core.r1Ready();
  }

  private async runOfflineTick(): Promise<void> {
    const state = this.core.state.offlinePairing;
    if (this.core.disposed || !state.active) return;
    const snapshot = this.core.getSnapshot();
    const g2Ready = snapshot.g2.right.ready;
    const r1Ready = this.core.r1Ready();
    const control = this.core.sessionControl;
    if (!this.offlineG2Started && !g2Ready) {
      const device = snapshot.scan.devices.find((entry) => entry.role === 'g2_r');
      if (device !== undefined && control?.connect !== undefined) {
        this.offlineG2Started = true;
        this.updateOfflineProgress('G2 connect/AUTH request', g2Ready, r1Ready);
        void control.connect('g2_r', device).catch(() => {});
      }
    }
    const modeled = snapshot.capabilities?.modeledRingBinding === true;
    if (modeled && !this.offlineLeftStarted) {
      const left = snapshot.scan.devices.find((entry) => entry.role === 'g2_l');
      if (left !== undefined && control?.connect !== undefined) {
        this.offlineLeftStarted = true;
        void control.connect('g2_l', left).catch(() => {});
      }
    }
    if (!this.offlineR1Started && !r1Ready) {
      const device = snapshot.scan.devices.find(
        (entry) => entry.role === 'r1' && !entry.name.toUpperCase().includes('DFUTARG'),
      );
      if (device !== undefined && control?.connect !== undefined) {
        this.offlineR1Started = true;
        this.updateOfflineProgress(modeled ? 'R1 modeled pairing' : 'R1 connect/SMP bonding request', g2Ready, r1Ready);
        void control.connect('r1', device).catch(() => {});
      }
    }
    if (g2Ready && r1Ready && (!modeled || snapshot.g2.left.ready)) {
      let confirmed = false;
      if (!this.offlineBindAttempted && (modeled || !this.core.state.ownership.linkedToGlasses) && this.bindingReady()) {
        this.offlineBindAttempted = true;
        const run = this.offlineRun;
        const binding = this.console.ringBindToGlasses();
        if (snapshot.capabilities?.backend === 'renode') {
          this.updateOfflineProgress('Waiting for R1 firmware binding acknowledgement', g2Ready, r1Ready);
          confirmed = await binding;
          if (run !== this.offlineRun || this.core.disposed) return;
        }
      }
      control?.stopScan?.();
      const linked = snapshot.capabilities?.backend === 'renode'
        ? confirmed : this.core.state.ownership.linkedToGlasses;
      const status = linked
        ? 'Complete: G2 + R1 offline pairing/binding'
        : 'G2 + R1 connected (waiting for G2 binding)';
      this.finishOfflinePairing(status, false);
      return;
    }
    if (deviceClock.now() >= this.offlineDeadline) {
      control?.stopScan?.();
      const status = g2Ready && r1Ready
        ? 'Partial: G2 right and R1 connected (G2 left not ready)'
        : g2Ready
        ? 'Partial: only G2 connected (R1 not found)'
        : r1Ready
          ? 'Partial: only R1 connected (G2 not found)'
          : 'Timed out: no devices found';
      this.finishOfflinePairing(status, true);
      return;
    }
    if (this.offlineG2Started && this.offlineR1Started && (!modeled || this.offlineLeftStarted)) control?.stopScan?.();
    this.updateOfflineProgress(state.step, g2Ready, r1Ready);
    this.scheduleOfflineTick();
  }

  private updateOfflineProgress(step: string, g2Ready: boolean, r1Ready: boolean): void {
    this.core.update((state) => ({
      ...state,
      offlinePairing: {
        ...state.offlinePairing,
        step: step.length > 0 ? step : state.offlinePairing.step,
        g2Ready,
        r1Ready,
        status: state.offlinePairing.active
          ? `Connecting (${step || state.offlinePairing.step})`
          : state.offlinePairing.status,
      },
    }));
  }

  private finishOfflinePairing(status: string, timedOut: boolean): void {
    this.clearOfflineTimer();
    const snapshot = this.core.getSnapshot();
    const g2Ready = snapshot.g2.right.ready;
    const r1Ready = this.core.r1Ready();
    this.core.update((state) => ({
      ...state,
      offlinePairing: {
        ...state.offlinePairing,
        active: false,
        status,
        g2Ready,
        r1Ready,
        step: g2Ready && r1Ready ? 'Complete' : 'Idle',
      },
    }));
    this.core.logSys(
      'PAIR',
      'OFFLINE_PAIRING_RESULT',
      `Offline pairing result: ${status} — no Even app/internet needed`,
    );
    this.core.setFeedback('pairing', !timedOut, status);
  }

  cancelOfflinePairing(): Promise<void> {
    this.clearOfflineTimer();
    this.core.sessionControl?.stopScan?.();
    this.core.update((state) => ({
      ...state,
      offlinePairing: {
        ...state.offlinePairing,
        active: false,
        status: 'Canceled',
        step: 'Idle',
      },
    }));
    this.core.logSys('PAIR', 'OFFLINE_PAIRING_CANCELED', 'Offline pairing canceled');
    this.core.setFeedback('pairing', true, 'Offline pairing canceled');
    return Promise.resolve();
  }
}
