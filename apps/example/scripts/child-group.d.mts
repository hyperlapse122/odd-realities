import type { ChildProcess, SpawnOptions } from 'node:child_process';

export function spawnGroup(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess;
export function signalGroup(child: ChildProcess, signal?: NodeJS.Signals): void;
export function groupStopper(child: ChildProcess): { signal(signal?: NodeJS.Signals): void; killHelpers(): void };
