import { describe, expect, it } from 'vitest';
import { decodeUtf8, encodeUtf8 } from '../src/byte/utf8.js';
import { EvenHubCmd, EvenHubProto } from '../src/g2/even-hub-proto.js';
import { ProtoReader, ProtoWriter } from '../src/g2/proto.js';
import { encodeHex } from '../src/hex.js';
import { requireAt, requireValue } from './helpers.js';

describe('EvenHubTest', () => {
  it('createPageEnvelope', () => {
    const payload = EvenHubProto.createPage('Title', 'Hello', 21);
    const event = EvenHubProto.parse(payload);
    expect(event.cmd).toBe(EvenHubCmd.CREATE_PAGE);
    expect(event.magic).toBe(21);
    const reader = new ProtoReader(payload);
    const create = requireValue(reader.message(3), 'create message');
    expect(create.int(1)).toBe(2);
    const texts = create.messages(3);
    expect(texts).toHaveLength(2);
    const nav = requireAt(texts, 0, 'nav text');
    expect(nav.string(10)).toBe('nav');
    expect(nav.string(12)).toBe('Title');
    expect(nav.int(11)).toBe(0);
    const body = requireAt(texts, 1, 'body text');
    expect(body.string(10)).toBe('body');
    expect(body.string(12)).toBe('Hello');
    expect(body.int(11)).toBe(1);
    expect(create.int(5)).toBe(EvenHubProto.PAGE_WIDGET_ID);
  });

  it('textUpdateAndShutdown', () => {
    const update = EvenHubProto.textUpdate('world', 22);
    const event = EvenHubProto.parse(update);
    expect(event.cmd).toBe(EvenHubCmd.TEXT_UPDATE);
    expect(event.magic).toBe(22);
    const upgrade = requireValue(new ProtoReader(update).message(9), 'text upgrade');
    expect(upgrade.int(1)).toBe(2);
    expect(upgrade.string(2)).toBe('body');
    expect(upgrade.string(5)).toBe('world');

    const shutdown = EvenHubProto.shutdown(23, 0);
    expect(EvenHubProto.parse(shutdown).cmd).toBe(EvenHubCmd.SHUTDOWN);
    expect(new ProtoReader(shutdown).message(11)).not.toBeNull();
  });

  it('parseSysInputEvent', () => {
    const sysEvent = new ProtoWriter().int(1, 3).int(2, 2).toByteArray();
    const devEvent = new ProtoWriter().message(3, sysEvent).toByteArray();
    const payload = new ProtoWriter()
      .int(1, EvenHubCmd.DEVICE_EVENT)
      .int(2, 5)
      .message(13, devEvent)
      .toByteArray();
    const event = EvenHubProto.parse(payload);
    expect(event.cmd).toBe(EvenHubCmd.DEVICE_EVENT);
    expect(event.magic).toBe(5);
    const parsed = requireValue(event.sysEvent, 'sysEvent');
    expect(parsed.eventType).toBe(3);
    expect(parsed.eventSource).toBe(2);
    expect(event.responseField).toBeNull();
    expect(EvenHubProto.describeEvent(event)).toBe('Input: Double tap (Ring touch)');
  });

  it('parseListInputEvent', () => {
    const list = new ProtoWriter()
      .int(1, 2)
      .string(2, 'menu')
      .string(3, 'item4')
      .int(4, 4)
      .toByteArray();
    const devEvent = new ProtoWriter().message(1, list).toByteArray();
    const payload = new ProtoWriter()
      .int(1, 2)
      .int(2, 6)
      .message(13, devEvent)
      .toByteArray();
    const event = EvenHubProto.parse(payload);
    const parsed = requireValue(event.listEvent, 'listEvent');
    expect(parsed.containerId).toBe(2);
    expect(parsed.containerName).toBe('menu');
    expect(parsed.selectedIndex).toBe(4);
  });

  it('parseResponseError', () => {
    const resp = new ProtoWriter().int(1, 1).toByteArray();
    const payload = new ProtoWriter()
      .int(1, EvenHubCmd.CREATE_PAGE_ACK)
      .int(2, 21)
      .message(4, resp)
      .toByteArray();
    const event = EvenHubProto.parse(payload);
    expect(event.cmd).toBe(EvenHubCmd.CREATE_PAGE_ACK);
    expect(event.responseField).toBe(4);
    expect(event.responseError).toBe(1);
  });

  it('responseSuccessCodesPerField', () => {
    const textAck = new ProtoWriter()
      .intAlways(1, EvenHubCmd.TEXT_UPDATE_ACK)
      .intAlways(2, 5)
      .message(10, new ProtoWriter().intAlways(1, 8).toByteArray())
      .toByteArray();
    const textEvent = EvenHubProto.parse(textAck);
    expect(textEvent.responseField).toBe(10);
    expect(textEvent.responseError).toBe(8);
    expect(textEvent.isSuccess).toBe(true);
    expect(EvenHubProto.successCodeForField(10)).toBe(8);

    const shutdownAck = new ProtoWriter()
      .intAlways(1, EvenHubCmd.SHUTDOWN_ACK)
      .intAlways(2, 6)
      .message(12, new ProtoWriter().intAlways(1, 10).toByteArray())
      .toByteArray();
    expect(EvenHubProto.parse(shutdownAck).isSuccess).toBe(true);

    const imageAck = new ProtoWriter()
      .intAlways(1, EvenHubCmd.IMAGE_RAW_DATA_ACK)
      .intAlways(2, 7)
      .message(6, new ProtoWriter().intAlways(8, 4).toByteArray())
      .toByteArray();
    const imageEvent = EvenHubProto.parse(imageAck);
    expect(imageEvent.responseField).toBe(6);
    expect(imageEvent.responseError).toBe(4);
    expect(imageEvent.isSuccess).toBe(true);

    const badAck = new ProtoWriter()
      .intAlways(1, EvenHubCmd.TEXT_UPDATE_ACK)
      .intAlways(2, 5)
      .message(10, new ProtoWriter().intAlways(1, 0).toByteArray())
      .toByteArray();
    expect(EvenHubProto.parse(badAck).isSuccess).toBe(false);
  });

  it('audioCtrCommandAndResponse', () => {
    const command = EvenHubProto.audioCtr(true, 9);
    const reader = new ProtoReader(command);
    expect(reader.int(1)).toBe(EvenHubCmd.AUDIO_CTR);
    expect(reader.int(2)).toBe(9);
    expect(requireValue(reader.message(18), 'audio command').int(1)).toBe(1);

    const ack = new ProtoWriter()
      .intAlways(1, EvenHubCmd.AUDIO_CTR_ACK)
      .intAlways(2, 9)
      .message(19, new ProtoWriter().intAlways(1, 1).toByteArray())
      .toByteArray();
    const event = EvenHubProto.parse(ack);
    expect(event.responseField).toBe(19);
    expect(event.audioEnabled).toBe(1);
    expect(event.isSuccess).toBe(true);
  });

  it('imuAndMenuSubItemMessages', () => {
    const imu = EvenHubProto.imuCtrl(true, 10, 3);
    const imuReader = new ProtoReader(imu);
    expect(imuReader.int(1)).toBe(EvenHubCmd.OPEN_IMU);
    const imuBody = requireValue(imuReader.message(22), 'imu command');
    expect(imuBody.int(1)).toBe(1);
    expect(imuBody.int(2)).toBe(10);

    const imuAck = new ProtoWriter()
      .intAlways(1, EvenHubCmd.IMU_ACK)
      .intAlways(2, 3)
      .message(23, new ProtoWriter().intAlways(1, 1).toByteArray())
      .toByteArray();
    expect(EvenHubProto.parse(imuAck).isSuccess).toBe(true);

    const subResponse = EvenHubProto.menuSubItemSwitchResponse(10, 11, 0, 4);
    const subReader = new ProtoReader(subResponse);
    expect(subReader.int(1)).toBe(EvenHubCmd.MENU_SUBITEM_SWITCH_RESPONSE);
    expect(requireValue(subReader.message(26), 'sub response').int(3)).toBe(0);

    const subRequest = new ProtoWriter()
      .intAlways(1, EvenHubCmd.MENU_SUBITEM_SWITCH_REQUEST)
      .intAlways(2, 3)
      .message(
        25,
        new ProtoWriter().intAlways(1, 10).intAlways(2, 11).intAlways(3, 2).toByteArray(),
      )
      .toByteArray();
    const requestEvent = EvenHubProto.parse(subRequest);
    expect(requestEvent.menuSubParentId).toBe(10);
    expect(requestEvent.menuSubItemId).toBe(11);
    expect(requestEvent.menuSubIndex).toBe(2);

    const subAck = new ProtoWriter()
      .intAlways(1, 23)
      .intAlways(2, 4)
      .message(
        26,
        new ProtoWriter().intAlways(1, 10).intAlways(2, 11).intAlways(3, 0).toByteArray(),
      )
      .toByteArray();
    expect(EvenHubProto.parse(subAck).isSuccess).toBe(true);
  });
});

