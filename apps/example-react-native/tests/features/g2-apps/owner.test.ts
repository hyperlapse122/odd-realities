import { describe, expect, it } from 'vitest';
import {
  AudioReportProto,
  DashboardExtLayout,
  EvenHubCmd,
  EvenHubImage,
  G2Package,
  G2Sid,
  HealthProto,
  NavigationProto,
  NoteProto,
  ProtoReader,
  ProtoWriter,
  QuicklistProto,
  TranslateProto,
} from '@hyperlapse122/odd-realities-protocol';

import {
  emulatorAudioEndNotify,
  emulatorAudioResponse,
  emulatorDashboardExtFragmentResponse,
  emulatorDashboardExtInfoResponse,
  emulatorDashboardExtTransmitStart,
  emulatorDashboardExtUpdateSuccess,
  emulatorDashboardExtUpgradeResponse,
  emulatorEvenHubAck,
  emulatorEvenHubImageCreateAck,
  emulatorEvenHubImageFragmentAck,
  emulatorEvenHubMenuStartupNotify,
  emulatorEvenHubImuAck,
  emulatorEvenHubRebuildAck,
  emulatorEvenHubShutdownAck,
  emulatorEvenHubSystemEvent,
  emulatorEvenHubTextAck,
  emulatorGlassesCase,
  emulatorNoteListRequest,
  emulatorRingRelayEvent,
  emulatorSyncInfoNotify,
} from './inbound-fixtures';
import { quicklistWireUid } from '../../../src/features/g2-apps/packets';
import { decodePng } from '../../../src/features/g2-apps/png';
import { TestAppsHost } from './test-host';
import { waitFor } from '../../support/wait';

describe('local speech providers', () => {
  it('summarizes a pasted transcript without invoking speech and streams bounded chunks', async () => {
    const transcript = '\ud55c\uae00\uacfc English. '.repeat(30).trim();
    const host = new TestAppsHost({
      owner: {
        streamTimeScale: 0.01,
        providers: {
          mode: 'local',
          source: 'apple',
          speechDisabled: true,
          asr: { transcribe: async () => { throw new Error('Unexpected transcription'); } },
          ai: {
            answer: async () => '',
            translate: async () => '',
            summarize: async (turns) => {
              expect(turns).toEqual([transcript]);
              return 'On-device summary';
            },
          },
        },
      },
    });
    try {
      await host.owner.g2ConversateStart(transcript);
      await waitFor(() => host.owner.getState().conversate.summary === 'On-device summary');
      const { turns, tags } = host.owner.getState().conversate;
      expect(turns.length).toBeGreaterThan(1);
      expect(turns.map((turn) => turn.text).join('')).toBe(transcript);
      expect(tags).toEqual([]);
    } finally {
      await host.owner.dispose();
    }
  });

  it('allows microphone setup to use the role queue during transcription and conversation', async () => {
    let host!: TestAppsHost;
    let captures = 0;
    host = new TestAppsHost({
      owner: {
        streamTimeScale: 0.01,
        captureG2Pcm: async () => {
          await host.enqueueRole('g2_r', async () => { captures += 1; });
          return Uint8Array.of(1, 0);
        },
        providers: {
          mode: 'local',
          asr: { transcribe: async () => 'Speech' },
          ai: {
            answer: async () => '',
            translate: async () => '',
            summarize: async () => 'Summary',
          },
        },
      },
    });
    try {
      await host.owner.g2TranscribeStart();
      await host.owner.g2ConversateStart();
      expect(captures).toBe(2);
      expect(host.owner.getState().transcribe.text).toBe('Speech');
      expect(host.owner.getState().conversate.op.status).toBe('sent');
      await host.owner.g2TranscribeStart(true);
      expect(captures).toBe(2);
      expect(host.owner.getState().transcribe.status).toContain('Dictation demo');
    } finally {
      await host.owner.dispose();
    }
  });

  it('allows retry or an explicit demo after speech recognition fails', async () => {
    let fail = true;
    let calls = 0;
    const host = new TestAppsHost({
      owner: {
        streamTimeScale: 0.01,
        captureG2Pcm: async () => Uint8Array.of(1, 0),
        providers: {
          mode: 'local', source: 'apple',
          asr: { transcribe: async () => {
            calls += 1;
            if (fail) throw new Error('Recognizer unavailable. Retry or choose the demo.');
            return 'Recognized speech';
          } },
          ai: { answer: async () => '', translate: async () => '', summarize: async () => 'Real summary' },
        },
      },
    });
    try {
      await host.owner.g2TranscribeStart();
      expect(host.owner.getState().transcribe.op.status).toBe('failed');
      expect(host.owner.getState().transcribe.op.error).toContain('Recognizer unavailable');
      await host.owner.g2TranscribeStart(true);
      expect(host.owner.getState().transcribe.status).toContain('demo');
      expect(calls).toBe(1);
      fail = false;
      await host.owner.g2TranscribeStart();
      expect(host.owner.getState().transcribe.text).toBe('Recognized speech');
      fail = true;
      await host.owner.g2ConversateStart();
      expect(host.owner.getState().conversate.op.status).toBe('failed');
      await host.owner.g2ConversateStart(undefined, true);
      await waitFor(() => host.owner.getState().conversate.summary !== null);
      expect(host.owner.getState().conversate.status).toContain('demo');
      expect(calls).toBe(3);
      fail = false;
      await host.owner.g2ConversateStart();
      await waitFor(() => host.owner.getState().conversate.summary === 'Real summary');
      expect(host.owner.getState().conversate.turns.map((turn) => turn.text).join('')).toBe('Recognized speech');
    } finally {
      await host.owner.dispose();
    }
  });

  it('uses decoded PCM for translation, transcription, and Conversate', async () => {
    const samples = [Uint8Array.of(1, 0), Uint8Array.of(2, 0), Uint8Array.of(3, 0)];
    let captures = 0;
    const languages: (string | undefined)[] = [];
    const host = new TestAppsHost({
      owner: {
        streamTimeScale: 0.01,
        captureG2Pcm: async () => {
          const pcm = samples[captures++]!;
          await Promise.resolve();
          return pcm;
        },
        providers: {
          mode: 'local',
          asr: {
            transcribe: async (input) => {
              expect(input).toMatchObject({
                pcm: samples[languages.length], sampleRateHz: 16000, channels: 1, format: 's16le',
              });
              languages.push(input.language);
              return 'Local speech';
            },
          },
          ai: {
            answer: async () => '',
            translate: async (text, target) => `${text} in ${target}`,
            summarize: async (turns) => turns.join(' / '),
          },
        },
      },
    });
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE) return;
      const packet = TranslateProto.parse(payload);
      if (packet.cmd === TranslateProto.Cmd.CTRL) {
        host.feed(serviceId, TranslateProto.response(packet.magic, 0));
      }
    });
    try {
      await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
      await waitFor(() => host.owner.getState().translate.lastDst === 'Local speech in ja');
      await host.owner.g2TranscribeStart();
      expect(host.owner.getState().transcribe.text).toBe('Local speech');
      await host.owner.g2ConversateStart();
      await waitFor(() => host.owner.getState().conversate.summary === 'Local speech');
      expect(host.owner.getState().conversate.turns).toEqual([{ speaker: 'Speaker', text: 'Local speech' }]);
      expect(captures).toBe(3);
      expect(languages).toEqual(['en', undefined, undefined]);
    } finally {
      await host.owner.dispose();
    }
  });
});

