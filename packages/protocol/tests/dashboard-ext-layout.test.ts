import { describe, expect, it } from 'vitest';
import { DashboardExtProto } from '../src/g2/even-services-proto.js';
import { DashboardExtLayout } from '../src/g2/dashboard-ext-layout.js';
import { G2Package } from '../src/g2/even-protocols.js';
import { encodeHex } from '../src/hex.js';
import { ProtoReader, ProtoWriter } from '../src/g2/proto.js';
import { requireAt, requireValue } from './helpers.js';

describe('DashboardExtLayoutTest', () => {
  it('layoutFileRoundTripAndHash', () => {
    const file = {
      pbFileVersion: '2.5.0.14',
      pos: DashboardExtLayout.POS_RIGHT,
      widgetSeq: [
        DashboardExtLayout.WIDGET_NEWS,
        DashboardExtLayout.WIDGET_SCHEDULE,
        DashboardExtLayout.WIDGET_HEALTH,
        DashboardExtLayout.WIDGET_USER_EXT,
      ],
      userExtCfg: [
        {
          name: 'Weather card',
          widgetPositionIndex: 3,
          userExtIndex: 0,
          mini: false,
          layoutX: 8,
          layoutY: 16,
          layoutHeight: 64,
          layoutLength: 144,
        },
      ],
    };
    const bytes = DashboardExtLayout.encode(file);
    const parsed = DashboardExtLayout.parse(bytes);
    expect(parsed.version).toBe('2.5.0.14');
    expect(parsed.hash.length).toBe(31);
    expect(parsed.pos).toBe(DashboardExtLayout.POS_RIGHT);
    expect(parsed.widgetCount).toBe(4);
    expect(parsed.widgetSeq).toEqual(file.widgetSeq);
    const rawReader = new ProtoReader(bytes);
    expect(rawReader.repeatedInts(6)).toEqual(file.widgetSeq);
    expect(rawReader.repeatedInts(5).length).toBe(0);
    expect(parsed.userExtNames).toEqual(['Weather card']);
    expect(parsed.watchfacePresent).toBe(true);
    expect(
      DashboardExtLayout.sha256Hex(DashboardExtLayout.encodeWithoutHash(file)).slice(0, 31),
    ).toBe(parsed.hash);
    expect(DashboardExtLayout.encode(file)).toEqual(bytes);
  });

  it('names the layouts firmware 2.5.0.14 rejects', () => {
    const { POS_LEFT, POS_CENTER, rejection } = DashboardExtLayout;
    expect(rejection({ pos: POS_LEFT, widgetSeq: [0, 2, 3, 4, 6] })).toBeNull();
    expect(rejection({ pos: POS_CENTER, widgetSeq: [], userExtCfg: [] })).toBeNull();
    expect(rejection()).toBeNull();
    expect(rejection({ pos: POS_LEFT, widgetSeq: [0, 2, 3, 4, 6, 7] })).toContain('up to 5 widgets');
    expect(rejection({ pos: POS_CENTER, widgetSeq: [0] })).toContain('centered watchface');
    expect(rejection({ userExtCfg: [{ name: 'n'.repeat(31) }] })).toBeNull();
    expect(rejection({ userExtCfg: [{ name: 'n'.repeat(32) }] })).toContain('longer than 31 bytes');
  });

  it('fragmentingUses4094ByteChunks', () => {
    const data = Uint8Array.from({ length: 4094 * 2 + 100 }, (_, index) => index & 0xff);
    const fragments = DashboardExtLayout.fragments(data);
    expect(fragments.length).toBe(3);
    expect(requireAt(fragments, 0, 'first fragment').length).toBe(4094);
    expect(requireAt(fragments, 1, 'second fragment').length).toBe(4094);
    expect(requireAt(fragments, 2, 'third fragment').length).toBe(100);
    expect(requireAt(fragments, 0, 'first fragment')).toEqual(data.slice(0, 4094));
    expect(requireAt(fragments, 2, 'third fragment')).toEqual(data.slice(8188, 8288));
    expect(DashboardExtLayout.fragments(new Uint8Array(0)).length).toBe(0);
  });

  it('dashboardExtPacketsRoundTrip', () => {
    const infoReq = DashboardExtProto.parse(DashboardExtProto.requestPbInfo(10));
    expect(infoReq.cmdId).toBe(DashboardExtLayout.CMD_REQUEST_INFO);
    expect(infoReq.magic).toBe(10);
    expect(infoReq.reqPbInfoCmd).toBe(1);

    const upReq = DashboardExtProto.parse(DashboardExtProto.requestUpgrade(11));
    expect(upReq.cmdId).toBe(DashboardExtLayout.CMD_REQUEST_UPGRADE);
    expect(upReq.reqUpgradeCmd).toBe(0);
    expect(upReq).not.toBeNull();

    const data = Uint8Array.of(1, 2, 3, 4, 5);
    const send = DashboardExtProto.parse(
      DashboardExtProto.sendPbFileData(12, 7, 1000, 2, 4094, data),
    );
    expect(send.cmdId).toBe(DashboardExtLayout.CMD_SEND_PB_FILE_DATA);
    const sendFile = requireValue(send.sendFile, 'sendFile');
    expect(sendFile.sessionId).toBe(7);
    expect(sendFile.totalSize).toBe(1000);
    expect(sendFile.fragmentIndex).toBe(2);
    expect(sendFile.fragmentPacketSize).toBe(4094);

    const resPacket = G2Package.build(
      DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA,
      13,
      9,
      new ProtoWriter()
        .intAlways(1, 7)
        .intAlways(2, 1000)
        .intAlways(3, 0)
        .intAlways(4, 2)
        .intAlways(5, 4094)
        .intAlways(6, 0)
        .toByteArray(),
    );
    const res = DashboardExtProto.parse(resPacket);
    expect(res.cmdId).toBe(DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA);
    const resFile = requireValue(res.resFile, 'resFile');
    expect(resFile.osStatus).toBe(0);
    expect(resFile.fragmentIndex).toBe(2);

    const info = requireValue(
      DashboardExtProto.parse(
        G2Package.build(
          DashboardExtLayout.CMD_RESPONSE_INFO,
          14,
          4,
          new ProtoWriter()
            .intAlways(1, 1)
            .bytesAlways(2, Uint8Array.from('1.0.0', (character) => character.charCodeAt(0)))
            .bytesAlways(3, Uint8Array.from('abc123', (character) => character.charCodeAt(0)))
            .toByteArray(),
        ),
      ).pbInfo,
      'pbInfo',
    );
    expect(info.exists).toBe(1);
    expect(info.version).toBe('1.0.0');
    expect(info.hash).toBe('abc123');

    const upRes = DashboardExtProto.parse(
      G2Package.build(
        DashboardExtLayout.CMD_RESPONSE_UPGRADE,
        15,
        6,
        new ProtoWriter().intAlways(1, 0).toByteArray(),
      ),
    );
    expect(upRes.cmdId).toBe(DashboardExtLayout.CMD_RESPONSE_UPGRADE);
    expect(upRes.upgradeStatus).toBe(0);

    const start = DashboardExtProto.parse(
      G2Package.build(
        DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START,
        16,
        7,
        new ProtoWriter().intAlways(1, 0).toByteArray(),
      ),
    );
    expect(start.transmitStartCmd).toBe(0);

    const update = DashboardExtProto.parse(
      G2Package.build(
        DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS,
        17,
        10,
        new ProtoWriter().intAlways(1, 0).toByteArray(),
      ),
    );
    expect(update.updateNotify).toBe(0);

    const ctx = requireValue(
      DashboardExtProto.parse(
        G2Package.build(
          DashboardExtLayout.CMD_WIDGET_CTX_RESPONSE,
          18,
          12,
          new ProtoWriter()
            .intAlways(1, 1)
            .intAlways(2, 0)
            .intAlways(3, 2)
            .intAlways(4, 0)
            .intAlways(5, 55)
            .intAlways(6, 3)
            .toByteArray(),
        ),
      ).widgetCtx,
      'widgetCtx',
    );
    expect(ctx.status).toBe(0);
    expect(ctx.widgetPositionIndex).toBe(2);
    expect(ctx.mapSessionId).toBe(55);
    expect(ctx.mapFragmentIndex).toBe(3);

    const extFile = {
      userExtCfg: [
        { name: 'mini', mini: true, iconRawData: Uint8Array.of(9, 8) },
        { name: 'exp', mini: false, layoutX: 5 },
      ],
    };
    const extBytes = DashboardExtLayout.encode(extFile);
    const extReader = new ProtoReader(extBytes);
    const extMessages = extReader.messages(8);
    expect(extMessages.length).toBe(2);
    const miniMessage = requireAt(extMessages, 0, 'mini message');
    const expandedMessage = requireAt(extMessages, 1, 'expanded message');
    expect(miniMessage.has(2) && !miniMessage.has(3)).toBe(true);
    expect(expandedMessage.has(3) && !expandedMessage.has(2)).toBe(true);
    expect(miniMessage.bytes(4)?.length).toBe(2);
  });
});