describe('EvenHubPortableCoverage', () => {
  it('encodesAllCommandVariantsWithExplicitZeros', () => {
    const heartbeat = EvenHubProto.heartbeat(3, 0);
    const heartbeatReader = new ProtoReader(heartbeat);
    expect(heartbeatReader.int(1)).toBe(EvenHubCmd.HEARTBEAT);
    expect(heartbeatReader.int(2)).toBe(0);
    expect(requireValue(heartbeatReader.message(14), 'heartbeat body').int(1)).toBe(3);

    const offset = EvenHubProto.textUpdateWithOffset('abc', 2, 2, 'body', 4, 0, 0);
    const offsetReader = new ProtoReader(offset);
    const offsetBody = requireValue(offsetReader.message(9), 'offset body');
    expect(offsetBody.int(3)).toBe(4);
    expect(offsetBody.int(4)).toBe(0);
    expect(offsetBody.int(6)).toBe(0);
    expect(offsetBody.string(5)).toBe('abc');

    const menuResponse = EvenHubProto.menuStartupResponse(1, 0, '');
    const menuResponseBody = requireValue(
      new ProtoReader(menuResponse).message(21),
      'menu response',
    );
    expect(menuResponseBody.int(1)).toBe(0);
    expect(menuResponseBody.has(2)).toBe(false);

    const menuWithError = EvenHubProto.menuStartupResponse(1, 2, 'bad');
    expect(
      requireValue(new ProtoReader(menuWithError).message(21), 'menu error').string(2),
    ).toBe('bad');

    const raw = EvenHubProto.wrapperRaw(EvenHubCmd.PRIVATE_EVENT, 4, null, null);
    expect(EvenHubProto.parse(raw).cmd).toBe(EvenHubCmd.PRIVATE_EVENT);

    const rawWithBody = EvenHubProto.wrapperRaw(
      EvenHubCmd.PRIVATE_SYSTEM_EVENT,
      4,
      17,
      new ProtoWriter().intAlways(1, 6).toByteArray(),
    );
    expect(
      requireValue(new ProtoReader(rawWithBody).message(17), 'private event').int(1),
    ).toBe(6);
  });

  it('buildsImageMenuAndRebuildEnvelopes', () => {
    const images = [
      { x: 0, y: 32, width: 288, height: 128, id: 10, name: 'img0' },
      { x: 288, y: 32, width: 288, height: 128, id: 11, name: 'img1' },
    ];
    const createImage = EvenHubProto.createImagePage('Title', images, 10000, 7, 3);
    const createReader = new ProtoReader(createImage);
    expect(createReader.int(1)).toBe(EvenHubCmd.CREATE_PAGE);
    expect(createReader.int(2)).toBe(3);
    const createBody = requireValue(createReader.message(3), 'image page');
    expect(createBody.int(1)).toBe(3);
    expect(createBody.int(5)).toBe(10000);
    expect(createBody.int(7)).toBe(7);
    expect(createBody.messages(4)).toHaveLength(2);

    const rebuild = EvenHubProto.rebuildImagePage('Title', images, 4);
    const rebuildReader = new ProtoReader(rebuild);
    expect(rebuildReader.int(1)).toBe(EvenHubCmd.REBUILD_PAGE);
    const rebuildBody = requireValue(rebuildReader.message(7), 'rebuild page');
    expect(rebuildBody.int(1)).toBe(3);
    expect(rebuildBody.has(5)).toBe(false);
    expect(rebuildBody.has(7)).toBe(false);
    expect(rebuildBody.messages(4)).toHaveLength(2);

    const menu = EvenHubProto.createMenuPage(
      'Menu',
      [
        {
          name: 'One',
          itemId: 1,
          position: 0,
          subItems: [{ name: 'Sub', itemId: 2 }],
          checkedIndex: 0,
        },
      ],
      10000,
      8,
      5,
    );
    const menuBody = requireValue(
      new ProtoReader(menu).message(3),
      'menu page',
    );
    const menuObject = requireValue(menuBody.message(6), 'menu object');
    const item = requireValue(menuObject.message(1), 'menu item');
    expect(item.int(5)).toBe(0);
    expect(requireValue(item.message(4), 'sub item').int(2)).toBe(2);
    expect(menuBody.int(5)).toBe(10000);
    expect(menuBody.int(7)).toBe(8);

    expect(() =>
      EvenHubProto.createImagePage('bad', []),
    ).toThrow('1..4 image containers required');
    expect(() =>
      EvenHubProto.rebuildImagePage('bad', [
        images[0]!,
        images[1]!,
        images[0]!,
        images[1]!,
        images[0]!,
      ]),
    ).toThrow('1..4 image containers required');
  });

  it('encodesImageRawDataCompressionAndParsesAckVariants', () => {
    const rawData = Uint8Array.of(1, 2, 3);
    const uncompressed = EvenHubProto.imageRawData(7, 10, 'img0', 9, 100, 0, 0, 50, rawData);
    const uncompressedBody = requireValue(
      new ProtoReader(uncompressed).message(5),
      'image raw body',
    );
    expect(uncompressedBody.has(5)).toBe(false);
    expect(uncompressedBody.bytes(8)).toEqual(rawData);

    const compressed = EvenHubProto.imageRawData(7, 10, 'img0', 9, 100, 2, 1, 50, rawData);
    const compressedBody = requireValue(
      new ProtoReader(compressed).message(5),
      'compressed image raw body',
    );
    expect(compressedBody.int(5)).toBe(2);

    const menuStart = new ProtoWriter()
      .intAlways(1, EvenHubCmd.MENU_STARTUP_NOTIFY)
      .intAlways(2, 6)
      .message(20, new ProtoWriter().intAlways(1, 10000).toByteArray())
      .toByteArray();
    const menuStartEvent = EvenHubProto.parse(menuStart);
    expect(menuStartEvent.responseField).toBe(20);
    expect(menuStartEvent.menuWidgetId).toBe(10000);
    expect(menuStartEvent.responseError).toBeNull();
    expect(menuStartEvent.isSuccess).toBe(false);

    const menuClick = new ProtoWriter()
      .intAlways(1, EvenHubCmd.MENU_ITEM_CLICK)
      .intAlways(2, 6)
      .message(24, new ProtoWriter().intAlways(1, 42).toByteArray())
      .toByteArray();
    const clickEvent = EvenHubProto.parse(menuClick);
    expect(clickEvent.menuClickItemId).toBe(42);
    expect(clickEvent.isSuccess).toBe(false);

    const imuOff = new ProtoWriter()
      .intAlways(1, EvenHubCmd.IMU_ACK)
      .intAlways(2, 6)
      .message(23, new ProtoWriter().intAlways(1, -1).toByteArray())
      .toByteArray();
    expect(EvenHubProto.parse(imuOff).isSuccess).toBe(false);

    const heartbeatAck = new ProtoWriter()
      .intAlways(1, EvenHubCmd.HEARTBEAT_ACK)
      .intAlways(2, 6)
      .message(15, new ProtoWriter().intAlways(2, 12).toByteArray())
      .toByteArray();
    const heartbeatEvent = EvenHubProto.parse(heartbeatAck);
    expect(heartbeatEvent.responseField).toBe(15);
    expect(heartbeatEvent.responseError).toBe(12);
    expect(heartbeatEvent.isSuccess).toBe(true);

    const textEvent = new ProtoWriter()
      .int(1, EvenHubCmd.DEVICE_EVENT)
      .int(2, 3)
      .message(
        13,
        new ProtoWriter()
          .message(
            2,
            new ProtoWriter()
              .int(1, 2)
              .string(2, 'body')
              .int(3, 4)
              .toByteArray(),
          )
          .toByteArray(),
      )
      .toByteArray();
    const parsedText = EvenHubProto.parse(textEvent);
    expect(parsedText.textEvent).toEqual({
      containerId: 2,
      containerName: 'body',
      eventType: 4,
    });
    expect(EvenHubProto.describeEvent(parsedText)).toBe("Input: text 'body' event=4");

    const imuEvent = new ProtoWriter()
      .int(1, 2)
      .int(2, 8)
      .message(
        13,
        new ProtoWriter()
          .message(
            3,
            new ProtoWriter()
              .int(1, 8)
              .int(2, 1)
              .message(
                3,
                new ProtoWriter()
                  .floatAlways(1, 1.5)
                  .floatAlways(2, -2.25)
                  .floatAlways(3, 0.5)
                  .toByteArray(),
              )
              .toByteArray(),
          )
          .toByteArray(),
      )
      .toByteArray();
    const sysEvent = requireValue(EvenHubProto.parse(imuEvent).sysEvent, 'imu event');
    expect(sysEvent.imuX).toBeCloseTo(1.5);
    expect(sysEvent.imuY).toBeCloseTo(-2.25);
    expect(sysEvent.imuZ).toBeCloseTo(0.5);
    expect(EvenHubProto.describeEvent(EvenHubProto.parse(imuEvent))).toBe(
      'Input: IMU data (Glasses touch)',
    );

    const empty = EvenHubProto.parse(new Uint8Array(0));
    expect(empty.cmd).toBe(0);
    expect(empty.magic).toBe(0);
    expect(empty.sysEvent).toBeNull();
    expect(empty.isSuccess).toBe(false);
    expect(encodeUtf8(decodeUtf8(encodeUtf8('ok')))).toEqual(Uint8Array.of(0x6f, 0x6b));
  });

  it('lays out an image page with three image containers', () => {
    const payload = EvenHubProto.createImagePage(
      'Gallery • 1',
      [
        { x: 0, y: 32, width: 288, height: 128, id: 10, name: 'hero' },
        { x: 288, y: 32, width: 288, height: 128, id: 11, name: 'side' },
        { x: 144, y: 160, width: 288, height: 96, id: 12, name: 'lower' },
      ],
      10001,
      7,
      42,
    );
    expect(encodeHex(payload).toLowerCase()).toBe(
      '0800102a1a7108041a290800100018c00420202800300038004002480152036e61765801620d47616c6c6572' +
      '7920e280a2203122120800102018a002208001280a32046865726f221308a002102018a002208001280b3204' +
      '73696465221408900110a00118a0022060280c32056c6f77657228914e3807',
    );
  });

  it('sends a compressed raw image fragment', () => {
    const payload = EvenHubProto.imageRawData(
      51,
      12,
      'tile-1',
      77,
      4096,
      1,
      2,
      1536,
      Uint8Array.of(0xde, 0xad, 0xbe, 0xef, 0x00, 0x7f),
    );
    expect(encodeHex(payload).toLowerCase()).toBe('080310332a1e080c120674696c652d31184d2080202801300238800c4206deadbeef007f');
  });

  it('nests menu sub-items and omits an absent checked index', () => {
    const payload = EvenHubProto.createMenuPage(
      'Menu\nEx',
      [
        {
          name: 'News',
          itemId: 101,
          position: 0,
          subItems: [
            { name: 'World', itemId: 201 },
            { name: 'Tech', itemId: 202 },
          ],
          checkedIndex: 1,
        },
        { name: 'Health', itemId: 102, position: 1, subItems: [], checkedIndex: null },
        {
          name: 'Apps',
          itemId: 103,
          position: 2,
          subItems: [{ name: 'Notes', itemId: 301 }],
          checkedIndex: 0,
        },
      ],
      10002,
      9,
      11,
    );
    expect(encodeHex(payload).toLowerCase()).toBe(
      '0800100b1a7b08011a230800100018c004202c2800300038004004480152036e6176580162074d656e750a45' +
      '78324d0a230a044e65777310651800220a0a05576f726c6410c90122090a045465636810ca0128010a0c0a06' +
      '4865616c7468106618010a180a044170707310671802220a0a054e6f74657310ad02280028924e3809',
    );
  });
});
