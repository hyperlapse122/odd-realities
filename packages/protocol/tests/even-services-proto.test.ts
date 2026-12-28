import { describe, expect, it } from 'vitest';
import { decodeUtf8, encodeUtf8 } from '../src/byte/utf8.js';
import { encodeHex } from '../src/hex.js';
import {
  G2Package,
  HealthProto,
  NoteProto,
  QuicklistProto,
  TranslateProto,
} from '../src/g2/even-protocols.js';
import { ProtoReader, ProtoWriter } from '../src/g2/proto.js';
import {
  ConversateProto,
  DashboardExtProto,
  DashboardProto,
  LoggerProto,
  MenuProto,
  NavigationProto,
  OnboardingProto,
  TelepromptProto,
  TerminalProto,
  TracepointProto,
  TranscribeProto,
} from '../src/g2/even-services-proto.js';
import { requireAt, requireValue } from './helpers.js';

describe('EvenServicesProtoTest', () => {
  it('noteDirectionsMatchOfficialSchema', () => {
    const item = {
      noteId: Uint8Array.from({ length: 16 }, (_, index) => index),
      displayTime: '10:00',
      isPinned: true,
      title: 'Title',
      summary: 'Summary',
    };
    const list = NoteProto.listItem(
      5,
      1,
      NoteProto.UpdateType.FULL,
      NoteProto.BatchDir.INIT,
      NoteProto.BatchStatus.OK,
      [item],
      0,
      null,
      7,
    );
    const reader = new ProtoReader(list);
    expect(reader.int(1)).toBe(NoteProto.AppCmd.LIST_ITEM);
    expect(reader.int(2)).toBe(5);
    const listMessage = requireValue(reader.message(3), 'list item');
    const itemMessage = requireValue(listMessage.message(7), 'note item');
    const noteId = requireValue(itemMessage.bytes(1), 'noteId');
    expect(noteId).toEqual(item.noteId);
    const title = requireValue(itemMessage.bytes(4), 'title');
    expect(decodeUtf8(title)).toBe('Title');
    expect(listMessage.int(10)).toBe(7);

    const request = NoteProto.parse(
      G2Package.build(
        NoteProto.OsCmd.LIST_REQUEST,
        9,
        7,
        new ProtoWriter().intAlways(1, 2).intAlways(3, 44).toByteArray(),
      ),
    );
    expect(request.cmd).toBe(NoteProto.OsCmd.LIST_REQUEST);
    const listRequest = requireValue(request.listReq, 'listReq');
    expect(listRequest.dir).toBe(2);
    expect(listRequest.requestId).toBe(44);

    const meta = NoteProto.detailMeta(
      1,
      Uint8Array.of(1),
      'Title',
      '10:00',
      false,
      3,
      12,
      0,
      5,
    );
    expect(new ProtoReader(meta).int(1)).toBe(2);
    expect(
      new ProtoReader(meta).all().find((field) => field.number === 4)?.number,
    ).toBe(4);
  });

  it('quicklistAndHealthRoundTrip', () => {
    const quicklist = QuicklistProto.fullUpdate(3, [
      {
        uid: 1,
        index: 0,
        isCompleted: false,
        timestamp: 0n,
        title: 'Water',
        errorCode: 0,
        tsType: 0,
      },
    ]);
    const parsedQuicklist = QuicklistProto.parse(quicklist);
    expect(parsedQuicklist.cmd).toBe(QuicklistProto.Cmd.MULT_ITEMS);
    const mult = requireValue(parsedQuicklist.multItems, 'mult items');
    expect(mult.items).toHaveLength(1);
    expect(requireAt(mult.items, 0, 'quicklist item').title).toBe('Water');

    const single = {
      dataType: HealthProto.DataType.STEPS,
      goal: 8000,
      value: 4321.5,
      avgValue: 5000.0,
      duration: 0,
      errorCode: 0,
      trend: 0,
      minValue: 100.0,
      maxValue: 9000.0,
    };
    const parsed = HealthProto.parse(HealthProto.single(4, single));
    expect(parsed.cmd).toBe(HealthProto.Cmd.SINGLE_DATA);
    const parsedSingle = requireValue(parsed.single, 'single');
    expect(parsedSingle.value).toBeCloseTo(4321.5, 4);
    expect(parsedSingle.goal).toBe(8000);
  });

  it('telepromptTerminalAndDashboardShapes', () => {
    const teleprompt = TelepromptProto.start(7, { totalPages: 3, totalLines: 12 });
    const telepromptReader = new ProtoReader(teleprompt);
    const telepromptBody = requireValue(telepromptReader.message(3), 'teleprompt body');
    expect(requireValue(telepromptBody.message(2), 'teleprompt setting').int(4)).toBe(3);
    expect(telepromptBody.int(1)).toBe(TelepromptProto.Ctrl.START);

    const terminal = TerminalProto.open(9, {
      agents: [{ agentId: 1, displayName: 'Even AI' }],
      currentSessionId: 0,
      sessions: [],
    });
    const terminalPacket = TerminalProto.parse(terminal);
    expect(terminalPacket.cmdId).toBe(TerminalProto.Cmd.OPEN);
    expect(
      requireAt(requireValue(terminalPacket.open, 'open context').agents, 0, 'agent')
        .displayName,
    ).toBe('Even AI');

    const dashboard = DashboardProto.weather(2, {
      temperature: 22.0,
      statusString: 'Clear',
    });
    const dashboardReader = new ProtoReader(dashboard);
    expect(dashboardReader.int(1)).toBe(DashboardProto.Cmd.APP_RECEIVE);
    const dashboardReceive = requireValue(
      dashboardReader.message(4),
      'dashboard receive',
    );
    expect(dashboardReceive.message(3)).not.toBeNull();

    const menu = MenuProto.sendMenuInfo(4, [
      { itemType: 0, iconNum: 1, itemName: 'Translate', itemAppId: 5 },
    ]);
    expect(
      requireValue(
        requireValue(new ProtoReader(menu).message(3), 'menu info').message(2),
        'menu item',
      ).string(3),
    ).toBe('Translate');
  });
});