describe('DashboardExtLayoutPortableExtensions', () => {
  it('parseUsesDefaultsForEmptyLayout', () => {
    const parsed = DashboardExtLayout.parse(new Uint8Array(0));
    expect(parsed).toEqual({
      version: '',
      hash: '',
      pos: DashboardExtLayout.POS_CENTER,
      widgetCount: 0,
      widgetSeq: [],
      userExtNames: [],
      watchfacePresent: false,
    });
  });

  it('widgetNameCoversKnownAndUnknownSequences', () => {
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_NEWS)).toBe('News');
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_STOCK)).toBe('Stocks');
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_SCHEDULE)).toBe('Schedule');
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_HEALTH)).toBe('Health');
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_QUICKLIST)).toBe('Quicklist');
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_NOTE)).toBe('Note');
    expect(DashboardExtLayout.widgetName(DashboardExtLayout.WIDGET_USER_EXT)).toBe('User widget');
    expect(DashboardExtLayout.widgetName(99)).toBe('Widget 99');
  });

  it('fragmentsRejectsNonPositiveChunkSizes', () => {
    expect(() => DashboardExtLayout.fragments(Uint8Array.of(1), 0)).toThrow(RangeError);
    expect(() => DashboardExtLayout.fragments(Uint8Array.of(1), -4)).toThrow(RangeError);
  });

  it('encodes a custom left-position layout with expanded and mini user widgets', () => {
    const file = {
      pbFileVersion: '2.6.0-custom',
      pos: DashboardExtLayout.POS_LEFT,
      widgetSeq: [0, 3, 6, 7],
      watchfaceLayout: {
        clockType: 2,
        leftSelect: 5,
        rightSelect: 8,
        alignIndex: 1,
        dateEn: 0,
        temperatureEn: 0,
        worldClockCnt: 3,
      },
      userExtCfg: [
        {
          name: 'Custom Weather',
          widgetPositionIndex: 2,
          userExtIndex: 5,
          containerType: 4,
          mini: false,
          layoutX: 12,
          layoutY: 24,
          layoutHeight: 48,
          layoutLength: 132,
          iconRawData: Uint8Array.of(1, 2, 3, 4),
          setupStatus: 7,
        },
        {
          name: 'Mini',
          widgetPositionIndex: 1,
          userExtIndex: 1,
          containerType: 2,
          mini: true,
          layoutX: 0,
          layoutY: 0,
          layoutHeight: 32,
          layoutLength: 144,
          iconRawData: new Uint8Array(0),
          setupStatus: 1,
        },
      ],
    };
    const fullHash = DashboardExtLayout.sha256Hex(DashboardExtLayout.encodeWithoutHash(file));
    const explicit = { ...file, pbFileHashCode: fullHash };
    expect(encodeHex(DashboardExtLayout.encode(explicit)).toLowerCase()).toBe(
      '0a0c322e362e302d637573746f6d124066633735303830343835366537346263626132323035356365653435' +
      '6265656666333263653966666463343464646465663061313039376566366133303935351800200432040003' +
      '06073a1e0a0608021005180812060801100218001a06080110001800220408011003422b0a0e437573746f6d' +
      '2057656174686572220401020304280730021a0f080210051804200c28183030388401421b0a044d696e6928' +
      '013001120f080110011802200028003020389001',
    );
    // The firmware rejects a 64-character hash, so the default is its first 31 characters.
    expect(DashboardExtLayout.rejection(explicit)).toContain('longer than 31 bytes');
    expect(DashboardExtLayout.rejection(file)).toBeNull();
    expect(DashboardExtLayout.parse(DashboardExtLayout.encode(file)).hash).toBe(fullHash.slice(0, 31));
  });
});