const EPOCH_2107_MS = Date.UTC(2107, 0, 1, 0, 0, 0);

function installEvenHubResponder(
  host: TestAppsHost,
  overrides: {
    readonly onCreate?: (magic: number) => boolean;
    readonly onFragment?: (magic: number, count: number) => boolean;
    readonly onRebuild?: (magic: number) => boolean;
    readonly onHeartbeat?: () => void;
  } = {},
): void {
  let fragments = 0;
  host.installResponder((serviceId, payload) => {
    if (serviceId !== G2Sid.UI_EVENHUB) return;
    const reader = new ProtoReader(payload);
    const cmd = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    if (cmd === EvenHubCmd.CREATE_PAGE) {
      if (overrides.onCreate !== undefined && !overrides.onCreate(magic)) return;
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubImageCreateAck(magic, 0));
    } else if (cmd === EvenHubCmd.IMAGE_RAW_DATA) {
      fragments += 1;
      if (overrides.onFragment !== undefined && !overrides.onFragment(magic, fragments)) return;
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubImageFragmentAck(magic, 4));
    } else if (cmd === EvenHubCmd.REBUILD_PAGE) {
      if (overrides.onRebuild !== undefined && !overrides.onRebuild(magic)) return;
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubRebuildAck(magic, 6));
    } else if (cmd === EvenHubCmd.HEARTBEAT) {
      overrides.onHeartbeat?.();
    } else if (cmd === EvenHubCmd.TEXT_UPDATE) {
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubTextAck(magic, 8));
    } else if (cmd === EvenHubCmd.SHUTDOWN) {
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubShutdownAck(magic, 10));
    } else if (cmd === EvenHubCmd.OPEN_IMU) {
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubImuAck(magic, true));
    }
  });
}

