import {
  type R1FeatureMessage,
  evaluateG2Binding,
  ResponseWaiterSet,
  type ActiveLink,
  bytesToHex,
  failOutcome,
  okOutcome,
  type DeviceTimer,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  DevCfgCmd,
  DevCfgProto,
  EvenHubImage,
  EvenHubProto,
  G2Sid,
  RingProtocol,
  systemTime,
  type EvenHubEvent,
  type EvenHubImageTile,
  type PageImage,
} from '@hyperlapse122/odd-realities-protocol';

import type { FeatureCore } from './core';
import { parseStrictHex } from './hex';
import { idleEvenHub } from './types';

const EVENHUB_IMAGE_SESSION_START = 100;
const EVENHUB_PAGE_SESSION_START = 1;
/** The ring reports its binding once the glasses have found and joined it, which takes them longer than an answer. */
const RING_BINDING_WAITS = 10;

function pageImagesFor(tiles: readonly EvenHubImageTile[]): PageImage[] {
  return tiles.map((tile, index) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.height,
    id: 10 + index,
    name: `img${index}`,
  }));
}

export class ConsoleController {
  private readonly evenHubWaiters: ResponseWaiterSet<EvenHubEvent, number>;
  private readonly ringBindingWaiters: ResponseWaiterSet<R1FeatureMessage['packet']>;
  private heartbeatTimer: DeviceTimer | null = null;
  private heartbeatCounter = 0;
  private imageRunId = 0;
  private imageSessionSeq = EVENHUB_IMAGE_SESSION_START;
  private pageSessionSeq = EVENHUB_PAGE_SESSION_START;
  private imageTiles: EvenHubImageTile[] = [];
  private imageTitle = 'Image';

  constructor(private readonly core: FeatureCore) {
    this.evenHubWaiters = new ResponseWaiterSet(core.evenHubTimeoutMs);
    this.ringBindingWaiters = new ResponseWaiterSet(core.evenHubTimeoutMs * RING_BINDING_WAITS);
    core.registerHooks({
      cancelRole: (role, code, message) => {
        this.evenHubWaiters.cancelRole(role, code, message);
        this.ringBindingWaiters.cancelRole(role, code, message);
        if (role === 'g2_r') this.cancelG2Work();
      },
      cancelAll: (code, message) => {
        this.evenHubWaiters.cancelAll(code, message);
        this.ringBindingWaiters.cancelAll(code, message);
        this.cancelG2Work();
      },
      onDispose: () => {
        this.evenHubWaiters.cancelAll('disposed', 'Feature was disposed');
        this.ringBindingWaiters.cancelAll('disposed', 'Feature was disposed');
        this.cancelG2Work();
      },
      onReset: () => {
        this.evenHubWaiters.cancelAll('reset', 'Feature was reset');
        this.ringBindingWaiters.cancelAll('reset', 'Feature was reset');
        this.cancelG2Work();
        this.imageTiles = [];
        this.imageTitle = 'Image';
        this.core.update((state) => ({
          ...state,
          evenHub: idleEvenHub(),
          rawConsole: {
            lastInputError: null,
            lastTxKind: null,
            lastTxBytes: null,
            status: null,
          },
        }));
      },
    });
  }

  /** The G2 link that held the page is gone, so the page is gone too. */
  private cancelG2Work(): void {
    this.imageRunId += 1;
    this.heartbeatTimer = this.core.cancelTimer(this.heartbeatTimer);
    this.core.update((state) => (
      state.evenHub.pageOpen ? { ...state, evenHub: { ...state.evenHub, pageOpen: false } } : state
    ));
  }

  evenHubPageOpen(): boolean {
    return this.core.state.evenHub.pageOpen;
  }

  private clearHeartbeat(): void {
    this.heartbeatTimer = this.core.cancelTimer(this.heartbeatTimer);
  }

  private startHeartbeat(record: ActiveLink): void {
    this.clearHeartbeat();
    const interval = this.core.evenHubHeartbeatMs;
    if (interval <= 0) return;
    const scheduleNext = (): void => {
      this.heartbeatTimer = this.core.schedule(() => {
        this.heartbeatTimer = null;
        if (
          this.core.disposed
          || !this.core.state.evenHub.pageOpen
          || !this.core.isCurrent(record)
        ) {
          return;
        }
        void this.sendHeartbeat(record).then((ok) => {
          if (
            ok
            && this.core.state.evenHub.pageOpen
            && this.core.isCurrent(record)
            && !this.core.disposed
          ) {
            scheduleNext();
          }
        });
      }, interval);
    };
    scheduleNext();
  }

