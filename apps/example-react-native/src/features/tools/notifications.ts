import { NotificationFileJson, type AndroidNotificationInput, type WhitelistApp } from '@hyperlapse122/odd-realities-protocol';

export const DEFAULT_IGNORED_PACKAGES: ReadonlySet<string> = new Set([
  'android',
  'com.android.systemui',
  'com.google.android.as',
  'com.android.vending',
  'com.oddrealities.example',
]);

export const MAX_WHITELIST_APPS = 60;

export interface CapturedNotificationInput {
  readonly type: 'posted' | 'removed';
  readonly sequence: number;
  readonly key: string;
  readonly packageName: string;
  readonly appName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly message: string;
  readonly timeMs: number;
}

export interface NormalizedNotification {
  readonly key: string;
  readonly appId: string;
  readonly appName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly message: string;
  readonly timeMs: number;
}

export function normalizeNotificationText(value: string, max: number): string {
  return value.trim().slice(0, max);
}

export function notificationSignature(title: string, message: string): string {
  return `${title}|${message}`;
}

export function shouldForwardPackage(
  packageName: string,
  ownPackageId: string,
  ignoredPackages: ReadonlySet<string>,
): boolean {
  if (packageName === ownPackageId) return false;
  return !ignoredPackages.has(packageName);
}

export function dndBlocks(prefsAvoidDisturb: boolean, interruptionFilter: number | null): boolean {
  if (!prefsAvoidDisturb) return false;
  if (interruptionFilter === null) return false;
  return interruptionFilter !== 1;
}

export function notificationJsonInput(options: {
  readonly msgId: number;
  readonly appId: string;
  readonly appName: string;
  readonly title: string;
  readonly subtitle: string;
  readonly message: string;
  readonly timeMs: number;
}): AndroidNotificationInput {
  return {
    msgId: BigInt(options.msgId),
    appIdentifier: options.appId,
    title: options.title,
    subtitle: options.subtitle,
    message: options.message.replace(/\r\n/g, '|').replace(/\n/g, '|'),
    timeSec: BigInt(Math.floor(options.timeMs / 1000)),
    dateText: NotificationFileJson.dateText(options.timeMs, true),
    displayName: options.appName,
    action: 0,
  };
}

export function whitelistJsonFromApps(apps: readonly WhitelistApp[]): string {
  return NotificationFileJson.whitelistJson({ apps: apps.map((app) => ({ ...app })) });
}

export function defaultWhitelistApps(): readonly WhitelistApp[] {
  return NotificationFileJson.defaultApps().map((app) => ({ ...app }));
}

export function formatNotificationClock(timeMs: number): string {
  const date = new Date(timeMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
