export interface LockHolder {
  readonly pid: number;
  readonly startedAt: string | null;
  readonly command: string;
  readonly acquiredAt: string;
  readonly token: string;
}

export class LockHeldError extends Error {
  readonly lockName: string;
  readonly holder: LockHolder;
}

export interface Lock {
  readonly name: string;
  readonly path: string;
  release(): void;
}

export interface AcquireOptions {
  readonly wait?: boolean;
  readonly dir?: string;
  readonly log?: (message: string) => void;
}

export function stateRoot(): string;
export function locksDir(): string;
export function processStart(pid: number): string | null;
export function holderAlive(holder: Pick<LockHolder, 'pid' | 'startedAt'>): boolean;
export function acquireLock(name: string, options?: AcquireOptions): Lock;
