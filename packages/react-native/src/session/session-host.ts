import type { GattConnection, ScannedDevice } from '../transport.js';
import type { SessionClock } from './clock.js';
import type { EnqueueOptions } from './operation-queue.js';
import type { BondCapableTransport } from './transport-utils.js';
import type { ActiveRole, CompanionSnapshot, LogDirection } from './types.js';

export interface LogDraft {
  readonly dir: LogDirection;
  readonly tag: string;
  readonly label: string;
  readonly summary: string;
  readonly hex?: string | null;
  readonly redacted?: boolean;
}

export interface ActiveLink {
  readonly role: ActiveRole;
  readonly epoch: number;
  readonly generation: number;
  readonly device: ScannedDevice;
  readonly connection: GattConnection;
  readonly unsubscribe: () => void;
}

/**
 * Narrow internal API between CompanionSession and protocol owners.
 * It exposes publication/logging/error state, current-link fencing, the clock,
 * bounded per-role admission, and the session's bond-capable transport only.
 */
export interface SessionHost {
  readonly clock: SessionClock;
  readonly notificationTimeoutMs: number;
  getSnapshot(): CompanionSnapshot;
  apply(updater: (current: CompanionSnapshot) => CompanionSnapshot): void;
  appendLog(draft: LogDraft): void;
  withLog(current: CompanionSnapshot, draft: LogDraft): CompanionSnapshot;
  withError(current: CompanionSnapshot, source: string, code: string, message: string): CompanionSnapshot;
  reportFailure(role: ActiveRole, code: string, message: string, label: string): void;
  reportOperationBusy(role: ActiveRole, action: string): void;
  clean(text: string): string;
  activeLink(role: ActiveRole): ActiveLink | undefined;
  isCurrentEpoch(role: ActiveRole, epoch: number): boolean;
  isCurrentLink(
    role: ActiveRole,
    epoch: number,
    generation: number,
    connection: GattConnection,
  ): boolean;
  enqueueRole(role: ActiveRole, task: () => Promise<void>, options?: EnqueueOptions): Promise<void>;
  bondCapableTransport(): BondCapableTransport | null;
}

/** Owners cancel their own waiters when a link is replaced, fails, drains, or disposes. */
export interface ProtocolOwner {
  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void;
  cancelAllWaiters(code: string, message: string): void;
}