describe('G2AppsOwner • ACK correlation, retry, timeout', () => {
  it('retries a timed-out translate control and confirms only after the correlated ACK', async () => {
    const host = new TestAppsHost({
      timeoutMs: 30,
      owner: { retryAttempts: 2, appTimeoutMs: 25 },
    });
    let attempts = 0;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE) return;
      const packet = TranslateProto.parse(payload);
      if (packet.cmd !== TranslateProto.Cmd.CTRL && packet.cmd !== TranslateProto.Cmd.MODE_SWITCH) {
        return;
      }
      attempts += 1;
      if (attempts === 1) return; // let the first attempt time out
      host.feed(G2Sid.UI_TRANSLATE, TranslateProto.response(packet.magic, 0));
    });
    host.owner.g2TranslateSetLanguagePair('en-ko');
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    const state = host.owner.getState();
    expect(state.translate.active).toBe(true);
    expect(state.translate.op.status).toBe('confirmed');
    expect(state.translate.op.confirmation).toBe('ack');
    expect(state.translate.lastError).toBeNull();
    expect(attempts).toBe(2);

    await waitFor(
      () => host.writtenMessages().some((m) => m.serviceId === G2Sid.UI_TRANSLATE && TranslateProto.parse(m.payload).result?.endFlag === 1),
      'final streamed translate result',
    );
    const messages = host.writtenMessages().filter((m) => m.serviceId === G2Sid.UI_TRANSLATE);
    const controls = messages
      .map((m) => TranslateProto.parse(m.payload))
      .filter((packet) => packet.cmd === TranslateProto.Cmd.CTRL);
    expect(controls).toHaveLength(2);
    expect(controls.every((packet) => packet.control?.cmd === TranslateProto.Ctrl.OPEN)).toBe(true);
    const results = messages
      .map((m) => TranslateProto.parse(m.payload))
      .filter((packet) => packet.cmd === TranslateProto.Cmd.RESULT);
    expect(results.length).toBeGreaterThan(0);
    expect(results[results.length - 1]?.result?.endFlag).toBe(1);
    const txLogs = host.getSnapshot().logs.filter((log) => log.label === 'TRANS_OPEN');
    expect(txLogs.some((log) => log.summary.includes('attempt=1/2'))).toBe(true);
    expect(txLogs.some((log) => log.summary.includes('attempt=2/2'))).toBe(true);
  });

  it('fails without retry when the glasses explicitly reject a translate command', async () => {
    const host = new TestAppsHost({
      timeoutMs: 40,
      owner: { retryAttempts: 2, appTimeoutMs: 30 },
    });
    let writes = 0;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE) return;
      writes += 1;
      const packet = TranslateProto.parse(payload);
      host.feed(G2Sid.UI_TRANSLATE, TranslateProto.response(packet.magic, TranslateProto.ErrorCode.NETWORK));
    });
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    const state = host.owner.getState();
    expect(writes).toBe(1);
    expect(state.translate.op.status).toBe('failed');
    expect(state.translate.lastError).toContain('Translate rejected');
    expect(host.getSnapshot().errorState?.code).toBe('translate_rejected');
    expect(state.translate.active).toBe(false);
  });

  it('records a timeout failure when no ACK arrives', async () => {
    const host = new TestAppsHost({
      timeoutMs: 15,
      owner: { retryAttempts: 1, appTimeoutMs: 12 },
    });
    host.installResponder(null);
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    const state = host.owner.getState();
    expect(state.translate.op.status).toBe('failed');
    expect(state.translate.op.error).toContain('Timed out waiting for Translate response');
    expect(host.getSnapshot().errorState?.code).toBe('timeout');
    expect(host.writtenMessages().filter((m) => m.serviceId === G2Sid.UI_TRANSLATE)).toHaveLength(1);
  });

  it('takes the G2 quicklist echo as the ACK and keeps the local items it leaves out', async () => {
    const host = new TestAppsHost();
    const before = host.owner.getState().local.quicklist.map((item) => ({ ...item }));
    expect(before.length).toBeGreaterThan(0);
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_QUICKLIST) return;
      const reader = new ProtoReader(payload);
      const command = reader.int(1) ?? 0;
      const magic = reader.int(2) ?? 0;
      // G2 2.5.0.14 echoes a list as {type, count} and an item as {uid, done}.
      const [field, body] = command === QuicklistProto.Cmd.MULT_ITEMS
        ? [4, [0x08, 0x01, 0x10, reader.message(4)?.int(2) ?? 0]]
        : [3, [0x08, reader.message(3)?.int(1) ?? 0, 0x18, 0x01]];
      host.feed(
        G2Sid.UI_QUICKLIST,
        new ProtoWriter().intAlways(1, command).intAlways(2, magic)
          .message(field as number, new Uint8Array(body as number[])).toByteArray(),
      );
    });
    await host.owner.g2QuicklistSync();
    expect(host.owner.getState().quicklist.op).toMatchObject({ status: 'confirmed' });
    expect(host.owner.getState().local.quicklist).toEqual(before);

    await host.owner.g2QuicklistToggle(quicklistWireUid(before[0]!.id));
    expect(host.owner.getState().quicklist.op).toMatchObject({ status: 'confirmed' });
    expect(host.owner.getState().local.quicklist.map((item) => item.text)).toEqual(before.map((item) => item.text));

    // The same echo after its request timed out is no list either.
    host.feed(G2Sid.UI_QUICKLIST, new Uint8Array([0x08, 2, 0x10, 99, 0x22, 4, 0x08, 1, 0x10, 2]));
    expect(host.owner.getState().local.quicklist).toHaveLength(before.length);
  });

  it('never treats write completion as an ACK for quicklist and keeps text out of logs', async () => {
    const host = new TestAppsHost();
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_QUICKLIST) return;
      const reader = new ProtoReader(payload);
      host.feed(
        G2Sid.UI_QUICKLIST,
        QuicklistProto.commResp(reader.int(2) ?? 0, reader.int(1) ?? 0, 0),
      );
    });
    await host.owner.g2QuicklistSync();
    expect(host.owner.getState().quicklist.op.status).toBe('confirmed');

    const secret = 'SuperSecretQuicklistText';
    await host.owner.g2QuicklistAdd(secret);
    const state = host.owner.getState();
    expect(state.quicklist.op.status).toBe('confirmed');
    expect(state.local.quicklist.some((item) => item.text === secret)).toBe(true);
    const quickLogs = host
      .getSnapshot()
      .logs
      .filter((log) => log.label.startsWith('QUICK') || log.label === 'QUICK_ADD');
    expect(quickLogs.length).toBeGreaterThan(0);
    expect(quickLogs.some((log) => log.redacted && log.hex === '[redacted]')).toBe(true);
    for (const log of host.getSnapshot().logs) {
      expect(log.summary).not.toContain(secret);
      expect(log.hex ?? '').not.toContain(secret);
    }
    const quickMessages = host
      .writtenMessages()
      .filter((m) => m.serviceId === G2Sid.UI_QUICKLIST)
      .map((m) => QuicklistProto.parse(m.payload));
    expect(quickMessages.some((packet) => packet.multItems?.items.length)).toBe(true);
    const add = quickMessages.find(
      (packet) => packet.multItems?.dataType === QuicklistProto.DataType.ADD,
    );
    const addedItem = add?.multItems?.items[0];
    expect(addedItem?.title).toBe(secret);
    expect(addedItem?.timestamp).toBe(BigInt(host.clock.date.now().getTime()));
    expect((addedItem?.timestamp ?? 0n) > 0xffff_ffffn).toBe(true);
  });
});

