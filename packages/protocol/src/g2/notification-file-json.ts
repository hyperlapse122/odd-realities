import { type DeepPartial, isKotlinBlank } from './codec-helpers.js';

export interface WhitelistApp {
  id: string;
  name: string;
}

export interface Whitelist {
  calendarEnable: boolean;
  callEnable: boolean;
  msgEnable: boolean;
  iosMailEnable: boolean;
  appEnable: boolean;
  apps: WhitelistApp[];
}

export interface AndroidNotification {
  msgId: bigint;
  appIdentifier: string;
  title: string;
  subtitle: string;
  message: string;
  timeSec: bigint;
  dateText: string;
  displayName: string;
  action: number;
}

export type AndroidNotificationInput = Omit<AndroidNotification, 'action'> & {
  action?: number;
};

const DEFAULT_APPS: ReadonlyArray<WhitelistApp> = [
  { id: 'com.android.even_calendar', name: 'Calendar' },
  { id: 'com.android.even_phone', name: 'Phone' },
  { id: 'com.android.even_sms', name: 'Messages' },
  { id: 'com.google.android.gm', name: 'Gmail' },
  { id: 'com.kakao.talk', name: 'KakaoTalk' },
  { id: 'com.even.kotlin.sample', name: 'Even Kotlin' },
];

function floorDiv(value: bigint, divisor: bigint): bigint {
  const quotient = value / divisor;
  const remainder = value % divisor;
  if (remainder !== 0n && (remainder < 0n) !== (divisor < 0n)) return quotient - 1n;
  return quotient;
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

function formatParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): string {
  return `${pad(year, 4)}${pad(month, 2)}${pad(day, 2)}T${pad(hour, 2)}${pad(minute, 2)}${pad(second, 2)}`;
}

function formatUtc(ms: bigint): string {
  const seconds = floorDiv(ms, 1000n);
  const days = floorDiv(seconds, 86400n);
  const secondOfDay = Number(seconds - days * 86400n);
  const hour = Math.floor(secondOfDay / 3600);
  const minute = Math.floor((secondOfDay % 3600) / 60);
  const second = secondOfDay % 60;
  const shifted = days + 719468n;
  const era = floorDiv(shifted, 146097n);
  const dayOfEra = shifted - era * 146097n;
  const yearOfEra =
    (dayOfEra - dayOfEra / 1460n + dayOfEra / 36524n - dayOfEra / 146096n) / 365n;
  let year = yearOfEra + era * 400n;
  const dayOfYear = dayOfEra - (365n * yearOfEra + yearOfEra / 4n - yearOfEra / 100n);
  const monthPrime = (5n * dayOfYear + 2n) / 153n;
  const day = dayOfYear - (153n * monthPrime + 2n) / 5n + 1n;
  const month = monthPrime < 10n ? monthPrime + 3n : monthPrime - 9n;
  if (month <= 2n) year += 1n;
  return formatParts(
    Number(year),
    Number(month),
    Number(day),
    hour,
    minute,
    second,
  );
}

function formatLocal(ms: bigint): string {
  const date = new Date(Number(ms));
  return formatParts(
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  );
}

export class NotificationFileJson {
  private constructor() {}

  static defaultApps(): WhitelistApp[] {
    return DEFAULT_APPS.map((app) => ({ id: app.id, name: app.name }));
  }

  static whitelistJson(whitelist: DeepPartial<Whitelist>): string {
    const calendarEnable = whitelist.calendarEnable ?? true;
    const callEnable = whitelist.callEnable ?? true;
    const msgEnable = whitelist.msgEnable ?? true;
    const iosMailEnable = whitelist.iosMailEnable ?? true;
    const appEnable = whitelist.appEnable ?? true;
    const apps = whitelist.apps ?? NotificationFileJson.defaultApps();
    let list = '';
    apps.forEach((app, index) => {
      if (index > 0) list += ',';
      list += `{"id":${NotificationFileJson.quote(app.id ?? '')},"name":${NotificationFileJson.quote(app.name ?? '')}}`;
    });
    return `{"calendar_enable":${calendarEnable},"call_enable":${callEnable},"msg_enable":${msgEnable},"ios_mail_enable":${iosMailEnable},"app":{"enable":${appEnable},"list":[${list}]}}`;
  }

  static notificationJson(notification: AndroidNotificationInput): string {
    const action = notification.action ?? 0;
    return `{"android_notification":{"msg_id":${notification.msgId},"action":${action},"app_identifier":${NotificationFileJson.quote(notification.appIdentifier)},"title":${NotificationFileJson.quote(notification.title)},"subtitle":${NotificationFileJson.quote(notification.subtitle)},"message":${NotificationFileJson.quote(notification.message)},"time_s":${notification.timeSec},"date":${NotificationFileJson.quote(notification.dateText)},"display_name":${NotificationFileJson.quote(notification.displayName)}}}`;
  }

  static dateText(timeMs: bigint | number, utc = true): string {
    const ms = typeof timeMs === 'bigint' ? timeMs : BigInt(timeMs);
    return utc ? formatUtc(ms) : formatLocal(ms);
  }

  static parseWhitelistApps(raw: string | null): WhitelistApp[] | null {
    if (raw === null || isKotlinBlank(raw)) return null;
    const result: WhitelistApp[] = [];
    for (const line of raw.split(/\r\n|\n|\r/)) {
      const parts = line.split('\t');
      const id = parts[0];
      const name = parts[1];
      if (parts.length >= 2 && id !== undefined && name !== undefined && !isKotlinBlank(id)) {
        result.push({ id, name });
      }
    }
    return result;
  }

  static encodeWhitelistApps(apps: ReadonlyArray<WhitelistApp>): string {
    return apps
      .slice(0, 60)
      .map((app) => `${app.id}\t${app.name}`)
      .join('\n');
  }

  static quote(value: string): string {
    let result = '"';
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      const char = value[index] ?? '';
      switch (char) {
        case '"':
          result += '\\"';
          break;
        case '\\':
          result += '\\\\';
          break;
        case '\n':
          result += '\\n';
          break;
        case '\r':
          result += '\\r';
          break;
        case '\t':
          result += '\\t';
          break;
        case '\b':
          result += '\\b';
          break;
        case '\u000c':
          result += '\\f';
          break;
        default:
          result += code < 0x20 ? `\\u${code.toString(16).padStart(4, '0')}` : char;
          break;
      }
    }
    return `${result}"`;
  }
}
