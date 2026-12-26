import { describe, expect, it } from 'vitest';
import {
  ConversateProto,
  DashboardExtLayout,
  DashboardProto,
  EvenHubCmd,
  EvenHubProto,
  EvenHubImage,
  G2Sid,
  HealthProto,
  MenuProto,
  NavigationProto,
  NoteProto,
  OnboardingProto,
  ProtoReader,
  ProtoWriter,
  TelepromptProto,
  TerminalProto,
  TranscribeProto,
  TranslateProto,
  encodeUtf8,
} from '@hyperlapse122/odd-realities-protocol';

import { createFixedClock } from '@hyperlapse122/odd-realities-react-native/session';
import { G2AppsLocalEngine, noteIdBytes } from '../../../src/features/g2-apps/local-engine';
import {
  buildConversatePrepNoteListPacket,
  buildConversateStartPackets,
  buildDashboardDemoPackets,
  buildDashboardExtLayoutFile,
  buildEvenHubMenuPacket,
  buildHealthSnapshotPackets,
  buildMenuInfoPacket,
  buildNavigationStartPackets,
  buildNavigationTickPackets,
  buildNoteDetailMetaPacket,
  buildNoteListPackets,
  buildNotePagePacket,
  buildOnboardingPacket,
  buildTelepromptFileListPacket,
  buildTelepromptStartPackets,
  buildTerminalAskPackets,
  buildTerminalOpenPacket,
  buildTranscribeStartPackets,
  buildTranslateModePacket,
  buildTranslateResultPacket,
  evenHubImageCreatePacket,
  evenHubImageFragmentPacket,
  evenHubImageRebuildPacket,
  evenHubPageImagesForTiles,
  quicklistWireUid,
  telepromptSettingsFor,
} from '../../../src/features/g2-apps/packets';

const EPOCH_2107_MS = Date.UTC(2107, 0, 1, 0, 0, 0);
const BIG_NOTE_ID = 9223372036854775806n;
const BIG_NOTE_BYTES = noteIdBytes(BIG_NOTE_ID);

function magicCounterFrom(start: number): () => number {
  let magic = start;
  return () => {
    magic = magic >= 255 ? 1 : magic + 1;
    return magic;
  };
}

function newEngine() {
  return new G2AppsLocalEngine({
    clock: createFixedClock(EPOCH_2107_MS, 540),
    initialNotes: [{ id: BIG_NOTE_ID, title: 'Long id', body: 'One\nTwo\nThree' }],
  });
}

