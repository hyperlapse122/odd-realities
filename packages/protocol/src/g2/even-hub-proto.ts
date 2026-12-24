import { presentInt, stringOrEmpty } from './codec-helpers.js';
import { ProtoReader, ProtoWriter } from './proto.js';

export const EvenHubCmd = {
  CREATE_PAGE: 0,
  CREATE_PAGE_ACK: 1,
  DEVICE_EVENT: 2,
  IMAGE_RAW_DATA: 3,
  IMAGE_RAW_DATA_ACK: 4,
  TEXT_UPDATE: 5,
  TEXT_UPDATE_ACK: 6,
  REBUILD_PAGE: 7,
  REBUILD_PAGE_ACK: 8,
  SHUTDOWN: 9,
  SHUTDOWN_ACK: 10,
  PRIVATE_EVENT: 11,
  HEARTBEAT: 12,
  HEARTBEAT_ACK: 13,
  PRIVATE_SYSTEM_EVENT: 14,
  AUDIO_CTR: 15,
  AUDIO_CTR_ACK: 16,
  MENU_STARTUP_NOTIFY: 17,
  MENU_STARTUP_RESPONSE: 18,
  OPEN_IMU: 19,
  IMU_ACK: 20,
  MENU_ITEM_CLICK: 21,
  MENU_SUBITEM_SWITCH_REQUEST: 22,
  MENU_SUBITEM_SWITCH_RESPONSE: 23,
};

export interface SysEvent {
  eventType: number;
  eventSource: number | null;
  widgetId: number | null;
  sessionId: number | null;
  exitReason: number | null;
  imuX: number | null;
  imuY: number | null;
  imuZ: number | null;
}

export interface ListEvent {
  containerId: number;
  containerName: string;
  selectedName: string | null;
  selectedIndex: number | null;
  eventType: number | null;
}

export interface TextEvent {
  containerId: number;
  containerName: string;
  eventType: number | null;
}

export interface EvenHubEvent {
  cmd: number;
  magic: number;
  sysEvent: SysEvent | null;
  listEvent: ListEvent | null;
  textEvent: TextEvent | null;
  responseError: number | null;
  responseField: number | null;
  audioEnabled: number | null;
  imuEnabled: number | null;
  menuWidgetId: number | null;
  menuClickItemId: number | null;
  menuSubParentId: number | null;
  menuSubItemId: number | null;
  menuSubIndex: number | null;
  menuSubStatus: number | null;
  menuResponseErrorString: string | null;
  isSuccess: boolean;
}

export interface EvenHubSubItem {
  name: string;
  itemId: number;
}

export interface EvenHubMenuItem {
  name: string;
  itemId: number;
  position: number;
  subItems: EvenHubSubItem[];
  checkedIndex: number | null;
}

export interface EvenHubMenuItemInput {
  name: string;
  itemId: number;
  position: number;
  subItems?: ReadonlyArray<EvenHubSubItem>;
  checkedIndex?: number | null;
}

export interface PageImage {
  x: number;
  y: number;
  width: number;
  height: number;
  id: number;
  name: string;
}

function textContainer(
  x: number,
  y: number,
  width: number,
  height: number,
  borderWidth: number,
  borderColor: number,
  borderRadius: number,
  padding: number,
  id: number,
  name: string,
  eventCapture: boolean,
  content: string,
  textColor: number | null = null,
  zOrder: number | null = null,
): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, x);
  writer.intAlways(2, y);
  writer.intAlways(3, width);
  writer.intAlways(4, height);
  writer.intAlways(5, borderWidth);
  writer.intAlways(6, borderColor);
  writer.intAlways(7, borderRadius);
  writer.intAlways(8, padding);
  writer.intAlways(9, id);
  writer.stringAlways(10, name);
  writer.intAlways(11, eventCapture ? 1 : 0);
  writer.stringAlways(12, content);
  if (zOrder !== null) writer.intAlways(13, zOrder);
  if (textColor !== null) writer.intAlways(14, textColor);
  return writer.toByteArray();
}

function wrapper(cmd: number, magic: number, field: number, body: Uint8Array): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, cmd);
  writer.intAlways(2, magic);
  writer.message(field, body);
  return writer.toByteArray();
}

export class EvenHubProto {
  static readonly PAGE_WIDGET_ID = 10000;
  static readonly NAV_CONTAINER_ID = 1;
  static readonly BODY_CONTAINER_ID = 2;

  static successCodeForField(field: number): number {
    switch (field) {
      case 4:
        return 0;
      case 6:
        return 4;
      case 8:
        return 6;
      case 10:
        return 8;
      case 12:
        return 10;
      case 15:
        return 12;
      default:
        return 0;
    }
  }