describe('G2AppsOwner • EvenHub image and lifecycle', () => {
  it('transfers EvenHubImage BMP fragments only after ACKs and exposes PNG preview bytes', async () => {
    const host = new TestAppsHost();
    installEvenHubResponder(host);
    const width = 12;
    const height = 8;
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) {
      rgba[i * 4] = 200;
      rgba[i * 4 + 1] = 100;
      rgba[i * 4 + 2] = 50;
      rgba[i * 4 + 3] = 255;
    }
    await host.owner.g2EvenHubShowBitmap({ kind: 'rgba', width, height, rgba }, 'Tiny image');
    const state = host.owner.getState();
    expect(state.evenHub.op.status).toBe('confirmed');
    expect(state.evenHub.pageOpen).toBe(true);
    expect(state.evenHub.imageStatus).toContain('Image displayed');
    expect(state.evenHub.imagePreviewWidth).toBe(width);
    expect(state.evenHub.imagePreviewHeight).toBe(height);
    expect(state.evenHub.imagePreviewPngDataUri?.startsWith('data:image/png;base64,')).toBe(true);

    const tiles = host.owner.currentImageTilesForTest();
    expect(tiles).toHaveLength(4);
    const previewPng = host.owner.imagePreviewPngForTest();
    expect(previewPng).not.toBeNull();
    const decodedPreview = decodePng(previewPng ?? new Uint8Array());
    expect(decodedPreview.width).toBe(width);
    expect(decodedPreview.height).toBe(height);
    // Preview uses the 4-bit lens grayscale quantization (luma 124 -> level 7 -> 119).
    expect(decodedPreview.rgba[0]).toBe(119);
    expect(decodedPreview.rgba[1]).toBe(119);
    expect(decodedPreview.rgba[2]).toBe(119);

    const hubMessages = host
      .writtenMessages()
      .filter((m) => m.serviceId === G2Sid.UI_EVENHUB)
      .map((m) => new ProtoReader(m.payload));
    const commands = hubMessages.map((reader) => reader.int(1) ?? -1);
    expect(commands.filter((cmd) => cmd === EvenHubCmd.CREATE_PAGE)).toHaveLength(1);
    const fragmentBodies = hubMessages
      .filter((reader) => reader.int(1) === EvenHubCmd.IMAGE_RAW_DATA)
      .map((reader) => reader.message(5));
    const expectedFragments = tiles.reduce(
      (sum, tile) =>
        sum + EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.SAFE_FRAGMENT_SIZE).length,
      0,
    );
    expect(fragmentBodies).toHaveLength(expectedFragments);
    expect(state.evenHub.imageFragments).toBe(expectedFragments);
    // Reassemble each container's fragment payload and compare to the 4bpp BMP bytes.
    const byContainer = new Map<number, Uint8Array[]>();
    for (const body of fragmentBodies) {
      if (body === null) continue;
      const containerId = body.int(1) ?? -1;
      const data = body.bytes(8) ?? new Uint8Array();
      expect(data.length).toBeLessThanOrEqual(EvenHubImage.SAFE_FRAGMENT_SIZE);
      const list = byContainer.get(containerId) ?? [];
      list.push(data);
      byContainer.set(containerId, list);
    }
    for (const [index, tile] of tiles.entries()) {
      const parts = byContainer.get(10 + index) ?? [];
      const total = parts.reduce((sum, part) => sum + part.length, 0);
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const part of parts) {
        joined.set(part, offset);
        offset += part.length;
      }
      expect([...joined]).toEqual([...tile.bmp]);
    }
    expect(state.evenHub.imageBytes).toBe(tiles.reduce((sum, tile) => sum + tile.bmp.length, 0));
  });

  it('rejects a malformed EvenHub ACK without retrying or falsely completing', async () => {
    const host = new TestAppsHost({
      timeoutMs: 80,
      owner: { retryAttempts: 2, evenHubTimeoutMs: 60 },
    });
    let writes = 0;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_EVENHUB) return;
      writes += 1;
      const reader = new ProtoReader(payload);
      const magic = reader.int(2) ?? 0;
      // Wrong response field for create page (expected field 4).
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubAck(EvenHubCmd.CREATE_PAGE_ACK, magic, 10, 8));
    });
    await host.owner.g2EvenHubShow('Title', 'Body');
    const state = host.owner.getState();
    expect(writes).toBe(1);
    expect(state.evenHub.op.status).toBe('failed');
    expect(state.evenHub.error).toContain('Unexpected EvenHub ACK');
    expect(state.evenHub.pageOpen).toBe(false);
    expect(host.getSnapshot().errorState?.code).toBe('malformed_ack');
  });

  it('rejects an explicit EvenHub error ACK without retrying', async () => {
    const host = new TestAppsHost({
      timeoutMs: 80,
      owner: { retryAttempts: 2, evenHubTimeoutMs: 60 },
    });
    let writes = 0;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_EVENHUB) return;
      writes += 1;
      const reader = new ProtoReader(payload);
      const magic = reader.int(2) ?? 0;
      host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubImageCreateAck(magic, 1));
    });
    await host.owner.g2EvenHubShow('Title', 'Body');
    const state = host.owner.getState();
    expect(writes).toBe(1);
    expect(state.evenHub.op.status).toBe('failed');
    expect(host.getSnapshot().errorState?.code).toBe('evenhub_rejected');
  });

  it('cancels an in-flight image transfer on disconnect, ignores stale links, and resumes after reconnect', async () => {
    const host = new TestAppsHost({
      timeoutMs: 400,
      owner: { evenHubTimeoutMs: 400 },
    });
    const oldRecord = host.active.g2_r;
    expect(oldRecord).toBeDefined();
    let fragments = 0;
    installEvenHubResponder(host, {
      onFragment: (_magic, count) => {
        fragments = count;
        host.owner.cancelWaitersForRole('g2_r', 'connection_replaced', 'Connection replaced');
        host.disconnectLink();
        return false;
      },
    });
    const rgba = new Uint8Array(12 * 8 * 4).fill(255);
    await host.owner.g2EvenHubShowBitmap({ kind: 'rgba', width: 12, height: 8, rgba }, 'Cancel');
    const cancelled = host.owner.getState();
    expect(fragments).toBe(1);
    expect(cancelled.evenHub.op.status).toBe('cancelled');
    expect(cancelled.evenHub.pageOpen).toBe(true);
    expect(
      host.getSnapshot().logs.some((log) => log.label === 'HUB_IMG' && log.dir === 'SYS'),
    ).toBe(false);

    // A stale message from the old link generation is ignored after reconnect.
    const beforeStale = host.owner.getState().revision;
    const stale: Parameters<typeof host.owner.handleG2Message>[0] = {
      role: 'g2_r',
      epoch: oldRecord!.epoch,
      generation: oldRecord!.generation,
      link: oldRecord!,
      message: {
        serviceId: G2Sid.UI_HEALTH,
        syncId: 1,
        notify: true,
        resultCode: 0,
        sourceId: 1,
        destinationId: 2,
        payload: HealthProto.single(1, { dataType: 2, goal: 8000, value: 1 }),
        crcOk: true,
        packetCount: 1,
      },
    };
    host.owner.handleG2Message(stale);
    expect(host.owner.getState().revision).toBe(beforeStale);
    expect(host.getSnapshot().logs.some((log) => log.label === 'G2_APPS_STALE')).toBe(true);

    host.reconnect();
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_QUICKLIST) return;
      const reader = new ProtoReader(payload);
      host.feed(
        G2Sid.UI_QUICKLIST,
        QuicklistProto.commResp(reader.int(2) ?? 0, reader.int(1) ?? 0, 0),
      );
    });
    await host.owner.g2QuicklistSync();
    expect(host.owner.getState().quicklist.op.status).toBe('confirmed');
    expect(host.connection.writes.length).toBeGreaterThan(0);
  });

  it('disposes cleanly: rejects new operations, ignores inbound data, and clears heartbeat streaming', async () => {
    const host = new TestAppsHost();
    installEvenHubResponder(host);
    await host.owner.g2EvenHubShow('Title', 'Body');
    expect(host.owner.getState().evenHub.op.status).toBe('confirmed');
    const writesAfterShow = host.connection.writes.length;
    host.owner.dispose();
    expect(() => host.owner.dispose()).not.toThrow();

    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    expect(host.connection.writes.length).toBe(writesAfterShow);
    expect(host.getSnapshot().errorState?.code).toBe('disposed');
    expect(host.owner.getState().translate.op.status).toBe('failed');

    host.feed(G2Sid.UI_HEALTH, HealthProto.single(1, { dataType: 2, goal: 8000, value: 1234 }));
    expect(host.owner.getState().health.single).toBeNull();
  });

  it('rebuilds an image with field-8 ACK and closes EvenHub with shutdown ACK', async () => {
    const host = new TestAppsHost();
    installEvenHubResponder(host);
    const rgba = new Uint8Array(12 * 8 * 4).fill(255);
    await host.owner.g2EvenHubShowBitmap({ kind: 'rgba', width: 12, height: 8, rgba }, 'Rebuild');
    const firstFragments = host.owner.getState().evenHub.imageFragments;
    const before = host.writtenMessages().length;
    await host.owner.g2EvenHubRebuildImage();
    let state = host.owner.getState();
    expect(state.evenHub.op.status).toBe('confirmed');
    expect(state.evenHub.imageStatus).toContain('Rebuild complete');
    expect(state.evenHub.lastAckField).toBe(6);
    expect(state.evenHub.imageFragments).toBe(firstFragments);
    const rebuildMessages = host
      .writtenMessages()
      .slice(before)
      .filter((m) => m.serviceId === G2Sid.UI_EVENHUB)
      .map((m) => new ProtoReader(m.payload).int(1));
    expect(rebuildMessages[0]).toBe(EvenHubCmd.REBUILD_PAGE);
    expect(rebuildMessages.filter((cmd) => cmd === EvenHubCmd.IMAGE_RAW_DATA)).toHaveLength(
      firstFragments,
    );

    await host.owner.g2EvenHubClose();
    state = host.owner.getState();
    expect(state.evenHub.op.status).toBe('confirmed');
    expect(state.evenHub.pageOpen).toBe(false);
    expect(state.evenHub.imageStatus).toBe('Closed');
    expect(state.evenHub.lastAckField).toBe(12);
    expect(state.evenHub.lastAckCode).toBe(10);
  });

  it('sends the default EvenHub heartbeat before the five-second page deadline', async () => {
    const host = new TestAppsHost({ owner: { evenHubHeartbeatMs: undefined } });
    let beats = 0;
    installEvenHubResponder(host, { onHeartbeat: () => { beats += 1; } });
    try {
      await host.owner.g2EvenHubShowMenu('Menu', ['One', 'Two']);
      await waitFor(() => beats > 0);
    } finally {
      host.owner.dispose();
    }
  });

  it('keeps the EvenHub page heartbeat running while an image rebuild waits for the glasses', async () => {
    const host = new TestAppsHost({ owner: { evenHubHeartbeatMs: 1_000, evenHubTimeoutMs: 5_000 } });
    let beats = 0;
    let rebuildMagic: number | null = null;
    installEvenHubResponder(host, {
      onHeartbeat: () => {
        beats += 1;
      },
      onRebuild: (magic) => {
        rebuildMagic = magic;
        return false;
      },
    });
    const rgba = new Uint8Array(12 * 8 * 4).fill(255);
    await host.owner.g2EvenHubShowBitmap({ kind: 'rgba', width: 12, height: 8, rgba }, 'Rebuild');
    await waitFor(() => beats > 0);

    const rebuilt = host.owner.g2EvenHubRebuildImage();
    await waitFor(() => rebuildMagic !== null);
    const beatsBeforeWait = beats;
    // The glasses close a page that goes one heartbeat interval without a beat.
    await waitFor(() => beats > beatsBeforeWait, 'a heartbeat during the rebuild');

    host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubRebuildAck(rebuildMagic!, 6));
    await rebuilt;
    expect(host.owner.getState().evenHub.op.status).toBe('confirmed');
    host.owner.dispose();
  });

  it('handles EvenHub device events, IMU ACKs, menu startup response and exit state', async () => {
    const host = new TestAppsHost();
    installEvenHubResponder(host);
    await host.owner.g2EvenHubShowMenu('Menu', ['One', 'Two']);
    expect(host.owner.getState().evenHub.menuOpen).toBe(true);
    await host.owner.g2EvenHubSetImu(true, 250);
    expect(host.owner.getState().evenHub.imuEnabled).toBe(true);
    expect(host.owner.getState().evenHub.lastAckField).toBe(23);

    host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubMenuStartupNotify(7, 10000));
    await waitFor(
      () =>
        host
          .writtenMessages()
          .some((m) => {
            if (m.serviceId !== G2Sid.UI_EVENHUB) return false;
            const reader = new ProtoReader(m.payload);
            return reader.int(1) === EvenHubCmd.MENU_STARTUP_RESPONSE;
          }),
      'menu startup response',
    );
    host.feed(
      G2Sid.UI_EVENHUB,
      emulatorEvenHubSystemEvent({ eventType: 8, imu: [0.125, -0.5, 0.25] }),
    );
    expect(host.owner.getState().evenHub.lastImu).toBe('0.125, -0.500, 0.250');
    host.feed(G2Sid.UI_EVENHUB, emulatorEvenHubSystemEvent({ eventType: 7 }));
    expect(host.owner.getState().evenHub.pageOpen).toBe(false);
    expect(host.owner.getState().evenHub.menuOpen).toBe(false);
    expect(host.owner.getState().evenHub.imageStatus).toBe('Glasses page system exit');
  });
});