describe('EvenServicesProtoPortableCoverage', () => {
  it('puts the command id the firmware dispatches on beside each payload', () => {
    const tpStart = TelepromptProto.start(7, {});
    const tpReader = new ProtoReader(tpStart);
    expect(tpReader.int(1)).toBe(1);
    expect(tpReader.message(3)).not.toBeNull();

    const translatePacket = TranslateProto.parse(TranslateProto.modeSwitch(4, 2));
    expect(translatePacket.cmd).toBe(TranslateProto.Cmd.MODE_SWITCH);
    expect(translatePacket.mode).toBe(2);

    const transcribeStart = TranscribeProto.start(8, 3);
    const transcribeReader = new ProtoReader(transcribeStart);
    expect(transcribeReader.int(1)).toBe(1);
    expect(transcribeReader.message(3)?.int(2)).toBe(3);

    const conversateHeartbeat = ConversateProto.heartbeat(9);
    const conversateReader = new ProtoReader(conversateHeartbeat);
    expect(conversateReader.int(1)).toBe(255);
    expect(conversateReader.has(11)).toBe(true);

    const favorites = NavigationProto.favoriteList(
      1,
      [
        { name: 'Home', icon: 1 },
        { name: 'Work', icon: 2 },
      ],
      0,
    );
    const favoritesReader = new ProtoReader(favorites);
    expect(favoritesReader.int(1)).toBe(2);
    const favBody = requireValue(favoritesReader.message(4), 'favorite list');
    expect(favBody.int(1)).toBe(2);
    expect(favBody.repeatedStrings(2)).toEqual(['Home', 'Work']);
    expect(favBody.repeatedInts(3)).toEqual([1, 2]);

    const menu = MenuProto.sendMenuInfo(2, []);
    const menuReader = new ProtoReader(menu);
    expect(menuReader.int(1)).toBe(0);
    expect(menuReader.has(3)).toBe(true);

    const onboardingConfig = OnboardingProto.config(5, 1, 9);
    const onboardingReader = new ProtoReader(onboardingConfig);
    expect(onboardingReader.int(1)).toBe(1);
    expect(
      requireValue(onboardingReader.message(3), 'onboarding config').message(3)?.int(1),
    ).toBe(9);
  });

  it('roundTripsTranscribeConversateNavigationAndOnboarding', () => {
    const transcribeResult = TranscribeProto.parse(
      TranscribeProto.result(2, 'hello', true, 0, 'speaker'),
    );
    expect(transcribeResult.cmdId).toBe(2);
    expect(transcribeResult.resultText).toBe('hello');
    expect(transcribeResult.endFlag).toBe(1);
    expect(transcribeResult.speaker).toBe('speaker');
    const notify = new ProtoWriter()
      .message(5, new ProtoWriter().intAlways(1, 3).intAlways(2, 4).toByteArray())
      .toByteArray();
    const parsedNotify = TranscribeProto.parse(notify);
    expect(parsedNotify.notify).toEqual([3, 4]);

    const conversateStart = ConversateProto.start(1, {});
    const conversateBody = requireValue(
      new ProtoReader(conversateStart).message(3),
      'conversate control',
    );
    const settings = requireValue(conversateBody.message(2), 'settings');
    expect(settings.int(1)).toBe(1);
    expect(settings.int(2)).toBe(1);
    expect(settings.int(4)).toBe(1);

    const prepList = ConversateProto.parse(
      ConversateProto.prepNoteList(1, {
        items: [{ id: 1, title: 'Note' }],
        selectId: 2,
        menuConfig: {
          transcribe: 1,
          aiCue: 1,
          curLangKey: 'en',
          langKeys: [['en', 'English']],
        },
      }),
    );
    const prepNoteList = requireValue(prepList.prepNoteList, 'prep note list');
    expect(prepNoteList.items[0]?.title).toBe('Note');
    expect(prepNoteList.menuConfig?.curLangKey).toBe('en');
    expect(prepNoteList.menuConfig?.langKeys).toEqual([['en', 'English']]);

    const navigation = NavigationProto.basicInfo(1, {
      directionSignIndex: 2,
      distance: '10m',
      roadName: 'Road',
      spendTime: '5m',
      remainDistance: '100m',
      etaTime: '12:00',
      speed: '20',
      method: 1,
    });
    const navigationReader = new ProtoReader(navigation);
    expect(navigationReader.int(1)).toBe(NavigationProto.Cmd.BASIC_INFO);
    expect(navigationReader.int(2)).toBe(1);
    const navigationBody = requireValue(navigationReader.message(5), 'basic info');
    expect(navigationBody.int(1)).toBe(2);
    expect(navigationBody.string(2)).toBe('10m');
    expect(navigationBody.int(8)).toBe(1);
    expect(navigationBody.int(10)).toBe(0);

    const onboarding = OnboardingProto.parse(
      OnboardingProto.config(2, OnboardingProto.Process.TOUCH, 9),
    );
    expect(onboarding.processId).toBe(OnboardingProto.Process.TOUCH);
    expect(onboarding.subProcessId).toBe(9);
    const event = new ProtoWriter()
      .message(
        5,
        new ProtoWriter()
          .intAlways(1, OnboardingProto.Event.WEAR_STATUS)
          .intAlways(2, 7)
          .intAlways(3, 1)
          .toByteArray(),
      )
      .toByteArray();
    const parsedEvent = OnboardingProto.parse(event);
    expect(parsedEvent.event).toBe(OnboardingProto.Event.WEAR_STATUS);
    expect(parsedEvent.errCode).toBe(1);
  });

  it('roundTripsDashboardNewsMenuTerminalLoggerAndDashboardExt', () => {
    const news = DashboardProto.parse(
      DashboardProto.newsWidget(1, [
        { newsId: 1, title: 'Headline', reportTime: 100n, source: 'Src', content: 'Body' },
      ]),
    );
    expect(news.cmdId).toBe(DashboardProto.Cmd.APP_RECEIVE);
    const schedule = DashboardProto.parse(
      DashboardProto.schedules(1, [
        { scheduleId: 1, title: 'Meet', location: 'Here', time: '10:00', endTimestamp: 5n },
      ]),
    );
    expect(schedule.cmdId).toBe(DashboardProto.Cmd.APP_RECEIVE);
    const appRequest = DashboardProto.parse(DashboardProto.appRequest(1, false));
    expect(appRequest.cmdId).toBe(DashboardProto.Cmd.APP_RECEIVE);
    const parsedMenu = MenuProto.parse(
      MenuProto.sendMenuInfo(1, [{ itemType: 1, iconNum: 2, itemName: 'N', itemAppId: 3 }]),
    );
    expect(parsedMenu.items?.[0]?.itemName).toBe('N');

    const terminal = TerminalProto.parse(
      TerminalProto.open(1, {
        agents: [{ agentId: 1, displayName: 'AI' }],
        currentSessionId: 2,
        sessions: [{ sessionId: 2, title: 'Chat', agentId: 1, state: 1 }],
      }),
    );
    expect(terminal.open?.sessions[0]?.title).toBe('Chat');
    const switchResult = TerminalProto.parse(
      TerminalProto.operationResult(1, TerminalProto.Cmd.SESSION_SWITCH_RESULT, 0),
    );
    expect(switchResult.operationResult).toBe(0);
    const newResult = TerminalProto.parse(
      TerminalProto.operationResult(1, TerminalProto.Cmd.NEW_SESSION_RESULT, 1),
    );
    expect(newResult.operationResult).toBe(1);
    const listUpdate = TerminalProto.parse(
      TerminalProto.sessionListUpdate(1, {
        currentSessionId: 3,
        sessions: [{ sessionId: 3, title: 'New', agentId: 2, state: 2 }],
      }),
    );
    expect(listUpdate.sessionList?.currentSessionId).toBe(3);
    const query = TerminalProto.parse(
      TerminalProto.query(1, 4, 'Q?', [[1, 'A'], [2, 'B']], 3),
    );
    expect(query.queryOptions).toEqual([[1, 'A'], [2, 'B']]);

    const log = LoggerProto.parse(
      new ProtoWriter()
        .intAlways(1, 0)
        .intAlways(2, 1)
        .intAlways(3, 1)
        .string(5, 'log')
        .message(6, new ProtoWriter().string(1, 'a.log').string(1, 'b.log').toByteArray())
        .toByteArray(),
    );
    expect(log.bleTransEn).toBe(1);
    expect(log.requestNames).toEqual(['a.log', 'b.log']);
    expect(TracepointProto.parse(new ProtoWriter().intAlways(1, 0).toByteArray()).result).toBeNull();

    const fileInfo = DashboardExtProto.parse(
      new ProtoWriter()
        .intAlways(1, 4)
        .intAlways(2, 2)
        .message(
          4,
          new ProtoWriter()
            .intAlways(1, 1)
            .bytesAlways(2, encodeUtf8('1.0'))
            .bytesAlways(3, encodeUtf8('hash'))
            .toByteArray(),
        )
        .message(8, new ProtoWriter().intAlways(1, 7).intAlways(6, 1).toByteArray())
        .message(9, new ProtoWriter().intAlways(1, 7).intAlways(6, 0).toByteArray())
        .message(
          11,
          new ProtoWriter()
            .message(1, new ProtoWriter().message(1, new ProtoWriter().intAlways(1, 1).toByteArray()).toByteArray())
            .message(2, new ProtoWriter().intAlways(1, 2).bytes(5, Uint8Array.of(1, 2)).toByteArray())
            .toByteArray(),
        )
        .message(12, new ProtoWriter().intAlways(1, 3).intAlways(2, 0).toByteArray())
        .toByteArray(),
    );
    expect(fileInfo.pbInfo?.version).toBe('1.0');
    expect(fileInfo.sendFile?.osStatus).toBe(0);
    expect(fileInfo.resFile?.osStatus).toBe(0);
    expect(fileInfo.widgetCtx?.subCmd).toBe(3);
    expect(fileInfo.widgetCtxUpdate?.imageWidgetPosition).toBe(2);
    expect(fileInfo.widgetCtxUpdate?.imageRawDataSize).toBe(2);
    expect(fileInfo.widgetCtxUpdate?.textItems).toBe(1);
  });

  it('names every teleprompt and conversate command as the firmware does', () => {
    const command = (payload: Uint8Array) => new ProtoReader(payload).int(1);
    expect([
      TelepromptProto.close(1),
      TelepromptProto.fileList(1, []),
      TelepromptProto.pageData(1, {}),
      TelepromptProto.aiSync(1, 0, 0, 0),
      TelepromptProto.globalModeUpdate(1, 1),
      TelepromptProto.scrollSync(1, 0, 0),
      TelepromptProto.modeSwitchResponse(1),
      TelepromptProto.heartBeat(1, {}),
    ].map(command)).toEqual([1, 2, 3, 4, 5, 165, 169, 255]);
    expect([
      ConversateProto.pause(1),
      ConversateProto.prepNoteList(1, {}),
      ConversateProto.tagData(1, {}),
      ConversateProto.transcribeData(1, 'a', false),
      ConversateProto.prepNotePacket(1, 0, 'a'),
      ConversateProto.interfaceSwitchResponse(1, 0, 1, 1),
      ConversateProto.langSwitchResponse(1, 0),
      ConversateProto.heartbeat(1),
    ].map(command)).toEqual([1, 3, 5, 6, 7, 165, 167, 255]);
  });

  it('keeps Conversate magic separate from control opcodes', () => {
    expect(encodeHex(ConversateProto.close(1)).toLowerCase()).toBe('080110011a020802');
    expect(encodeHex(ConversateProto.start(7, {})).toLowerCase()).toBe(
      '080110071a0e0801120a08011001180020012800',
    );
  });

  it('sends a compressed dashboard layout fragment', () => {
    const payload = DashboardExtProto.sendPbFileData(
      13,
      0x1234,
      5000,
      1,
      4094,
      Uint8Array.of(0x00, 0x01, 0x7f, 0x80, 0xff, 0x55, 0xaa),
      1,
    );
    expect(encodeHex(payload).toLowerCase()).toBe('0805100d421608b4241088271801200128fe1f320700017f80ff55aa');
  });

  it('encodes a widget context response', () => {
    expect(encodeHex(DashboardExtProto.widgetCtxResponse(19, 2, 2, 5, 77, 3)).toLowerCase()).toBe('08091013620c0802100018022005284d3003');
  });

  it('reads back every widget context response field', () => {
    const packet = DashboardExtProto.parse(DashboardExtProto.widgetCtxResponse(19, 2, 2, 5, 77, 3));
    expect(packet.cmdId).toBe(9);
    expect(packet.magic).toBe(19);
    expect(packet.widgetCtx).toEqual({
      subCmd: 2,
      status: 0,
      widgetPositionIndex: 2,
      userExtIndex: 5,
      mapSessionId: 77,
      mapFragmentIndex: 3,
    });
  });
});