  static wrapperRaw(
    cmd: number,
    magic: number,
    field: number | null,
    body: Uint8Array | null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    writer.intAlways(2, magic);
    if (field !== null && body !== null) writer.message(field, body);
    return writer.toByteArray();
  }

  static createPage(title: string, body: string, magic = 0): Uint8Array {
    const nav = textContainer(
      0,
      0,
      576,
      44,
      0,
      0,
      0,
      4,
      EvenHubProto.NAV_CONTAINER_ID,
      'nav',
      false,
      title,
    );
    const content = textContainer(
      0,
      44,
      576,
      244,
      0,
      0,
      0,
      8,
      EvenHubProto.BODY_CONTAINER_ID,
      'body',
      true,
      body,
    );
    const create = new ProtoWriter();
    create.intAlways(1, 2);
    create.message(3, nav);
    create.message(3, content);
    create.intAlways(5, EvenHubProto.PAGE_WIDGET_ID);
    return wrapper(EvenHubCmd.CREATE_PAGE, magic, 3, create.toByteArray());
  }

  static textUpdate(
    body: string,
    magic = 0,
    containerId = EvenHubProto.BODY_CONTAINER_ID,
    name = 'body',
  ): Uint8Array {
    const upgrade = new ProtoWriter();
    upgrade.intAlways(1, containerId);
    upgrade.stringAlways(2, name);
    upgrade.stringAlways(5, body);
    return wrapper(EvenHubCmd.TEXT_UPDATE, magic, 9, upgrade.toByteArray());
  }

  static textUpdateWithOffset(
    body: string,
    magic = 0,
    containerId = EvenHubProto.BODY_CONTAINER_ID,
    name = 'body',
    offset = 0,
    length: number | null = null,
    textColor: number | null = null,
  ): Uint8Array {
    const upgrade = new ProtoWriter();
    upgrade.intAlways(1, containerId);
    upgrade.stringAlways(2, name);
    upgrade.intAlways(3, offset);
    if (length !== null) upgrade.intAlways(4, length);
    upgrade.stringAlways(5, body);
    if (textColor !== null) upgrade.intAlways(6, textColor);
    return wrapper(EvenHubCmd.TEXT_UPDATE, magic, 9, upgrade.toByteArray());
  }