describe('G2AppsOwner • DashboardExt scripted flow', () => {
  it('runs DashboardExt info, retries a rejected fragment, and confirms only after update success', async () => {
    const host = new TestAppsHost({
      timeoutMs: 200,
      owner: { retryAttempts: 2, dashboardExtTimeoutMs: 150 },
    });
    let rejectedOnce = false;
    let fragmentRequests = 0;
    let sentBytes = 0;
    const fragmentPackets: Array<{ totalSize: number; fragmentIndex: number; dataLength: number }> = [];
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.SERVICE_MODULE_DASHBOARD_EXT) return;
      const reader = new ProtoReader(payload);
      const cmd = reader.int(1) ?? 0;
      const magic = reader.int(2) ?? 0;
      if (cmd === DashboardExtLayout.CMD_REQUEST_INFO) {
        host.feed(
          serviceId,
          emulatorDashboardExtInfoResponse(magic, true, '1.0.0', 'a'.repeat(64)),
        );
      } else if (cmd === DashboardExtLayout.CMD_REQUEST_UPGRADE) {
        host.feed(serviceId, emulatorDashboardExtUpgradeResponse(magic, 0));
        host.feed(serviceId, emulatorDashboardExtTransmitStart(magic, 0));
      } else if (cmd === DashboardExtLayout.CMD_SEND_PB_FILE_DATA) {
        fragmentRequests += 1;
        const body = reader.message(8);
        const sessionId = body?.int(1) ?? 0;
        const totalSize = body?.int(2) ?? 0;
        const fragmentIndex = body?.int(4) ?? 0;
        const data = body?.bytes(6) ?? new Uint8Array();
        fragmentPackets.push({ totalSize, fragmentIndex, dataLength: data.length });
        if (!rejectedOnce && fragmentIndex === 0) {
          rejectedOnce = true;
          host.feed(
            serviceId,
            emulatorDashboardExtFragmentResponse({
              magic,
              sessionId,
              totalSize,
              fragmentIndex,
              fragmentPacketSize: data.length,
              osStatus: 2,
            }),
          );
          return;
        }
        host.feed(
          serviceId,
          emulatorDashboardExtFragmentResponse({
            magic,
            sessionId,
            totalSize,
            fragmentIndex,
            fragmentPacketSize: data.length,
            osStatus: 0,
          }),
        );
        sentBytes += data.length;
        if (sentBytes >= totalSize && fragmentIndex === (host.owner.getState().dashboard.extFragments - 1)) {
          host.feed(serviceId, emulatorDashboardExtUpdateSuccess(magic, 0));
        }
      }
    });

    await host.owner.g2RequestDashboardExtInfo();
    expect(host.owner.getState().dashboard.extInfoStatus).toContain('File info received');
    expect(host.owner.getState().dashboard.extFileExists).toBe(true);
    expect(host.owner.getState().dashboard.extHash).toBe('a'.repeat(64));
    expect(host.owner.getState().dashboard.op.status).toBe('confirmed');

    await host.owner.g2UploadDashboardExtLayout();
    const state = host.owner.getState();
    expect(rejectedOnce).toBe(true);
    expect(fragmentRequests).toBe(2);
    expect(fragmentPackets[0]?.fragmentIndex).toBe(0);
    expect(fragmentPackets[1]?.fragmentIndex).toBe(0);
    expect(fragmentPackets.every((packet) => packet.dataLength <= 4094)).toBe(true);
    expect(fragmentPackets[0]?.dataLength).toBe(fragmentPackets[1]?.dataLength);
    expect(state.dashboard.extUploadProgress).toBe(100);
    expect(state.dashboard.extUploadStatus).toContain('Complete: layout applied');
    expect(state.dashboard.extFileExists).toBe(true);
    expect(state.dashboard.op.status).toBe('confirmed');
    expect(state.dashboard.error).toBeNull();
  });

  it('fails DashboardExt upload on a fragment ACK index mismatch', async () => {
    const host = new TestAppsHost({
      timeoutMs: 120,
      owner: { retryAttempts: 1, dashboardExtTimeoutMs: 100 },
    });
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.SERVICE_MODULE_DASHBOARD_EXT) return;
      const reader = new ProtoReader(payload);
      const cmd = reader.int(1) ?? 0;
      const magic = reader.int(2) ?? 0;
      if (cmd === DashboardExtLayout.CMD_REQUEST_UPGRADE) {
        host.feed(serviceId, emulatorDashboardExtUpgradeResponse(magic, 0));
        host.feed(serviceId, emulatorDashboardExtTransmitStart(magic, 0));
      } else if (cmd === DashboardExtLayout.CMD_SEND_PB_FILE_DATA) {
        const body = reader.message(8);
        host.feed(
          serviceId,
          emulatorDashboardExtFragmentResponse({
            magic,
            sessionId: body?.int(1) ?? 0,
            totalSize: body?.int(2) ?? 0,
            fragmentIndex: 99,
            osStatus: 0,
          }),
        );
      }
    });
    await host.owner.g2UploadDashboardExtLayout();
    const state = host.owner.getState();
    expect(state.dashboard.op.status).toBe('failed');
    expect(state.dashboard.error).toContain('fragment ACK mismatch');
    expect(host.getSnapshot().errorState?.code).toBe('malformed_ack');
    expect(state.dashboard.extUploadProgress).toBe(0);
  });
});

