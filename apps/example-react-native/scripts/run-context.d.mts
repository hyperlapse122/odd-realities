import type { Lock } from './locks.mjs';

export type Platform = 'ios' | 'android' | 'node';

export const DEFAULT_IOS_SIM_UDID: string;
export const DEFAULT_ANDROID_SERIAL: string;

export function deviceTargets(env?: Record<string, string | undefined>): { iosSimUdid: string; androidSerial: string };
export function newRunId(env?: Record<string, string | undefined>): string;
export function deviceFor(platform: Platform, env?: Record<string, string | undefined>): string | null;
export function deviceTag(platform: Platform, device: string | null): string;
export function outDirName(platform: Platform, device: string | null, planted?: boolean): string;
export function claimDevice(platform: Platform, device: string): Lock;
export function lockBuildTree(platform: string, appRoot: string, options?: { wait?: boolean }): Lock;
export function deviceFile(runId: string, name: string, dir?: string): string;