  static shutdown(magic = 0, exitMode = 0): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, exitMode);
    return wrapper(EvenHubCmd.SHUTDOWN, magic, 11, body.toByteArray());
  }

  static heartbeat(cnt: number, magic = 0): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, cnt);
    return wrapper(EvenHubCmd.HEARTBEAT, magic, 14, body.toByteArray());
  }

  static audioCtr(enable: boolean, magic: number): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, enable ? 1 : 0);
    return wrapper(EvenHubCmd.AUDIO_CTR, magic, 18, body.toByteArray());
  }

  static imuCtrl(enable: boolean, reportFrqMs: number, magic: number): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, enable ? 1 : 0);
    body.intAlways(2, reportFrqMs);
    return wrapper(EvenHubCmd.OPEN_IMU, magic, 22, body.toByteArray());
  }

  static menuStartupResponse(
    magic: number,
    errorCode = 0,
    errorString = '',
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, errorCode);
    if (errorString.length > 0) body.stringAlways(2, errorString);
    return wrapper(EvenHubCmd.MENU_STARTUP_RESPONSE, magic, 21, body.toByteArray());
  }

  static menuSubItemSwitchResponse(
    parentId: number,
    subItemId: number,
    status: number,
    magic: number,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, parentId);
    body.intAlways(2, subItemId);
    body.intAlways(3, status);
    return wrapper(EvenHubCmd.MENU_SUBITEM_SWITCH_RESPONSE, magic, 26, body.toByteArray());
  }

  static imageRawData(
    magic: number,
    containerId: number,
    containerName: string,
    mapSessionId: number,
    mapTotalSize: number,
    compressMode: number,
    fragmentIndex: number,
    fragmentPacketSize: number,
    data: Uint8Array,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, containerId);
    body.stringAlways(2, containerName);
    body.intAlways(3, mapSessionId);
    body.intAlways(4, mapTotalSize);
    if (compressMode !== 0) body.intAlways(5, compressMode);
    body.intAlways(6, fragmentIndex);
    body.intAlways(7, fragmentPacketSize);
    body.bytesAlways(8, data);
    return wrapper(EvenHubCmd.IMAGE_RAW_DATA, magic, 5, body.toByteArray());
  }

  static imageContainer(
    x: number,
    y: number,
    width: number,
    height: number,
    containerId: number,
    name: string,
    zOrder: number | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, x);
    writer.intAlways(2, y);
    writer.intAlways(3, width);
    writer.intAlways(4, height);
    writer.intAlways(5, containerId);
    writer.stringAlways(6, name);
    if (zOrder !== null) writer.intAlways(7, zOrder);
    return writer.toByteArray();
  }

  static menuContainer(items: ReadonlyArray<EvenHubMenuItemInput>): Uint8Array {
    const writer = new ProtoWriter();
    for (const item of items) {
      const itemWriter = new ProtoWriter();
      itemWriter.stringAlways(1, item.name);
      itemWriter.intAlways(2, item.itemId);
      itemWriter.intAlways(3, item.position);
      for (const sub of item.subItems ?? []) {
        const subWriter = new ProtoWriter();
        subWriter.stringAlways(1, sub.name);
        subWriter.intAlways(2, sub.itemId);
        itemWriter.message(4, subWriter.toByteArray());
      }
      if (item.checkedIndex !== null && item.checkedIndex !== undefined) {
        itemWriter.intAlways(5, item.checkedIndex);
      }
      writer.message(1, itemWriter.toByteArray());
    }
    return writer.toByteArray();
  }

  static createImagePage(
    title: string,
    images: ReadonlyArray<PageImage>,
    widgetId = EvenHubProto.PAGE_WIDGET_ID,
    sessionId = 0,
    magic = 0,
  ): Uint8Array {
    if (images.length < 1 || images.length > 4) {
      throw new RangeError('1..4 image containers required');
    }
    const nav = textContainer(
      0,
      0,
      576,
      32,
      0,
      0,
      0,
      2,
      EvenHubProto.NAV_CONTAINER_ID,
      'nav',
      true,
      title,
    );
    const create = new ProtoWriter();
    create.intAlways(1, 1 + images.length);
    create.message(3, nav);
    for (const image of images) {
      create.message(
        4,
        EvenHubProto.imageContainer(
          image.x,
          image.y,
          image.width,
          image.height,
          image.id,
          image.name,
        ),
      );
    }
    create.intAlways(5, widgetId);
    if (sessionId !== 0) create.intAlways(7, sessionId);
    return wrapper(EvenHubCmd.CREATE_PAGE, magic, 3, create.toByteArray());
  }

  static createMenuPage(
    title: string,
    items: ReadonlyArray<EvenHubMenuItemInput>,
    widgetId = EvenHubProto.PAGE_WIDGET_ID,
    sessionId = 0,
    magic = 0,
  ): Uint8Array {
    const nav = textContainer(
      0,
      0,
      576,
      44,
      0,
      0,
      0,
      4,
      EvenHubProto.NAV_CONTAINER_ID,
      'nav',
      true,
      title,
    );
    const create = new ProtoWriter();
    create.intAlways(1, 1);
    create.message(3, nav);
    create.message(6, EvenHubProto.menuContainer(items));
    create.intAlways(5, widgetId);
    if (sessionId !== 0) create.intAlways(7, sessionId);
    return wrapper(EvenHubCmd.CREATE_PAGE, magic, 3, create.toByteArray());
  }

  static rebuildImagePage(
    title: string,
    images: ReadonlyArray<PageImage>,
    magic = 0,
  ): Uint8Array {
    if (images.length < 1 || images.length > 4) {
      throw new RangeError('1..4 image containers required');
    }
    const nav = textContainer(
      0,
      0,
      576,
      32,
      0,
      0,
      0,
      2,
      EvenHubProto.NAV_CONTAINER_ID,
      'nav',
      true,
      title,
    );
    const rebuild = new ProtoWriter();
    rebuild.intAlways(1, 1 + images.length);
    rebuild.message(3, nav);
    for (const image of images) {
      rebuild.message(
        4,
        EvenHubProto.imageContainer(
          image.x,
          image.y,
          image.width,
          image.height,
          image.id,
          image.name,
        ),
      );
    }
    return wrapper(EvenHubCmd.REBUILD_PAGE, magic, 7, rebuild.toByteArray());
  }

  static parse(payload: Uint8Array): EvenHubEvent {
    const reader = new ProtoReader(payload);
    const cmd = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    let sys: SysEvent | null = null;
    let list: ListEvent | null = null;
    let text: TextEvent | null = null;
    const devEvent = reader.message(13);
    if (devEvent !== null) {
      const sysMessage = devEvent.message(3);
      if (sysMessage !== null) {
        const imu = sysMessage.message(3);
        sys = {
          eventType: sysMessage.int(1) ?? 0,
          eventSource: presentInt(sysMessage, 2),
          widgetId: presentInt(sysMessage, 5),
          sessionId: presentInt(sysMessage, 6),
          exitReason: presentInt(sysMessage, 4),
          imuX: imu === null ? null : imu.float(1),
          imuY: imu === null ? null : imu.float(2),
          imuZ: imu === null ? null : imu.float(3),
        };
      }
      const listMessage = devEvent.message(1);
      if (listMessage !== null) {
        list = {
          containerId: listMessage.int(1) ?? 0,
          containerName: stringOrEmpty(listMessage, 2),
          selectedName: listMessage.string(3),
          selectedIndex: presentInt(listMessage, 4),
          eventType: presentInt(listMessage, 5),
        };
      }
      const textMessage = devEvent.message(2);
      if (textMessage !== null) {
        text = {
          containerId: textMessage.int(1) ?? 0,
          containerName: stringOrEmpty(textMessage, 2),
          eventType: presentInt(textMessage, 3),
        };
      }
    }

    let responseError: number | null = null;
    let responseField: number | null = null;
    let audioEnabled: number | null = null;
    let imuEnabled: number | null = null;
    let menuWidgetId: number | null = null;
    let menuClickItemId: number | null = null;
    let menuSubParentId: number | null = null;
    let menuSubItemId: number | null = null;
    let menuSubIndex: number | null = null;
    let menuSubStatus: number | null = null;
    let menuResponseErrorString: string | null = null;

    const responseFields = [4, 6, 8, 10, 12, 15, 19, 20, 21, 23, 24, 25, 26];
    for (const field of responseFields) {
      const message = reader.message(field);
      if (message === null) continue;
      responseField = field;
      switch (field) {
        case 4:
        case 8:
        case 10:
        case 12:
          responseError = message.int(1) ?? 0;
          break;
        case 6:
          responseError = message.int(8) ?? 0;
          break;
        case 15:
          responseError = message.int(2) ?? 0;
          break;
        case 19:
          audioEnabled = message.int(1) ?? 0;
          responseError = audioEnabled;
          break;
        case 20:
          menuWidgetId = message.int(1);
          responseError = null;
          break;
        case 21:
          menuResponseErrorString = message.string(2);
          responseError = message.int(1) ?? 0;
          break;
        case 23:
          imuEnabled = message.int(1) ?? 0;
          responseError = imuEnabled;
          break;
        case 24:
          menuClickItemId = message.int(1);
          responseError = null;
          break;
        case 25:
          menuSubParentId = message.int(1);
          menuSubItemId = message.int(2);
          menuSubIndex = message.int(3);
          responseError = null;
          break;
        case 26:
          menuSubParentId = message.int(1);
          menuSubItemId = message.int(2);
          menuSubStatus = message.int(3);
          responseError = message.int(3) ?? 0;
          break;
        default:
          responseError = null;
          break;
      }
    }

    const isSuccess = computeIsSuccess(responseField, responseError);
    return {
      cmd,
      magic,
      sysEvent: sys,
      listEvent: list,
      textEvent: text,
      responseError,
      responseField,
      audioEnabled,
      imuEnabled,
      menuWidgetId,
      menuClickItemId,
      menuSubParentId,
      menuSubItemId,
      menuSubIndex,
      menuSubStatus,
      menuResponseErrorString,
      isSuccess,
    };
  }

  static describeEvent(event: EvenHubEvent): string | null {
    if (event.sysEvent !== null) {
      const sys = event.sysEvent;
      let name: string;
      switch (sys.eventType) {
        case 0:
          name = 'Tap (click)';
          break;
        case 1:
          name = 'Scroll up';
          break;
        case 2:
          name = 'Scroll down';
          break;
        case 3:
          name = 'Double tap';
          break;
        case 4:
          name = 'Foreground enter';
          break;
        case 5:
          name = 'Foreground exit';
          break;
        case 6:
          name = 'Abnormal exit';
          break;
        case 7:
          name = 'System shutdown';
          break;
        case 8:
          name = 'IMU data';
          break;
        default:
          name = `System event(${sys.eventType})`;
          break;
      }
      let source: string | null;
      switch (sys.eventSource) {
        case 1:
          source = 'Glasses touch';
          break;
        case 2:
          source = 'Ring touch';
          break;
        case 3:
          source = 'Glasses button';
          break;
        default:
          source = sys.eventSource === null ? null : `source=${sys.eventSource}`;
          break;
      }
      return `Input: ${name}${source === null ? '' : ` (${source})`}`;
    }
    if (event.listEvent !== null) {
      const list = event.listEvent;
      return `Input: list '${list.containerName}' selected=${list.selectedName ?? '-'} idx=${list.selectedIndex ?? 0} event=${list.eventType ?? 0}`;
    }
    if (event.textEvent !== null) {
      const text = event.textEvent;
      return `Input: text '${text.containerName}' event=${text.eventType ?? 0}`;
    }
    return null;
  }
}

function computeIsSuccess(responseField: number | null, responseError: number | null): boolean {
  if (responseField === null || responseError === null) return false;
  switch (responseField) {
    case 19:
      return responseError === 1;
    case 21:
      return responseError === 0;
    case 23:
      return responseError !== -1;
    case 26:
      return responseError === 0;
    default:
      return responseError === EvenHubProto.successCodeForField(responseField);
  }
}