  private async sendHeartbeat(record: ActiveLink): Promise<boolean> {
    const outcome = await this.core.enqueueG2(
      'EvenHub heartbeat',
      'console',
      async (active) => {
        this.heartbeatCounter = (this.heartbeatCounter + 1) & 0xff;
        const magic = this.core.g2Link.fireAndForgetMagic();
        const payload = EvenHubProto.heartbeat(this.heartbeatCounter, magic);
        const write = await this.core.writeG2(active, G2Sid.UI_EVENHUB, payload, {
          syncBoth: true,
          label: 'G2_EVENHUB_HEARTBEAT_TX',
          summary: `EvenHub heartbeat cnt=${this.heartbeatCounter} magic=${magic}`,
        });
        return write.ok ? okOutcome(true) : failOutcome(write.error.code, write.error.message, write.error.retryable);
      },
      { internal: true, silentPrecheck: true },
    );
    return outcome.ok && outcome.value === true && this.core.isCurrent(record);
  }

  g2EvenHubShow(title: string, body: string): Promise<void> {
    return this.showTextPage(title, body).then(() => undefined);
  }

  async showTextPage(title: string, body: string): Promise<boolean> {
    const result = await this.core.enqueueG2('Show G2 display', 'console', async (record) => {
      const magic = this.core.g2Link.fireAndForgetMagic();
      const payload = EvenHubProto.createPage(title, body, magic);
      this.core.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, lastError: null },
      }));
      let outcome = await this.core.writeG2(record, G2Sid.UI_EVENHUB, payload, {
        syncBoth: true,
        label: 'G2_EVENHUB_CREATE_TX',
        summary: `EvenHub createPage title="${title}" body=${body.length}B magic=${magic}`,
      });
      const created = outcome.ok;
      // Firmware ignores CREATE_PAGE for an already mounted widget, even after a phone reconnect.
      if (this.core.getSnapshot().capabilities?.backend === 'renode') {
        for (const [id, name, text] of [
          [EvenHubProto.NAV_CONTAINER_ID, 'nav', title],
          [EvenHubProto.BODY_CONTAINER_ID, 'body', body],
        ] as const) {
          if (!outcome.ok || !this.core.isCurrent(record)) break;
          const update = EvenHubProto.textUpdate(text, this.core.g2Link.fireAndForgetMagic(), id, name);
          outcome = await this.core.writeG2(record, G2Sid.UI_EVENHUB, update, {
            syncBoth: true,
            label: 'G2_EVENHUB_TEXT_TX',
            summary: `EvenHub refresh ${name}`,
          });
        }
      }
      if (!this.core.isCurrent(record)) return okOutcome(false);
      if (!outcome.ok) {
        this.core.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            pageOpen: created || state.evenHub.pageOpen,
            lastError: this.core.host.clean(outcome.error.message),
          },
        }));
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(false);
      }
      this.core.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, pageOpen: true },
      }));
      this.startHeartbeat(record);
      this.core.setFeedback('console', true, 'Display shown on G2');
      return okOutcome(true);
    });
    return result.ok && result.value;
  }

  g2EvenHubUpdate(body: string): Promise<void> {
    return this.core.enqueueG2('Update G2 display', 'console', async (record) => {
      const magic = this.core.g2Link.fireAndForgetMagic();
      const pageOpen = this.core.state.evenHub.pageOpen;
      const payload = pageOpen
        ? EvenHubProto.textUpdate(body, magic)
        : EvenHubProto.createPage('Odd Realities', body, magic);
      const label = pageOpen ? 'G2_EVENHUB_TEXT_TX' : 'G2_EVENHUB_CREATE_TX';
      const outcome = await this.core.writeG2(record, G2Sid.UI_EVENHUB, payload, {
        syncBoth: true,
        label,
        summary: pageOpen
          ? `EvenHub textUpdate body=${body.length}B magic=${magic}`
          : `EvenHub createPage fallback title="Odd Realities" body=${body.length}B magic=${magic}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            lastError: this.core.host.clean(outcome.error.message),
          },
        }));
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(undefined);
      }
      if (!pageOpen) {
        this.core.update((state) => ({
          ...state,
          evenHub: { ...state.evenHub, pageOpen: true, lastError: null },
        }));
        this.startHeartbeat(record);
      }
      this.core.setFeedback('console', true, 'Display updated');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  g2EvenHubClose(): Promise<void> {
    return this.core.enqueueG2('Close G2 display', 'console', async (record) => {
      const magic = this.core.g2Link.fireAndForgetMagic();
      const payload = EvenHubProto.shutdown(magic, 0);
      const outcome = await this.core.writeG2(record, G2Sid.UI_EVENHUB, payload, {
        syncBoth: true,
        label: 'G2_EVENHUB_CLOSE_TX',
        summary: `EvenHub shutdown exitMode=0 magic=${magic}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            lastError: this.core.host.clean(outcome.error.message),
          },
        }));
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.clearHeartbeat();
      this.core.update((state) => ({
        ...state,
        evenHub: { ...state.evenHub, pageOpen: false },
      }));
      this.core.setFeedback('console', true, 'Display closed');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  private waitForEvenHubAck(record: ActiveLink, expectedField: number, label: string) {
    return this.evenHubWaiters.wait({
      role: record.role,
      epoch: record.epoch,
      generation: record.generation,
      tag: expectedField,
      timeoutMessage: `Timed out waiting for EvenHub ack field ${expectedField}`,
      cancelMessage: `${label} waiter cancelled`,
      matches: (event) => event.responseField === expectedField,
    });
  }

  /** Sends one EvenHub request under a reserved magic, retrying once; null when it never succeeds. */
  private async awaitEvenHubAck(
    record: ActiveLink,
    expectedField: number,
    request: (magic: number) => { readonly payload: Uint8Array; readonly summary: string },
    label: string,
    isCancelled: () => boolean,
  ): Promise<EvenHubEvent | null> {
    const reserved = await this.core.g2Link.withMagic(async (magic) => {
      const { payload, summary } = request(magic);
      return okOutcome(await this.sendEvenHubWithRetry(record, expectedField, payload, label, summary, isCancelled));
    });
    if (reserved.ok) return reserved.value;
    this.core.logSys('HUB', 'EVENHUB_SEND_FAILED', `${label} send failed: ${reserved.error.code}`);
    return null;
  }

  private async sendEvenHubWithRetry(
    record: ActiveLink,
    expectedField: number,
    payload: Uint8Array,
    label: string,
    summary: string,
    isCancelled: () => boolean,
  ): Promise<EvenHubEvent | null> {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (isCancelled() || !this.core.isCurrent(record)) return null;
      const waiter = this.waitForEvenHubAck(record, expectedField, label);
      try {
        const write = await this.core.writeG2(record, G2Sid.UI_EVENHUB, payload, {
          syncBoth: true,
          label,
          summary: `${summary} attempt ${attempt}/2`,
        });
        if (!write.ok) {
          if (write.error.code === 'stale_operation' || write.error.code === 'disposed') return null;
          this.core.logSys('HUB', 'EVENHUB_SEND_FAILED', `${label} send failed: ${write.error.code}`);
          await this.core.delay(this.core.retryDelayMs);
          continue;
        }
        const outcome = await waiter.promise;
        if (outcome.ok) return outcome.value;
        if (outcome.error.code === 'cancelled' || outcome.error.code === 'disposed') return null;
        if (outcome.error.code === 'g2_result_code') {
          this.core.logSys('HUB', 'EVENHUB_REJECTED', `${label}: ${outcome.error.message}`);
          return null;
        }
        this.core.logSys(
          'HUB',
          'EVENHUB_ACK_TIMEOUT',
          `${label} response timeout (attempt ${attempt}/2)`,
        );
        await this.core.delay(this.core.retryDelayMs);
      } finally {
        waiter.cancel();
      }
    }
    return null;
  }

  showSampleImage(): Promise<void> {
    const tiles = EvenHubImage.argbToPageTiles(
      EvenHubImage.samplePixels(576, 256),
      576,
      256,
    );
    return this.runImage('Test image', tiles, false);
  }

  rebuildImage(): Promise<void> {
    if (this.imageTiles.length === 0) {
      this.core.logSys('HUB', 'EVENHUB_REBUILD_SKIPPED', 'No image page to rebuild');
      this.core.setFeedback('console', false, 'No image page to rebuild');
      return Promise.resolve();
    }
    return this.runImage(this.imageTitle, this.imageTiles, true);
  }

  private runImage(
    title: string,
    tiles: EvenHubImageTile[],
    rebuild: boolean,
  ): Promise<void> {
    return this.core.enqueueG2('EvenHub image', 'console', async (record) => {
      const runId = ++this.imageRunId;
      const isCancelled = (): boolean =>
        this.core.disposed
        || runId !== this.imageRunId
        || !this.core.isCurrent(record);
      const safeTitle = title.trim().length > 0 ? title : 'Image';
      this.imageTiles = tiles;
      this.imageTitle = safeTitle;
      this.core.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          imageStatus: rebuild ? 'REBUILD starting...' : 'Creating page...',
          imageTiles: tiles.length,
          imageBytes: 0,
          imageFragments: 0,
          imageTitle: safeTitle,
          lastAckField: null,
          lastAckCode: null,
          lastError: null,
        },
      }));
      const pageTitle = safeTitle.slice(0, 14);
      const pageImages = pageImagesFor(tiles);
      if (!rebuild && this.core.state.evenHub.pageOpen) {
        // The firmware ignores a page created over an open one.
        this.clearHeartbeat();
        await this.awaitEvenHubAck(
          record,
          12,
          (magic) => ({ payload: EvenHubProto.shutdown(magic, 0), summary: `EvenHub shutdown exitMode=0 magic=${magic}` }),
          'HUB_IMG_CLOSE_OPEN',
          isCancelled,
        );
      }
      const ack = await this.awaitEvenHubAck(
        record,
        rebuild ? 8 : 4,
        (magic) => rebuild
          ? {
              payload: EvenHubProto.rebuildImagePage(pageTitle, pageImages, magic),
              summary: `EvenHub rebuildImagePage title="${pageTitle}" magic=${magic}`,
            }
          : {
              payload: EvenHubProto.createImagePage(
                pageTitle,
                pageImages,
                EvenHubProto.PAGE_WIDGET_ID,
                ++this.pageSessionSeq,
                magic,
              ),
              summary: `EvenHub createImagePage title="${pageTitle}" tiles=${tiles.length} magic=${magic}`,
            },
        rebuild ? 'HUB_IMG_REBUILD' : 'HUB_IMG_CREATE',
        isCancelled,
      );
      if (isCancelled()) return okOutcome(undefined);
      if (ack === null || !ack.isSuccess) {
        this.core.logSys(
          'HUB',
          'EVENHUB_IMAGE_PAGE_FAILED',
          `${rebuild ? 'Image page REBUILD' : 'Image page create'} failed (ack=${ack?.responseError ?? 'none'})`,
        );
        this.core.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            imageStatus: rebuild ? 'REBUILD failed' : 'Page creation failed',
          },
        }));
        this.core.setFeedback('console', false, rebuild ? 'Image rebuild failed' : 'Image page creation failed');
        return okOutcome(undefined);
      }
      this.core.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          pageOpen: true,
          lastError: null,
          lastAckField: ack.responseField,
          lastAckCode: ack.responseError,
        },
      }));
      this.startHeartbeat(record);
      this.core.logSys(
        'HUB',
        rebuild ? 'EVENHUB_IMAGE_REBUILT_PAGE' : 'EVENHUB_IMAGE_PAGE_CREATED',
        rebuild
          ? `Image page REBUILD succeeded → resending tiles: '${safeTitle}'`
          : `Image page created: '${safeTitle}' ${tiles.length} tiles`,
      );
      const streamed = await this.streamImageTiles(record, tiles, isCancelled);
      if (isCancelled()) return okOutcome(undefined);
      if (streamed) {
        this.core.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            imageStatus: rebuild ? 'Rebuild complete' : `Image displayed (${tiles.length} tiles)`,
          },
        }));
        this.core.logSys(
          'HUB',
          rebuild ? 'EVENHUB_IMAGE_REBUILT' : 'EVENHUB_IMAGE_DISPLAYED',
          rebuild
            ? `EvenHub image rebuilt: '${safeTitle}'`
            : `EvenHub image displayed: '${safeTitle}'`,
        );
        this.core.setFeedback('console', true, rebuild ? 'Image rebuilt' : 'Sample image displayed');
      }
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  private async streamImageTiles(
    record: ActiveLink,
    tiles: EvenHubImageTile[],
    isCancelled: () => boolean,
  ): Promise<boolean> {
    let totalBytes = 0;
    let totalFragments = 0;
    const totalEstimate = tiles.reduce(
      (sum, tile) => sum + EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.MAX_FRAGMENT_SIZE).length,
      0,
    );
    for (const [index, tile] of tiles.entries()) {
      if (isCancelled()) return false;
      const containerId = 10 + index;
      const name = `img${index}`;
      const sessionId = ++this.imageSessionSeq;
      const fragments = EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.MAX_FRAGMENT_SIZE);
      this.core.logSys(
        'HUB',
        'EVENHUB_IMAGE_TILE',
        `Image tile ${index + 1}/${tiles.length} ${name} ${tile.width}x${tile.height} ${tile.bmp.length}B ${fragments.length}fragments`,
      );
      for (const fragment of fragments) {
        if (isCancelled()) return false;
        const ack = await this.awaitEvenHubAck(
          record,
          6,
          (magic) => ({
            payload: EvenHubProto.imageRawData(
              magic,
              containerId,
              name,
              sessionId,
              tile.bmp.length,
              0,
              fragment.index,
              fragment.data.length,
              fragment.data,
            ),
            summary: `EvenHub imageRawData container=${containerId} frag=${fragment.index} magic=${magic}`,
          }),
          'HUB_IMG',
          isCancelled,
        );
        if (isCancelled()) return false;
        if (ack === null || !ack.isSuccess) {
          this.core.logSys(
            'HUB',
            'EVENHUB_IMAGE_FRAGMENT_FAILED',
            `Image fragment failed container=${containerId} frag=${fragment.index} ack=${ack?.responseError ?? 'none'}`,
          );
          this.core.update((state) => ({
            ...state,
            evenHub: {
              ...state.evenHub,
              imageStatus: `Image send failed (container=${containerId} frag=${fragment.index})`,
            },
          }));
          this.core.setFeedback('console', false, 'Image send failed');
          return false;
        }
        totalBytes += fragment.data.length;
        totalFragments += 1;
        this.core.update((state) => ({
          ...state,
          evenHub: {
            ...state.evenHub,
            imageStatus: `Sending image ${totalFragments}/${totalEstimate} fragments`,
            imageBytes: totalBytes,
            imageFragments: totalFragments,
            lastAckField: ack.responseField,
            lastAckCode: ack.responseError,
          },
        }));
        await this.core.delay(this.core.fragmentDelayMs);
      }
    }
    return true;
  }

  g2SendRaw(hexText: string): Promise<void> {
    const parsed = parseStrictHex(hexText);
    if (!parsed.ok) {
      this.core.update((state) => ({
        ...state,
        rawConsole: {
          ...state.rawConsole,
          lastInputError: parsed.error,
          status: null,
        },
      }));
      this.core.setFeedback('console', false, parsed.error);
      return Promise.resolve();
    }
    const bytes = parsed.bytes;
    return this.core.enqueueG2('Send raw G2 frame', 'console', async (record) => {
      const outcome = await this.core.writeG2Raw(record, bytes);
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.update((state) => ({
          ...state,
          rawConsole: {
            lastInputError: null,
            lastTxKind: 'g2',
            lastTxBytes: bytes.length,
            status: `Raw write failed: ${outcome.error.message}`,
          },
        }));
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.update((state) => ({
        ...state,
        rawConsole: {
          lastInputError: null,
          lastTxKind: 'g2',
          lastTxBytes: bytes.length,
          status: `Sent ${bytes.length}B raw to G2`,
        },
      }));
      this.core.setFeedback('console', true, `Sent ${bytes.length}B raw to G2`);
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  ringSendRaw(hexText: string): Promise<void> {
    const parsed = parseStrictHex(hexText);
    if (!parsed.ok) {
      this.core.update((state) => ({
        ...state,
        rawConsole: {
          ...state.rawConsole,
          lastInputError: parsed.error,
          status: null,
        },
      }));
      this.core.setFeedback('console', false, parsed.error);
      return Promise.resolve();
    }
    const bytes = parsed.bytes;
    return this.core.enqueueR1('Send raw R1 frame', 'console', async (record) => {
      const outcome = await this.core.writeR1(record, bytes, {
        label: 'R1_RAW_TX',
        summary: `Raw R1 frame ${bytes.length}B`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.update((state) => ({
          ...state,
          rawConsole: {
            lastInputError: null,
            lastTxKind: 'r1',
            lastTxBytes: bytes.length,
            status: `Raw write failed: ${outcome.error.message}`,
          },
        }));
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.update((state) => ({
        ...state,
        rawConsole: {
          lastInputError: null,
          lastTxKind: 'r1',
          lastTxBytes: bytes.length,
          status: `Sent ${bytes.length}B raw to R1`,
        },
      }));
      this.core.setFeedback('console', true, `Sent ${bytes.length}B raw to R1`);
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  g2SendHeartbeatNow(): Promise<void> {
    return this.core.enqueueG2('G2 heartbeat', 'console', async (record) => {
      const outcome = await this.core.sendDevCfg(
        record,
        DevCfgCmd.BASE_HEARTBEAT,
        DevCfgCmd.FIELD_BASE_HEARTBEAT,
        DevCfgProto.emptyResultMessage(),
        false,
        'G2_HEARTBEAT_TX',
        'DevCfg BASE_HEARTBEAT',
      );
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.setFeedback('console', true, 'Heartbeat sent');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  ringTimeSync(): Promise<void> {
    return this.core.enqueueR1('R1 time sync', 'console', async (record) => {
      try {
        const time = systemTime(this.core.host.clock.date, this.core.host.clock.timeZone);
        const seq = this.core.nextR1Seq();
        const payload = RingProtocol.timeSync(seq, time.unixSec, time.timezoneHours);
        const outcome = await this.core.writeR1(record, payload, {
          label: 'R1_TIME_SYNC_TX',
          summary: `ring timeSync unix=${time.unixSec} tz=${time.timezoneHours}h seq=${seq}`,
        });
        if (!this.core.isCurrent(record)) return okOutcome(undefined);
        if (!outcome.ok) {
          this.core.setFeedback('console', false, outcome.error.message);
          return okOutcome(undefined);
        }
        this.core.logSys('R1', 'R1_TIME_SYNC_SENT', 'R1 time sync sent');
        this.core.setFeedback('console', true, 'R1 time sync sent');
        return okOutcome(undefined);
      } catch (error) {
        this.core.setFeedback('console', false, error instanceof Error ? error.message : String(error));
        return okOutcome(undefined);
      }
    }).then(() => undefined);
  }

  ringReadConfig(): Promise<void> {
    return this.core.enqueueR1('R1 read settings', 'console', async (record) => {
      const seq1 = this.core.nextR1Seq();
      const first = await this.core.writeR1(record, RingProtocol.config1Get(seq1), {
        label: 'R1_CFG1_TX',
        summary: `ring config1Get seq=${seq1}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!first.ok) {
        this.core.setFeedback('console', false, first.error.message);
        return okOutcome(undefined);
      }
      await this.core.delay(this.core.ringCommandDelayMs);
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      const seq2 = this.core.nextR1Seq();
      const second = await this.core.writeR1(record, RingProtocol.config2Get(seq2), {
        label: 'R1_CFG2_TX',
        summary: `ring config2Get seq=${seq2}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!second.ok) {
        this.core.setFeedback('console', false, second.error.message);
        return okOutcome(undefined);
      }
      this.core.setFeedback('console', true, 'R1 settings requests sent');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  ringStartHrv(): Promise<void> {
    return this.core.enqueueR1('R1 start HRV', 'console', async (record) => {
      const seq = this.core.nextR1Seq();
      const outcome = await this.core.writeR1(record, RingProtocol.hrvInit(seq), {
        label: 'R1_HRV_TX',
        summary: `ring hrvInit seq=${seq}`,
      });
      if (!this.core.isCurrent(record)) return okOutcome(undefined);
      if (!outcome.ok) {
        this.core.setFeedback('console', false, outcome.error.message);
        return okOutcome(undefined);
      }
      this.core.setFeedback('console', true, 'R1 HRV init sent');
      return okOutcome(undefined);
    }).then(() => undefined);
  }

  handleRingBindingReply({ epoch, generation, packet }: R1FeatureMessage): void {
    for (const waiter of this.ringBindingWaiters.matching('r1', epoch, generation, packet)) {
      waiter.settle(okOutcome(packet));
    }
  }

  private async confirmRenodeBinding(record: ActiveLink, right: string, left: string): Promise<boolean> {
    const seq = this.core.nextR1Seq();
    const waiter = this.ringBindingWaiters.wait({
      role: 'r1',
      epoch: record.epoch,
      generation: record.generation,
      tag: undefined,
      timeoutMessage: 'Timed out waiting for R1 binding acknowledgement',
      cancelMessage: 'R1 binding cancelled',
      matches: (packet) => packet.v2 && (packet.status & 1) !== 0
        && packet.seq === seq && packet.module === 1 && packet.cmd === 0 && packet.sub === 10,
    });
    try {
      const write = await this.core.writeR1(record, RingProtocol.linkToGlasses(right, left, seq), {
        label: 'R1_LINK_G2_TX',
        summary: 'ring linkToGlasses with synthetic lens addresses',
        redacted: true,
      });
      if (!write.ok) return false;
      const reply = await waiter.promise;
      return reply.ok && RingProtocol.isAckOk(reply.value.status);
    } finally {
      waiter.cancel();
    }
  }

  ringBindToGlasses(): Promise<boolean> {
    const snapshot = this.core.getSnapshot();
    const capabilities = snapshot.capabilities;
    if (capabilities === null) {
      this.core.rejectLocal('console', 'bind_unavailable', 'Ring binding requires transport capabilities', 'R1_BIND_REJECTED');
      return Promise.resolve(false);
    }
    if (capabilities.backend === 'hardware' && !capabilities.macAddress) {
      this.core.rejectLocal(
        'console',
        'bind_unavailable',
        'iOS exposes CoreBluetooth UUIDs, not MAC addresses; real R1-to-G2 binding is unavailable',
        'R1_BIND_REJECTED',
      );
      return Promise.resolve(false);
    }
    if (capabilities.backend === 'hardware' && !capabilities.bondControl) {
      this.core.rejectLocal('console', 'bind_unavailable', 'OS bonding is unavailable on this Android device', 'R1_BIND_REJECTED');
      return Promise.resolve(false);
    }
    if (capabilities.backend !== 'hardware') {
      const binding = evaluateG2Binding(snapshot);
      if (!binding.available) {
        this.core.rejectLocal('console', 'bind_unavailable', binding.detail, 'R1_BIND_REJECTED');
        return Promise.resolve(false);
      }
    }
    const rightMac = snapshot.g2.right.device?.address ?? null;
    const leftMac = snapshot.g2.left.device?.address ?? null;
    if (rightMac === null || leftMac === null) {
      this.core.rejectLocal(
        'console',
        'bind_unavailable',
        'both G2 right and left MAC addresses are required',
        'R1_BIND_REJECTED',
      );
      return Promise.resolve(false);
    }
    return this.core.enqueueR1('Bind ring to G2', 'console', async (record) => {
      if (capabilities.backend === 'renode') {
        const stillEligible = () => {
          const latest = this.core.getSnapshot();
          return this.core.isCurrent(record) && evaluateG2Binding(latest).available
            && latest.g2.right.device?.address === rightMac && latest.g2.left.device?.address === leftMac;
        };
        if (!stillEligible() || !await this.confirmRenodeBinding(record, rightMac, leftMac) || !stillEligible()) {
          if (this.core.isCurrent(record)) {
            this.core.setFeedback('console', false, 'R1 firmware binding could not be confirmed for the current lenses');
          }
          return okOutcome(false);
        }
      } else {
        let first: Uint8Array;
        try {
          first = RingProtocol.linkToGlasses(rightMac, leftMac, this.core.nextR1Seq());
        } catch (error) {
          this.core.rejectLocal('console', 'bind_invalid_mac', error instanceof Error ? error.message : String(error), 'R1_BIND_REJECTED');
          return okOutcome(false);
        }
        const firstOutcome = await this.core.writeR1(record, first, {
          label: 'R1_LINK_G2_TX',
          summary: `ring linkToGlasses R=${rightMac} L=${leftMac}`,
        });
        if (!this.core.isCurrent(record)) return okOutcome(false);
        await this.core.delay(this.core.ringCommandDelayMs);
        if (!this.core.isCurrent(record)) return okOutcome(false);
        let second: Uint8Array;
        try {
          second = RingProtocol.linkToGlasses(rightMac, leftMac, this.core.nextR1Seq());
        } catch (error) {
          this.core.rejectLocal('console', 'bind_invalid_mac', error instanceof Error ? error.message : String(error), 'R1_BIND_REJECTED');
          return okOutcome(false);
        }
        const secondOutcome = await this.core.writeR1(record, second, {
          label: 'R1_LINK_G2_TX',
          summary: `ring linkToGlasses R=${rightMac} L=${leftMac}`,
        });
        if (!this.core.isCurrent(record)) return okOutcome(false);
        if (!firstOutcome.ok && !secondOutcome.ok) {
          this.core.setFeedback('console', false, 'Ring binding request failed');
          return okOutcome(false);
        }
      }
      this.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          pairedRingAddress: record.device.address ?? state.ownership.pairedRingAddress,
          pairedRingName: record.device.name ?? state.ownership.pairedRingName,
          linkedToGlasses: true,
        },
        offlinePairing: {
          ...state.offlinePairing,
          r1Bonded: capabilities.backend === 'hardware',
          status:
            !state.offlinePairing.active && state.offlinePairing.status !== 'Idle'
              ? 'Complete: G2 + R1 offline pairing/binding'
              : state.offlinePairing.status,
          step: this.core.g2Ready() && this.core.r1Ready() ? 'Complete' : state.offlinePairing.step,
        },
      }));
      this.core.persist();
      this.core.logSys(
        'R1',
        'R1_BIND_REQUESTED',
        `Requested R1 ring binding to G2 (R=${rightMac}, L=${leftMac})`,
      );
      this.core.setFeedback('console', true, capabilities.backend === 'renode'
        ? 'R1 firmware confirmed modeled binding' : 'Ring binding requested');
      return okOutcome(true);
    }).then((outcome) => outcome.ok && outcome.value);
  }

  clearLogs(): void {
    if (this.core.disposed) return;
    this.core.host.apply((current) => ({ ...current, logs: [] }));
  }

  handleG2EvenHub(epoch: number, generation: number, payload: Uint8Array, current: boolean): void {
    if (!current) return;
    const event = EvenHubProto.parse(payload);
    const description = EvenHubProto.describeEvent(event);
    this.core.logRx(
      'HUB',
      'G2_EVENHUB_RX',
      `cmd=${event.cmd} magic=${event.magic} ${description ?? `payload=${payload.length}B`}`,
      bytesToHex(payload),
    );
    const responseField = event.responseField;
    const responseError = event.responseError;
    if (responseField !== null) {
      this.core.update((state) => ({
        ...state,
        evenHub: {
          ...state.evenHub,
          lastAckField: responseField,
          lastAckCode: responseError,
          ...(responseError !== null && !event.isSuccess
            ? {
                lastError: `EvenHub error code ${responseError} (field=${responseField}, expected=${EvenHubProto.successCodeForField(responseField)})`,
              }
            : {}),
        },
      }));
      if (responseError !== null && !event.isSuccess) {
        this.core.logSys(
          'HUB',
          'G2_EVENHUB_ERROR',
          `EvenHub error code ${responseError} (field=${responseField}, expected=${EvenHubProto.successCodeForField(responseField)})`,
        );
      }
    }
    const matched = this.evenHubWaiters.matching('g2_r', epoch, generation, event);
    for (const waiter of matched) waiter.settle(okOutcome(event));
  }

  rejectG2EvenHub(epoch: number, generation: number, payload: Uint8Array, message: string): void {
    const event = EvenHubProto.parse(payload);
    for (const waiter of this.evenHubWaiters.matching('g2_r', epoch, generation, event)) {
      waiter.settle(failOutcome('g2_result_code', message, false));
    }
  }

}