describe('G2 Apps protocol packets', () => {
  it('builds note list/detail/page packets with 64-bit wire ids and bounded batches', () => {
    const engine = newEngine();
    const nextMagic = magicCounterFrom(100);
    const packets = buildNoteListPackets(engine, { dir: 0, requestId: 3 }, nextMagic);
    const first = NoteProto.parse(packets.first).listItem;
    expect(first).toMatchObject({
      sessionId: 1,
      updateType: NoteProto.UpdateType.FULL,
      dir: 0,
      batchStatus: NoteProto.BatchStatus.OK,
      requestId: 3,
    });
    expect(first?.items).toHaveLength(1);
    expect(first?.items[0]?.noteId).toEqual(BIG_NOTE_BYTES);
    expect(first?.items[0]?.title).toBe('Long id');
    expect(NoteProto.parse(packets.end).listItem?.batchStatus).toBe(NoteProto.BatchStatus.NO_MORE);

    const metaPacket = buildNoteDetailMetaPacket(
      engine,
      { noteId: BIG_NOTE_BYTES, requestId: 4 },
      nextMagic,
    );
    const meta = NoteProto.parse(metaPacket).detailMeta;
    expect(meta).toMatchObject({
      title: 'Long id',
      totalPages: 1,
      totalLines: 3,
      errorCode: null,
      requestId: 4,
    });
    expect(meta?.noteId).toEqual(BIG_NOTE_BYTES);

    const pagePacket = buildNotePagePacket(
      engine,
      { noteId: BIG_NOTE_BYTES, pageId: 0, requestId: 5 },
      nextMagic,
    );
    expect(pagePacket.page?.key).toBe(`note:${BIG_NOTE_ID}:page:0`);
    expect(NoteProto.parse(pagePacket.packet).detailPage).toMatchObject({
      noteId: BIG_NOTE_BYTES,
      pageId: 0,
      pageLineCount: 3,
      pageText: 'One\nTwo\nThree',
      startLine: 0,
      requestId: 5,
      errorCode: null,
    });

    const missing = buildNotePagePacket(
      engine,
      { noteId: encodeUtf8('nope'), pageId: 0, requestId: 6 },
      nextMagic,
    );
    expect(missing.page).toBeNull();
    expect(NoteProto.parse(missing.packet).detailPage?.errorCode).toBe(7);
  });

  it('builds translate, audio, sync, language, menu and onboarding packets', () => {
    const nextMagic = magicCounterFrom(10);
    const result = TranslateProto.parse(
      buildTranslateResultPacket('Hello', '\uc548\ub155', true, nextMagic),
    );
    expect(result.cmd).toBe(TranslateProto.Cmd.RESULT);
    expect(result.result).toMatchObject({
      srcText: 'Hello',
      dstText: '\uc548\ub155',
      endFlag: 1,
      errorCode: 0,
    });
    expect(TranslateProto.parse(buildTranslateModePacket(2, nextMagic)).mode).toBe(2);
    expect(quicklistWireUid(2)).toBeGreaterThan(quicklistWireUid(1));

    const menu = MenuProto.parse(buildMenuInfoPacket(newEngine(), nextMagic));
    expect(menu.items?.length).toBeGreaterThan(0);
    expect(menu.items?.[0]?.itemName.length).toBeGreaterThan(0);
    expect(OnboardingProto.parse(buildOnboardingPacket(2, 4, nextMagic))).toMatchObject({
      processId: 2,
      subProcessId: 4,
      cmdId: 1,
    });
  });

  it('builds teleprompt start/page packets using 4-line pages and settings', () => {
    const engine = newEngine();
    engine.telepromptSetCustom('Script', ['a', 'b', 'c', 'd', 'e'].join('\n'));
    const nextMagic = magicCounterFrom(1);
    const start = buildTelepromptStartPackets(engine, 'custom', nextMagic);
    expect(start.page?.key).toBe('teleprompt:custom:page:0');
    expect(start.page?.lineCount).toBe(4);
    expect(start.settings).toMatchObject({ totalPages: 2, totalLines: 5, displayLines: 4 });
    const parsedStart = TelepromptProto.parse(start.start);
    expect(parsedStart.startSettings?.totalPages).toBe(2);
    expect(TelepromptProto.parse(start.firstPage).pageData).toMatchObject({
      pageId: 0,
      pageLineCount: 4,
      pageText: 'a\nb\nc\nd',
    });
    expect(telepromptSettingsFor(start.page!)).toMatchObject({ displayLines: 4 });
    const fileList = TelepromptProto.parse(buildTelepromptFileListPacket(engine, nextMagic).packet).fileList;
    expect(fileList?.files.some((file) => file.fileId === 'custom')).toBe(true);
  });

  it('builds transcribe and conversate packets with code-point-safe chunks', () => {
    const engine = newEngine();
    const nextMagic = magicCounterFrom(50);
    const transcribe = buildTranscribeStartPackets(engine, nextMagic);
    expect(TranscribeProto.parse(transcribe.start).ctrlCmd).toBe(TranscribeProto.Ctrl.START);
    expect(transcribe.results.length).toBe(engine.transcribeChunks().length);
    const last = transcribe.results[transcribe.results.length - 1];
    expect(last).toBeDefined();
    if (last !== undefined) {
      const parsed = TranscribeProto.parse(last);
      expect(parsed.endFlag).toBe(1);
      expect(parsed.resultText).toBe(engine.transcribeText());
      expect(parsed.resultErr).toBeNull();
    }
    const conversate = buildConversateStartPackets(engine, nextMagic);
    expect(ConversateProto.parse(conversate.start).settings?.aiCue).toBe(1);
    // The firmware refuses a start whose cue duration does not fit one byte, and a tag without a text to open.
    expect(ConversateProto.parse(conversate.start).settings?.cueDuration).toBeLessThanOrEqual(255);
    const tags = conversate.turns.flatMap((turn) => turn.tag === null ? [] : [ConversateProto.parse(turn.tag).tagData]);
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) expect(tag?.tagTextExtend).not.toBe('');
    expect(conversate.turns.length).toBe(engine.conversateSamples().lines.length);
    const firstTurn = conversate.turns[0];
    expect(firstTurn).toBeDefined();
    if (firstTurn !== undefined) {
      expect(ConversateProto.parse(firstTurn.packet).transcribeData?.text).toBe(
        firstTurn.turn.text,
      );
    }
    const prepParsed = ConversateProto.parse(
      buildConversatePrepNoteListPacket(engine, nextMagic),
    );
    expect(prepParsed.prepNoteList?.items[0]?.title).toBe('Long id');
    expect(prepParsed.prepNoteList?.menuConfig?.curLangKey).toBe('ko');
  });

  it('builds navigation start/tick packets with parseable raw fields and terminal sessions', () => {
    const nextMagic = magicCounterFrom(30);
    const startPackets = buildNavigationStartPackets('Office', nextMagic);
    expect(startPackets).toHaveLength(2);
    expect(new ProtoReader(startPackets[0] ?? new Uint8Array()).int(1)).toBe(
      NavigationProto.Cmd.START,
    );
    const tick = buildNavigationTickPackets({
      destination: 'Office',
      tick: 6,
      transportMode: 2,
      nextMagic,
    });
    expect(tick.arrived).toBe(true);
    expect(tick.arrive).not.toBeNull();
    const basic = new ProtoReader(tick.basicInfo).message(5);
    expect(basic?.string(2)).toBe('20m');
    expect(basic?.string(5)).toBe('0m');
    expect(basic?.int(8)).toBe(2);

    const open = TerminalProto.parse(
      buildTerminalOpenPacket(['Even AI', 'Translator'], 5, nextMagic),
    );
    expect(open.open?.agents[0]).toMatchObject({ agentId: 1, displayName: 'Even AI' });
    expect(open.open?.currentSessionId).toBe(5);
    expect(open.open?.sessions[0]).toMatchObject({ sessionId: 5, agentId: 1 });
    const ask = buildTerminalAskPackets({
      prompt: 'Explain',
      sessionId: 5,
      contentId: 7,
      answer: 'A'.repeat(50),
      nextMagic,
    }).map((packet) => TerminalProto.parse(packet.payload));
    const { SessionState, ContentKind } = TerminalProto;
    expect(ask).toMatchObject([
      { sessionList: { currentSessionId: 5, sessions: [{ sessionId: 5, title: 'Explain', state: SessionState.THINKING }] } },
      { contentSession: 5, contentId: 7, contentKind: ContentKind.USER_INPUT, contentText: 'Explain' },
      { sessionStateSession: 5, sessionState: SessionState.RESPONDING },
      { contentSession: 5, contentId: 8, contentKind: ContentKind.AGENT_RESULT, contentText: 'A'.repeat(40) },
      { contentSession: 5, contentId: 8, contentKind: ContentKind.AGENT_RESULT, contentText: 'A'.repeat(50) },
      { sessionStateSession: 5, sessionState: SessionState.IDLE },
    ]);
  });

  it('builds dashboard weather/schedules and health packets with 64-bit timestamps', () => {
    const engine = newEngine();
    const nextMagic = magicCounterFrom(70);
    const demo = buildDashboardDemoPackets(engine, nextMagic);
    expect(new ProtoReader(demo.weather).int(1)).toBe(DashboardProto.Cmd.APP_RECEIVE);
    const weatherBody = new ProtoReader(demo.weather)
      .message(4)
      ?.message(3)
      ?.message(1)
      ?.message(1);
    expect(weatherBody?.float(1)).toBeCloseTo(engine.snapshot().data.weather.tempC, 4);
    expect(weatherBody?.varint(4)).toBe(BigInt(Math.trunc(EPOCH_2107_MS / 1000)));
    const weatherTs = weatherBody?.varint(4);
    expect(weatherTs !== null && weatherTs !== undefined && weatherTs > 0xffff_ffffn).toBe(true);
    const scheduleList = new ProtoReader(demo.schedules)
      .message(4)
      ?.message(3)
      ?.message(2)
      ?.message(3);
    const schedules = scheduleList?.messages(3) ?? [];
    expect(schedules.length).toBe(engine.snapshot().data.events.length);
    expect(schedules[0]?.varint(5)).toBeGreaterThan(BigInt(Math.trunc(EPOCH_2107_MS / 1000)));

    const health = buildHealthSnapshotPackets(engine, nextMagic);
    const single = HealthProto.parse(health.single).single;
    expect(single).toMatchObject({ dataType: 2, goal: 8000, value: 4321 });
    const mult = HealthProto.parse(health.mult).mult;
    expect(mult?.dataSet).toHaveLength(3);
    const sleep = HealthProto.parse(health.sleep).sleep;
    expect(sleep?.utcOffsetMinutes).toBe(540);
    expect(sleep?.segments.reduce((sum, segment) => sum + segment.durationSec, 0)).toBe(28800);
    expect(sleep?.gradeText.length).toBeGreaterThan(0);
  });

  it('uses the offset at sleep onset across midnight and daylight-saving changes', () => {
    const wake = Date.UTC(2026, 2, 8, 11);
    const clock = createFixedClock(wake, -240);
    const engine = new G2AppsLocalEngine({
      clock: { ...clock, timeZone: { ...clock.timeZone, offsetMinutesAt: (at) => at < Date.UTC(2026, 2, 8, 7) ? -300 : -240 } },
    });
    const sleep = HealthProto.parse(buildHealthSnapshotPackets(engine, magicCounterFrom(0)).sleep).sleep;
    expect(sleep?.utcOffsetMinutes).toBe(-300);
  });

  it('builds EvenHub create, fragment and rebuild packets aligned to tile payloads', () => {
    const tiles = EvenHubImage.sampleTiles().slice(0, 2);
    const nextMagic = magicCounterFrom(200);
    const create = evenHubImageCreatePacket({
      title: 'A title that is too long',
      tiles,
      sessionId: 77,
      nextMagic,
    });
    const createReader = new ProtoReader(create);
    expect(createReader.int(1)).toBe(EvenHubCmd.CREATE_PAGE);
    const createBody = createReader.message(3);
    expect(createBody?.int(5)).toBe(EvenHubProto.PAGE_WIDGET_ID);
    expect(createBody?.int(7)).toBe(77);
    expect(createBody?.int(1)).toBe(3); // nav + 2 image containers
    const imageContainers = createBody?.messages(4) ?? [];
    expect(imageContainers).toHaveLength(2);
    expect(imageContainers[0]?.string(6)).toBe('img0');
    expect(imageContainers[1]?.int(5)).toBe(11);

    const images = evenHubPageImagesForTiles(tiles);
    expect(images.map((image) => [image.id, image.name, image.width, image.height])).toEqual([
      [10, 'img0', 288, 144],
      [11, 'img1', 288, 144],
    ]);
    const firstTile = tiles[0];
    expect(firstTile).toBeDefined();
    if (firstTile === undefined) return;
    const fragments = EvenHubImage.planFragments(
      firstTile.id,
      firstTile.bmp,
      EvenHubImage.SAFE_FRAGMENT_SIZE,
    );
    const fragment = evenHubImageFragmentPacket({
      tileIndex: 0,
      tileBmpSize: firstTile.bmp.length,
      sessionId: 77,
      fragmentIndex: fragments[0]?.index ?? 0,
      data: fragments[0]?.data ?? new Uint8Array(),
      nextMagic,
    });
    const fragReader = new ProtoReader(fragment);
    expect(fragReader.int(1)).toBe(EvenHubCmd.IMAGE_RAW_DATA);
    const fragBody = fragReader.message(5);
    expect(fragBody?.string(2)).toBe('img0');
    expect(fragBody?.int(3)).toBe(77);
    expect(fragBody?.int(4)).toBe(firstTile.bmp.length);
    expect(fragBody?.int(6)).toBe(0);
    expect(fragBody?.int(7)).toBe(fragments[0]?.data.length);
    expect(fragBody?.bytes(8)).toEqual(fragments[0]?.data);
    expect((fragBody?.bytes(8)?.length ?? 0) <= 4096).toBe(true);
    const rebuild = new ProtoReader(evenHubImageRebuildPacket({
      title: 'Rebuild',
      tiles,
      nextMagic,
    }));
    expect(rebuild.int(1)).toBe(EvenHubCmd.REBUILD_PAGE);
    expect(rebuild.message(7)?.messages(4)).toHaveLength(2);
    const menu = new ProtoReader(buildEvenHubMenuPacket({
      title: 'Menu',
      itemNames: ['One', 'Two'],
      sessionId: 9,
      nextMagic,
    }));
    expect(menu.int(1)).toBe(EvenHubCmd.CREATE_PAGE);
    const menuBody = menu.message(3);
    expect(menuBody?.int(7)).toBe(9);
    expect(menuBody?.message(6)?.messages(1)).toHaveLength(2);
    expect(menuBody?.message(6)?.messages(1).map((item) => item.string(1))).toEqual([
      'One',
      'Two',
    ]);
  });

  it('builds DashboardExt layout files that parse back and fragment at 4094 bytes', () => {
    const layout = buildDashboardExtLayoutFile({
      extPos: 2,
      extWidgets: [0, 2, 3, 7],
      extUserExtName: 'Custom',
      extMini: true,
      extLayoutX: 4,
      extLayoutY: 6,
      extLayoutHeight: 40,
      extLayoutLength: 200,
    });
    expect(layout.bytes.length).toBeGreaterThan(0);
    expect(layout.parsed.version).toBe('1.0.0');
    expect(layout.parsed.pos).toBe(2);
    expect(layout.rejection).toBeNull();
    expect(layout.input.userExtCfg?.[0]?.widgetPositionIndex).toBe(3);
    expect(layout.parsed.widgetSeq).toEqual([0, 2, 3, 7]);
    expect(layout.parsed.userExtNames).toEqual(['Custom']);
    const again = DashboardExtLayout.parse(layout.bytes);
    expect(again.hash).toBe(layout.parsed.hash);
    expect(again.hash.length).toBe(31);
    expect(layout.fragments.every((fragment) => fragment.length <= 4094)).toBe(true);
    expect(layout.fragments.map((fragment) => fragment.length).reduce((a, b) => a + b, 0)).toBe(
      layout.bytes.length,
    );
    if (layout.bytes.length > 4094) {
      expect(layout.fragments.length).toBeGreaterThan(1);
    }
  });

  it('keeps service ids stable for every app family and int64 round-trips', () => {
    expect({
      dashboard: G2Sid.UI_DASHBOARD,
      menu: G2Sid.UI_MENU,
      notification: G2Sid.UI_NOTIFICATION,
      translate: G2Sid.UI_TRANSLATE,
      teleprompt: G2Sid.UI_TELEPROMPT,
      ai: G2Sid.UI_EVEN_AI,
      navigation: G2Sid.UI_NAVIGATION,
      setting: G2Sid.UI_SETTING,
      transcribe: G2Sid.UI_TRANSCRIBE,
      conversate: G2Sid.UI_CONVERSATE,
      quicklist: G2Sid.UI_QUICKLIST,
      syncInfo: G2Sid.SERVICE_SYNC_INFO,
      health: G2Sid.UI_HEALTH,
      onboarding: G2Sid.UI_ONBOARDING,
      note: G2Sid.UI_NOTE,
      audioReport: G2Sid.UI_AUDIO_REPORT,
      dashboardExt: G2Sid.SERVICE_MODULE_DASHBOARD_EXT,
      moduleConfig: G2Sid.SERVICE_MODULE_CONFIGURE,
      terminal: G2Sid.UI_TERMINAL,
      glassesCase: G2Sid.UX_GLASSES_CASE,
      ringRelay: G2Sid.UX_RING_DATA_RELAY,
      evenHub: G2Sid.UI_EVENHUB,
    }).toMatchObject({
      dashboard: 0x01,
      menu: 0x03,
      notification: 0x04,
      translate: 0x05,
      teleprompt: 0x06,
      ai: 0x07,
      navigation: 0x08,
      setting: 0x09,
      transcribe: 0x0a,
      conversate: 0x0b,
      quicklist: 0x0c,
      syncInfo: 0x0d,
      health: 0x0e,
      onboarding: 0x10,
      note: 0x12,
      audioReport: 0x13,
      dashboardExt: 0x1f,
      moduleConfig: 0x20,
      terminal: 0x30,
      glassesCase: 0x81,
      ringRelay: 0x91,
      evenHub: 0xe0,
    });
    const writer = new ProtoWriter();
    writer.int64(1, 9_000_000_000_000n);
    expect(new ProtoReader(writer.toByteArray()).varint(1)).toBe(9_000_000_000_000n);
  });
});
