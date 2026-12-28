import { describe, expect, it } from 'vitest';
import { decodeUtf8, encodeUtf8 } from '../src/byte/utf8.js';
import { encodeHex } from '../src/hex.js';
import {
  AudioReportProto,
  G2Package,
  G2ServiceCatalog,
  GenericDataPackage,
  GlassesCaseProto,
  HealthProto,
  ModuleConfigProto,
  NoteProto,
  NotificationProto,
  QuicklistProto,
  RingRelayProto,
  SyncInfoProto,
  TranslateProto,
} from '../src/g2/even-protocols.js';
import { ProtoReader, ProtoWriter } from '../src/g2/proto.js';
import { requireValue } from './helpers.js';

describe('EvenProtocolsPortableCoverage', () => {
  it('preserves optional ZigZag-encoded sleep UTC offsets', () => {
    const legacy = HealthProto.sleepDetail(1, {});
    expect(new ProtoReader(legacy).message(7)?.has(6)).toBe(false);
    expect(HealthProto.parse(legacy).sleep).not.toHaveProperty('utcOffsetMinutes');

    for (const [utcOffsetMinutes, encoded] of [[-330, 659n], [0, 0n], [540, 1080n]] as const) {
      const payload = HealthProto.sleepDetail(1, { utcOffsetMinutes });
      expect(new ProtoReader(payload).message(7)?.varint(6)).toBe(encoded);
      expect(HealthProto.parse(payload).sleep?.utcOffsetMinutes).toBe(utcOffsetMinutes);
    }
  });

  it('packagesGenericFieldsAndCatalogsServices', () => {
    const fields = new Map<number, Uint8Array>([
      [4, new ProtoWriter().intAlways(1, 1).toByteArray()],
      [3, new ProtoWriter().intAlways(1, 2).toByteArray()],
    ]);
    const payload = G2Package.buildWithFields(7, 9, fields);
    const reader = new ProtoReader(payload);
    expect(G2Package.commandId(payload)).toBe(7);
    expect(G2Package.magic(payload)).toBe(9);
    expect(reader.message(3)?.int(1)).toBe(2);
    expect(reader.message(4)?.int(1)).toBe(1);
    expect(new ProtoReader(G2Package.build(0, 0)).int(1)).toBe(0);
    expect(G2ServiceCatalog.entries).toHaveLength(30);
    expect(G2ServiceCatalog.entries.find(([sid]) => sid === 0xe0)?.[1]).toBe('EvenHub');
  });

  it('roundTripsTranslateControlResultNotifyAndSwitches', () => {
    const full = TranslateProto.ctrlFull(
      1,
      TranslateProto.Ctrl.OPEN,
      encodeUtf8('ko-en'),
      true,
      [
        { key: 'ko', text: 'Korean' },
        { key: 'en', text: '' },
      ],
      'ko',
      '',
    );
    const packet = TranslateProto.parse(full);
    expect(packet.cmd).toBe(TranslateProto.Cmd.CTRL);
    const control = requireValue(packet.control, 'control');
    expect(control.cmd).toBe(TranslateProto.Ctrl.OPEN);
    expect(decodeUtf8(requireValue(control.languagePair, 'languagePair'))).toBe('ko-en');
    expect(control.useAudio).toBe(1);
    expect(control.langList).toEqual([
      { key: 'ko', text: 'Korean' },
      { key: 'en', text: '' },
    ]);
    expect(control.srcKey).toBe('ko');
    expect(control.dstKey).toBe('');
    expect(TranslateProto.parse(TranslateProto.open(1, 'en-ko', false)).control?.useAudio).toBe(0);
    expect(TranslateProto.parse(TranslateProto.close(1)).control?.cmd).toBe(TranslateProto.Ctrl.CLOSE);
    expect(TranslateProto.parse(TranslateProto.pause(1)).control?.cmd).toBe(TranslateProto.Ctrl.PAUSE);
    expect(TranslateProto.parse(TranslateProto.resume(1)).control?.cmd).toBe(TranslateProto.Ctrl.RESUME);

    const result = new ProtoWriter()
      .message(
        4,
        new ProtoWriter()
          .bytesAlways(1, encodeUtf8('source'))
          .bytesAlways(2, encodeUtf8('target'))
          .intAlways(3, 0)
          .intAlways(4, 1)
          .bytesAlways(5, encodeUtf8('speaker'))
          .toByteArray(),
      )
      .toByteArray();
    const parsedResult = requireValue(TranslateProto.parse(result).result, 'result');
    expect(parsedResult.srcText).toBe('source');
    expect(parsedResult.dstText).toBe('target');
    expect(parsedResult.endFlag).toBe(1);
    expect(parsedResult.speaker).toBe('speaker');
    const notify = TranslateProto.parse(
      new ProtoWriter()
        .message(5, new ProtoWriter().intAlways(1, 161).intAlways(2, 0).toByteArray())
        .toByteArray(),
    );
    expect(notify.notify).toEqual({ cmd: 161, errorCode: 0 });
    const langReq = TranslateProto.parse(TranslateProto.langSwitchRequest(1, 'ja'));
    expect(langReq.langSwitchKey).toBe('ja');
    expect(TranslateProto.parse(TranslateProto.langSwitchResponse(1, 0)).langSwitchError).toBe(0);
    expect(TranslateProto.parse(TranslateProto.response(1, 4)).resp?.errorCode).toBe(4);
    expect(TranslateProto.parse(TranslateProto.heartbeat(1)).cmd).toBe(TranslateProto.Cmd.HEARTBEAT);
  });

  it('roundTripsAudioReportControlAndParseFallbacks', () => {
    const start = AudioReportProto.start(1);
    const parsed = AudioReportProto.parse(start);
    expect(parsed.ctrlCmd).toBe(AudioReportProto.Ctrl.START);
    expect(parsed.promptText).toBe('Even audio report');
    const stop = AudioReportProto.parse(AudioReportProto.stop(1));
    expect(stop.ctrlCmd).toBe(AudioReportProto.Ctrl.STOP);
    expect(stop.promptText).toBeNull();
    const notify = AudioReportProto.parse(
      new ProtoWriter()
        .intAlways(1, AudioReportProto.Cmd.STATUS_NOTIFY)
        .message(4, new ProtoWriter().intAlways(1, AudioReportProto.Result.COMPLETED).toByteArray())
        .message(5, new ProtoWriter().intAlways(1, 0).toByteArray())
        .toByteArray(),
    );
    expect(notify.notify?.result).toBe(AudioReportProto.Result.COMPLETED);
    expect(notify.commError).toBe(0);
    expect(AudioReportProto.parseCommError(new Uint8Array(0))).toBeNull();
  });

  it('roundTripsNoteRequestsControlDraftAndStatus', () => {
    const detailReq = NoteProto.parse(
      NoteProto.ctrl(1, NoteProto.Ctrl.DETAIL_INVALID, null, 0, Uint8Array.of(0xab, 0xcd)),
    );
    expect(detailReq.control?.cmd).toBe(NoteProto.Ctrl.DETAIL_INVALID);
    expect(detailReq.control?.noteId).toEqual(Uint8Array.of(0xab, 0xcd));
    expect(NoteProto.parse(NoteProto.close(1)).control?.cmd).toBe(NoteProto.Ctrl.CLOSE);
    expect(NoteProto.parse(NoteProto.refresh(1)).control?.cmd).toBe(NoteProto.Ctrl.REFRESH);

    const page = NoteProto.parse(
      NoteProto.detailPage(1, Uint8Array.of(1), 2, 3, 'page text', 4, 5, 6),
    );
    const parsedPage = requireValue(page.detailPage, 'detail page');
    expect(parsedPage.pageId).toBe(2);
    expect(parsedPage.pageText).toBe('page text');
    expect(parsedPage.startLine).toBe(4);
    expect(parsedPage.requestId).toBe(5);
    expect(parsedPage.errorCode).toBe(6);
    expect(page.text).toBe('page text');
    expect(page.errorCode).toBe(6);

    const detailRequest = NoteProto.parse(
      G2Package.build(
        NoteProto.OsCmd.DETAIL_REQUEST,
        2,
        8,
        new ProtoWriter()
          .bytesAlways(1, Uint8Array.of(0x0a, 0xff))
          .intAlways(2, 7)
          .toByteArray(),
      ),
    );
    expect(detailRequest.detailReq?.requestId).toBe(7);
    expect(detailRequest.text).toBe('0AFF');

    const listRequest = NoteProto.parse(
      G2Package.build(
        NoteProto.OsCmd.LIST_REQUEST,
        2,
        7,
        new ProtoWriter().intAlways(1, 2).intAlways(3, 44).toByteArray(),
      ),
    );
    expect(listRequest.text).toBe('dir=2');
    expect(listRequest.errorCode).toBeNull();

    const status = NoteProto.parse(
      G2Package.build(
        NoteProto.OsCmd.STATUS_NOTIFY,
        2,
        11,
        new ProtoWriter()
          .intAlways(1, 1)
          .intAlways(2, 0)
          .intAlways(3, 2)
          .toByteArray(),
      ),
    );
    expect(status.statusNotify?.entry).toBe(0);
    expect(status.errorCode).toBe(2);

    const draft = NoteProto.parse(NoteProto.draftAsrResult(1, 0, 'draft', 2, false));
    expect(draft.draftAsr?.text).toBe('draft');
    expect(draft.draftAsr?.isFinal).toBe(false);
    expect(NoteProto.parse(NoteProto.commResp(1, 161, 0)).commResp).toEqual({
      ackedCommand: 161,
      errorCode: 0,
    });
    const loadDone = NoteProto.parse(
      G2Package.build(
        NoteProto.OsCmd.PAGE_LOAD_DONE,
        2,
        10,
        new ProtoWriter()
          .bytesAlways(1, Uint8Array.of(9))
          .intAlways(2, 1)
          .intAlways(3, 2)
          .toByteArray(),
      ),
    );
    expect(loadDone.loadDone?.startPageId).toBe(1);
    expect(loadDone.loadDone?.endPageId).toBe(2);
    const network = NoteProto.parse(
      new ProtoWriter()
        .intAlways(1, NoteProto.OsCmd.COMM_RESP)
        .message(16, new ProtoWriter().boolAlways(1, true).toByteArray())
        .toByteArray(),
    );
    expect(network.networkDisconnected).toBe(true);
  });

  it('roundTripsQuicklistItemsEventsAndForegroundParser', () => {
    const item = QuicklistProto.parse(
      QuicklistProto.item(1, {
        uid: 1,
        index: 2,
        isCompleted: true,
        timestamp: 0x0102030405n,
        title: 'Task',
        errorCode: 0,
        tsType: QuicklistProto.TsType.TIME,
      }),
    );
    expect(item.item?.timestamp).toBe(0x0102030405n);
    expect(item.item?.tsType).toBe(QuicklistProto.TsType.TIME);
    expect(QuicklistProto.parseText(QuicklistProto.addItem(1, {
      uid: 2,
      index: 5,
      isCompleted: false,
      timestamp: 0n,
      title: 'Added',
      errorCode: null,
      tsType: QuicklistProto.TsType.DATETIME,
    }))).toBe('Added');
    const addReader = new ProtoReader(
      QuicklistProto.addItem(1, {
        uid: 2,
        index: 5,
        isCompleted: false,
        timestamp: 0n,
        title: 'Added',
        errorCode: null,
        tsType: 0,
      }),
    );
    const addBody = requireValue(addReader.message(3), 'quicklist item');
    expect(addBody.int(2)).toBe(0);
    expect(addBody.has(6)).toBe(false);
    expect(addBody.has(7)).toBe(false);

    const comm = QuicklistProto.parse(QuicklistProto.commResp(1, 3, 0));
    expect(comm.commRespAcked).toBe(3);
    expect(comm.commRespError).toBe(0);

    const event = QuicklistProto.parse(
      new ProtoWriter()
        .intAlways(1, QuicklistProto.Cmd.EVENT)
        .message(5, new ProtoWriter().intAlways(1, 1).intAlways(2, 9).toByteArray())
        .toByteArray(),
    );
    expect(event.event?.event).toBe(QuicklistProto.EventType.UPDATE_DATA_UP);
    expect(event.event?.errorCode).toBeNull();
    const foreground = QuicklistProto.parse(
      new ProtoWriter()
        .intAlways(1, 6)
        .message(
          8,
          new ProtoWriter()
            .intAlways(1, 2)
            .intAlways(2, 1)
            .message(3, new ProtoWriter().bytesAlways(1, encodeUtf8('Title')).toByteArray())
            .bytesAlways(4, encodeUtf8('Done'))
            .toByteArray(),
        )
        .message(7, new ProtoWriter().intAlways(1, 1).bytesAlways(2, encodeUtf8('asr')).toByteArray())
        .toByteArray(),
    );
    expect(foreground.foregroundResult).toEqual({
      createdCount: 2,
      outcome: 1,
      previewTitles: ['Title'],
      resultText: 'Done',
      errorCode: null,
    });
    expect(foreground.foregroundAsr?.text).toBe('asr');
    expect(QuicklistProto.parseText(
      new ProtoWriter()
        .intAlways(1, 6)
        .message(7, new ProtoWriter().bytesAlways(2, encodeUtf8('asr text')).toByteArray())
        .toByteArray(),
    )).toBe('asr text');
  });

  it('roundTripsHealthMultHighlightsSleepAndDescriptions', () => {
    const mult = HealthProto.parse(
      HealthProto.mult(1, {
        dataType: HealthProto.DataType.HEART_RATE,
        dataSet: [{ dataType: HealthProto.DataType.HEART_RATE, value: 68 }],
        errorCode: 0,
        updatedAt: 100,
        historyState: 2,
      }),
    );
    expect(mult.mult?.dataSet[0]?.value).toBe(68);
    expect(mult.mult?.errorCode).toBe(0);
    const highlight = HealthProto.parse(
      new ProtoWriter()
        .intAlways(1, 4)
        .message(
          6,
          new ProtoWriter()
            .message(
              1,
              new ProtoWriter()
                .intAlways(1, 2)
                .bytesAlways(2, encodeUtf8('highlight'))
                .intAlways(3, 0)
                .toByteArray(),
            )
            .intAlways(2, 0)
            .intAlways(3, 0)
            .toByteArray(),
        )
        .toByteArray(),
    );
    expect(highlight.multHighlight?.highlights[0]?.text).toBe('highlight');
    expect(highlight.multHighlight?.errorCode).toBe(0);

    const sleep = HealthProto.parse(
      HealthProto.sleepDetail(1, {
        gradeText: 'Good',
        startAt: 3000000000n,
        endAt: 4000000000n,
        segments: [
          { state: HealthProto.SleepState.AWAKE, durationSec: 10 },
          { state: HealthProto.SleepState.ASLEEP, durationSec: 90 },
        ],
        errorCode: 0,
      }),
    );
    const sleepDetail = requireValue(sleep.sleep, 'sleep');
    expect(sleepDetail.startAt).toBe(BigInt.asIntN(32, 3000000000n));
    expect(sleepDetail.gradeText).toBe('Good');
    expect(HealthProto.describe(
      HealthProto.single(1, { dataType: HealthProto.DataType.STEPS, value: 10 }),
    )).toBe('health single Steps value=10.0 goal=0 duration=0');
    expect(HealthProto.describe(
      HealthProto.sleepDetail(1, {
        gradeText: 'Good',
        segments: [{ state: HealthProto.SleepState.ASLEEP, durationSec: 120 }],
      }),
    )).toContain('asleep=120s');
    expect(HealthProto.dataTypeLabel(HealthProto.DataType.BLOOD_OXYGEN)).toBe('Blood oxygen');
    expect(HealthProto.dataTypeLabel(99)).toBe('Type 99');
    expect(HealthProto.sleepStateLabel(HealthProto.SleepState.AWAKE)).toBe('Awake');
    expect(HealthProto.sleepStateLabel(99)).toBe('Unknown');
  });

  it('roundTripsSyncInfoModuleConfigNotificationRingAndCase', () => {
    expect(requireValue(
      SyncInfoProto.parse(
        G2Package.build(
          SyncInfoProto.Cmd.OS_NOTIFY,
          1,
          3,
          new ProtoWriter().intAlways(1, 2).intAlways(2, 3).toByteArray(),
        ),
      ),
      'sync ids',
    )).toEqual({ backgroundAppId: 2, foregroundAppId: 3 });
    const request = SyncInfoProto.request(4);
    expect(new ProtoReader(request).int(1)).toBe(SyncInfoProto.Cmd.APP_REQUEST);
    expect(new ProtoReader(request).has(3)).toBe(false);

    const moduleConfig = ModuleConfigProto.parse(
      new ProtoWriter()
        .message(3, new ProtoWriter().intAlways(1, 2).toByteArray())
        .message(4, new ProtoWriter().intAlways(1, 0).toByteArray())
        .toByteArray(),
    );
    expect(moduleConfig.languageIndex).toBe(2);
    expect(moduleConfig.autoCloseValue).toBe(0);

    const control = NotificationProto.parse(
      new ProtoWriter()
        .message(
          3,
          new ProtoWriter()
            .intAlways(1, 1)
            .intAlways(2, 0)
            .intAlways(3, 5)
            .intAlways(4, 0)
            .intAlways(5, 1)
            .toByteArray(),
        )
        .toByteArray(),
    );
    expect(control?.enabled).toBe(1);
    expect(control?.avoidDisturb).toBe(1);
    expect(control?.errorCode).toBe(0);
    const packet = NotificationProto.parsePacket(
      new ProtoWriter()
        .intAlways(1, NotificationProto.Cmd.CTRL)
        .message(3, new ProtoWriter().intAlways(1, 1).intAlways(2, 0).toByteArray())
        .message(5, new ProtoWriter().intAlways(1, 2).intAlways(2, 0).toByteArray())
        .message(6, new ProtoWriter().intAlways(1, 1).intAlways(2, 0).toByteArray())
        .message(
          7,
          new ProtoWriter().intAlways(1, 0x12345678).intAlways(2, 2).intAlways(3, 0).toByteArray(),
        )
        .toByteArray(),
    );
    expect(packet.whitelistCtrlDisable).toBe(1);
    expect(packet.whitelistCtrlError).toBe(0);
    expect(packet.whitelistCheck?.crc).toBe(0x12345678);
    expect(packet.whitelistCheck?.status).toBe(2);
    expect(NotificationProto.parse(
      NotificationProto.control(1, true, false, true, -3),
    )?.dispTime).toBe(0);
    expect(NotificationProto.parse(NotificationProto.whitelistCheck(1, 7))).toBeNull();
    expect(
      NotificationProto.parsePacket(NotificationProto.whitelistCheck(1, 7)).whitelistCheck?.crc,
    ).toBe(7);
    expect(new ProtoReader(NotificationProto.whitelistCtrl(1, true)).int(1))
      .toBe(NotificationProto.Cmd.WHITELIST_CTRL);
    expect(new ProtoReader(NotificationProto.commResponse(1, 2, 3)).int(1))
      .toBe(NotificationProto.Cmd.COMM_RSP);

    const ring = RingRelayProto.parse(
      new ProtoWriter()
        .intAlways(1, RingRelayProto.Cmd.RAW_DATA)
        .message(
          3,
          new ProtoWriter()
            .bytesAlways(1, Uint8Array.of(1, 2))
            .intAlways(2, 3)
            .intAlways(3, 4)
            .intAlways(4, 5)
            .toByteArray(),
        )
        .message(
          4,
          new ProtoWriter()
            .intAlways(1, 10)
            .intAlways(2, 11)
            .intAlways(3, 12)
            .intAlways(4, 13)
            .intAlways(5, 14)
            .intAlways(6, 15)
            .intAlways(7, 16)
            .intAlways(8, 17)
            .intAlways(9, 18)
            .intAlways(10, 19)
            .intAlways(11, 20)
            .intAlways(12, 21)
            .intAlways(13, 22)
            .intAlways(14, 23)
            .intAlways(15, 24)
            .intAlways(16, 25)
            .intAlways(17, 26)
            .toByteArray(),
        )
        .toByteArray(),
    );
    expect(ring.event?.ringMac).toEqual(Uint8Array.of(1, 2));
    expect(ring.event?.errorCode).toBe(5);
    expect(ring.raw).toEqual({
      battery: 10,
      chargeStates: 11,
      hr: 12,
      hrTs: 13,
      spo2: 14,
      spo2Ts: 15,
      hrv: 16,
      hrvTs: 17,
      temp: 18,
      steps: 24,
      actKcal: 20,
      allKcal: 22,
      tempTs: 19,
      stepsTs: 25,
      actKcalTs: 21,
      allKcalTs: 23,
      errorCode: 26,
    });

    const caseInfo = GlassesCaseProto.parse(
      new ProtoWriter()
        .message(
          3,
          new ProtoWriter()
            .intAlways(1, 80)
            .intAlways(2, 1)
            .intAlways(3, 0)
            .intAlways(4, 0)
            .intAlways(5, 0)
            .toByteArray(),
        )
        .toByteArray(),
    );
    expect(caseInfo).toEqual({
      soc: 80,
      chargeStatus: 1,
      lidStatus: 0,
      inCase: 0,
      errorCode: 0,
    });
    expect(GlassesCaseProto.parse(new Uint8Array(0))).toBeNull();
  });

  it('describesGenericLayoutsAndPreservesUnknownServiceText', () => {
    expect(GenericDataPackage.layouts.has(0x06)).toBe(true);
    const payload = new ProtoWriter()
      .intAlways(1, 0)
      .intAlways(2, 5)
      .message(3, new ProtoWriter().intAlways(1, 1).toByteArray())
      .message(18, new Uint8Array(0))
      .toByteArray();
    expect(GenericDataPackage.parseLayout(0x0b, payload)).toBe(
      'cmd=0 magic=5 [ctrl(f3),endSessionReq(f18)]',
    );
    expect(GenericDataPackage.parseLayout(0xee, Uint8Array.of(1, 2, 3))).toBe(
      'svc=0xee 3B',
    );
  });

  it('switches diagnostics to exponent form at 1e7 and below 1e-3', () => {
    const large = HealthProto.describe(HealthProto.single(1, { value: 1e7 }));
    const small = HealthProto.describe(HealthProto.single(1, { value: 0.0009765625 }));
    expect(large).toContain('value=1.0E7');
    expect(small).toContain('value=9.765625E-4');
    expect(encodeHex(HealthProto.single(1, { value: 0 })).length).toBeGreaterThan(0);
  });
});