describe('G2AppsOwner • audio, sync info, inbound app data, queue bounds', () => {
  it('correlates audio report response, redacts prompt logs, handles end notify and stop', async () => {
    const host = new TestAppsHost();
    let rejectStart = false;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_AUDIO_REPORT) return;
      const packet = AudioReportProto.parse(payload);
      host.feed(
        serviceId,
        emulatorAudioResponse(packet.magic, rejectStart ? 5 : 0),
      );
    });
    const secretPrompt = 'Record my private health note';
    await host.owner.g2AudioReportStart(secretPrompt);
    let state = host.owner.getState();
    expect(state.audioReport.op.status).toBe('confirmed');
    expect(state.audioReport.active).toBe(true);
    expect(state.audioReport.status).toBe('Recording');
    const startLog = host.getSnapshot().logs.find((log) => log.label === 'AUDIO_START');
    expect(startLog?.redacted).toBe(true);
    expect(startLog?.hex).toBe('[redacted]');
    expect(startLog?.summary).not.toContain(secretPrompt);
    for (const log of host.getSnapshot().logs) {
      expect(log.summary).not.toContain(secretPrompt);
    }

    host.feed(G2Sid.UI_AUDIO_REPORT, emulatorAudioEndNotify(1, AudioReportProto.Result.COMPLETED));
    state = host.owner.getState();
    expect(state.audioReport.active).toBe(false);
    expect(state.audioReport.lastResult).toBe(AudioReportProto.Result.COMPLETED);
    expect(state.audioReport.error).toBeNull();

    rejectStart = true;
    await host.owner.g2AudioReportStart('rejected');
    state = host.owner.getState();
    expect(state.audioReport.op.status).toBe('failed');
    expect(state.audioReport.active).toBe(false);
    expect(host.getSnapshot().errorState?.code).toBe('audio_report_rejected');

    rejectStart = false;
    await host.owner.g2AudioReportStart('ok');
    await host.owner.g2AudioReportStop();
    expect(host.owner.getState().audioReport.active).toBe(false);
    expect(host.owner.getState().audioReport.op.status).toBe('confirmed');
    expect(host.owner.getState().audioReport.status).toBe('Stop recording approved');
  });

  it('requests sync info, follows foreground quicklist with a full local sync, and parses inbound health/case/ring', async () => {
    const host = new TestAppsHost();
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.SERVICE_SYNC_INFO) return;
      const magic = new ProtoReader(payload).int(2) ?? 0;
      host.feed(G2Sid.SERVICE_SYNC_INFO, emulatorSyncInfoNotify(magic, 0x0e, 0x0c));
    });
    await host.owner.g2RequestSyncInfo();
    const state = host.owner.getState();
    expect(state.syncInfo.op.status).toBe('confirmed');
    expect(state.syncInfo.backgroundAppId).toBe(0x0e);
    expect(state.syncInfo.foregroundAppId).toBe(0x0c);
    await waitFor(
      () => host.writtenMessages().some((m) => m.serviceId === G2Sid.UI_QUICKLIST),
      'quicklist follow-up on foreground',
    );
    const quick = host
      .writtenMessages()
      .filter((m) => m.serviceId === G2Sid.UI_QUICKLIST)
      .map((m) => QuicklistProto.parse(m.payload));
    expect(quick.some((packet) => packet.multItems?.dataType === QuicklistProto.DataType.FULL_UPDATE)).toBe(
      true,
    );

    host.feed(G2Sid.UI_HEALTH, HealthProto.single(1, { dataType: 2, goal: 8000, value: 5432 }));
    expect(host.owner.getState().health.single).toMatchObject({
      type: 2,
      label: 'Steps',
      goal: 8000,
      value: 5432,
    });
    host.feed(
      G2Sid.UI_HEALTH,
      HealthProto.sleepDetail(2, {
        gradeText: 'Good',
        startAt: BigInt(Math.trunc(EPOCH_2107_MS / 1000)),
        endAt: BigInt(Math.trunc(EPOCH_2107_MS / 1000) + 28800),
        segments: [
          { state: HealthProto.SleepState.AWAKE, durationSec: 600 },
          { state: HealthProto.SleepState.ASLEEP, durationSec: 28200 },
        ],
      }),
    );
    expect(host.owner.getState().health.sleepGrade).toBe('Good');
    expect(host.owner.getState().health.sleepSegments).toHaveLength(2);

    host.feed(G2Sid.UX_GLASSES_CASE, emulatorGlassesCase({ soc: 70, chargeStatus: 1, inCase: 1 }));
    expect(host.owner.getState().glassesCase).toMatchObject({
      soc: 70,
      chargeStatus: 1,
      lidStatus: 1,
      inCase: 1,
    });
    host.feed(
      G2Sid.UX_RING_DATA_RELAY,
      emulatorRingRelayEvent({ magic: 9, mac: 'AA:BB', eventId: 3, eventParam: 9 }),
    );
    expect(host.owner.getState().health.lastRingRelay).toContain('event=3 param=9');
  });

  it('leaves replies on services other owners handle out of its log', () => {
    const host = new TestAppsHost();
    const before = host.getSnapshot().logs.length;
    host.feed(G2Sid.UX_DEVICE_SETTINGS, new Uint8Array([0x08, 0x80, 0x01, 0x10, 0x03]));
    host.feed(G2Sid.UI_SETTING, new Uint8Array([0x08, 0x04, 0x10, 0x04]));
    expect(host.getSnapshot().logs).toHaveLength(before);
  });

  it('responds to inbound note list requests from local notes with 64-bit wire ids', async () => {
    const host = new TestAppsHost();
    host.installResponder(null);
    host.feed(G2Sid.UI_NOTE, emulatorNoteListRequest(55, 0, 9));
    await waitFor(
      () =>
        host
          .writtenMessages()
          .filter((m) => m.serviceId === G2Sid.UI_NOTE)
          .length >= 2,
      'note list response packets',
    );
    const responses = host
      .writtenMessages()
      .filter((m) => m.serviceId === G2Sid.UI_NOTE)
      .map((m) => NoteProto.parse(m.payload).listItem);
    expect(responses[0]?.batchStatus).toBe(NoteProto.BatchStatus.OK);
    expect(responses[0]?.items.length).toBeGreaterThan(0);
    expect(responses[responses.length - 1]?.batchStatus).toBe(NoteProto.BatchStatus.NO_MORE);
    expect(host.owner.getState().note.items.length).toBeGreaterThan(0);
    expect(host.owner.getState().note.status).toBe('Note list response sent');
  });

  it('rejects the fourth concurrent operation on the bounded per-role queue', async () => {
    const host = new TestAppsHost({
      timeoutMs: 500,
      owner: { audioReportTimeoutMs: 500 },
    });
    host.installResponder(null);
    const promises = [
      host.owner.g2AudioReportStart('one'),
      host.owner.g2AudioReportStart('two'),
      host.owner.g2AudioReportStart('three'),
      host.owner.g2AudioReportStart('four'),
    ];
    expect(host.getSnapshot().errorState?.code).toBe('operation_busy');
    expect(host.owner.getState().audioReport.op).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('operation queue is full'),
    });
    host.owner.cancelWaitersForRole('g2_r', 'test_cancel', 'Test queue cancel');
    await Promise.all(promises);
    const writesAfterCancel = host.connection.writes.length;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(host.connection.writes.length).toBe(writesAfterCancel);
  });

  it('reports local success when saving a draft without glasses', async () => {
    const host = new TestAppsHost();
    host.disconnectLink();
    expect(await host.owner.g2NoteSimulateDraftSave('Offline note')).toBe(true);
    const { note, local } = host.owner.getState();
    expect(local.notes.some(item => item.body === 'Offline note')).toBe(true);
    expect(note.error).toBeNull();
    expect(note.status).toContain('Saved on phone');
    expect(host.connection.writes).toHaveLength(0);
  });

  it('saves note drafts locally while sending redacted write-only refresh packets', async () => {
    const host = new TestAppsHost();
    host.installResponder(null);
    const secret = 'SECRET DRAFT BODY line 1\nline 2';
    expect(await host.owner.g2NoteSimulateDraftSave('   ')).toBe(false);
    expect(await host.owner.g2NoteSimulateDraftSave(secret)).toBe(true);
    const state = host.owner.getState();
    expect(state.note.op.status).toBe('sent');
    expect(state.local.notes.some((note) => note.body === secret)).toBe(true);
    const noteLogs = host.getSnapshot().logs.filter((log) => log.label.startsWith('NOTE'));
    expect(noteLogs.length).toBeGreaterThan(0);
    expect(noteLogs.every((log) => log.redacted)).toBe(true);
    for (const log of host.getSnapshot().logs) {
      expect(log.summary).not.toContain(secret);
      expect(log.hex ?? '').not.toContain(secret);
    }
    const messages = host
      .writtenMessages()
      .filter((m) => m.serviceId === G2Sid.UI_NOTE)
      .map((m) => NoteProto.parse(m.payload));
    expect(messages.some((packet) => packet.commResp?.ackedCommand === NoteProto.OsCmd.DRAFT_CONTROL)).toBe(
      true,
    );
    expect(messages.some((packet) => packet.listItem?.updateType === NoteProto.UpdateType.MODIFY)).toBe(
      true,
    );
  });

  it('does not allow local-only actions to claim hardware success when G2 is not ready', async () => {
    const host = new TestAppsHost();
    host.disconnectLink();
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    expect(host.getSnapshot().errorState?.code).toBe('g2_not_ready');
    expect(host.owner.getState().translate.op.status).toBe('failed');
    expect(host.owner.getState().translate.op.error).toContain('ready authenticated G2');
    // Local engine continues to work with injected clock while disconnected.
    const added = host.owner.getState();
    expect(added.local.timeText.length).toBeGreaterThan(0);
    expect(added.local.notes.length).toBeGreaterThan(0);
  });

  it('stops navigation tick streaming on stop/cancel and does not write after teardown', async () => {
    const host = new TestAppsHost({
      owner: { navigationTickMs: 4, retryAttempts: 1 },
    });
    host.installResponder(null);
    await host.owner.g2NavigationStart('Office', 'Turn right', 1);
    await waitFor(
      () => host.writtenMessages().filter((m) => m.serviceId === G2Sid.UI_NAVIGATION).length >= 6,
      'navigation tick writes',
    );
    expect(host.owner.getState().navigation.ticks).toBeGreaterThan(0);
    await host.owner.g2NavigationStop();
    const countAfterStop = host.writtenMessages().length;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.writtenMessages().length).toBe(countAfterStop);
    expect(host.owner.getState().navigation.active).toBe(false);
    expect(host.owner.getState().navigation.op.status).toBe('sent');
    expect(host.owner.getState().navigation.status).toContain('ended');
  });

  it('sends a transport change in basic info, the only message that carries it to the glasses', async () => {
    const host = new TestAppsHost({ timeoutMs: 5_000, owner: { navigationTickMs: 60_000 } });
    host.installResponder(null);
    await host.owner.g2NavigationSwitchTransport(2);
    expect(host.writtenMessages()).toHaveLength(0);
    expect(host.owner.getState().navigation).toMatchObject({ transportMode: 2, op: { status: 'sent', confirmation: 'local' } });

    await host.owner.g2NavigationStart('Office', 'Turn right', 2);
    await host.owner.g2NavigationSwitchTransport(1);
    const reader = new ProtoReader(host.writtenMessages().at(-1)!.payload);
    expect(reader.int(1)).toBe(NavigationProto.Cmd.BASIC_INFO);
    expect(reader.message(5)?.int(8)).toBe(1);
    expect(host.owner.getState().navigation).toMatchObject({ transportMode: 1, op: { status: 'sent', confirmation: 'write' } });
    await host.owner.g2NavigationStop();
  });

  it('follows the heading, transport request and exit the glasses report during navigation', async () => {
    const host = new TestAppsHost({ owner: { navigationTickMs: 60_000 } });
    host.installResponder(null);
    await host.owner.g2NavigationStart('Office', 'Turn right', 1);
    host.feed(G2Sid.UI_NAVIGATION, NavigationProto.compassMsg(1, 90));
    host.feed(G2Sid.UI_NAVIGATION, NavigationProto.switchTransport(2, 2));
    expect(host.owner.getState().navigation).toMatchObject({ active: true, compass: 90, transportMode: 2 });
    await waitFor(
      () => host.writtenMessages().some((m) => new ProtoReader(m.payload).int(1) === NavigationProto.Cmd.SWITCH_TRANSPORT_RESPONSE),
      'transport switch response',
    );
    host.feed(G2Sid.UI_NAVIGATION, G2Package.build(NavigationProto.Cmd.DEVICE_EXIT, 3, null, null));
    expect(host.owner.getState().navigation).toMatchObject({ active: false, status: 'Navigation closed on the glasses' });
  });
});
