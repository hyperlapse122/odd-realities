import type { Outcome } from '../transport.js';
import { failOutcome } from './session-utils.js';
import type { ActiveRole } from './types.js';
import { deviceClock, type DeviceTimer } from './device-clock.js';

export interface WaiterHandle<T> {
  readonly promise: Promise<Outcome<T>>;
  cancel(): void;
}

export interface ResponseWaiterEntry<TEvent, TTag> {
  readonly role: ActiveRole;
  readonly epoch: number;
  readonly generation: number;
  readonly tag: TTag;
  matches(event: TEvent): boolean;
  settle(outcome: Outcome<TEvent>): void;
}

export interface WaitForOptions<TEvent, TTag> {
  readonly role: ActiveRole;
  readonly epoch: number;
  readonly generation: number;
  readonly tag: TTag;
  readonly timeoutMessage: string;
  readonly cancelMessage: string;
  readonly matches: (event: TEvent) => boolean;
}

/** Generation- and epoch-scoped response waiters with timeout and cancellation. */
export class ResponseWaiterSet<TEvent, TTag = void> {
  private readonly entries = new Set<ResponseWaiterEntry<TEvent, TTag>>();

  constructor(private readonly timeoutMs: number) {}

  wait(options: WaitForOptions<TEvent, TTag>): WaiterHandle<TEvent> {
    let settled = false;
    let timer: DeviceTimer | null = null;
    let resolvePromise: (outcome: Outcome<TEvent>) => void = () => {};
    const promise = new Promise<Outcome<TEvent>>((resolve) => {
      resolvePromise = resolve;
    });
    const entry: ResponseWaiterEntry<TEvent, TTag> = {
      role: options.role,
      epoch: options.epoch,
      generation: options.generation,
      tag: options.tag,
      matches: options.matches,
      settle: (outcome) => {
        if (settled) return;
        settled = true;
        if (timer !== null) deviceClock.clearTimeout(timer);
        this.entries.delete(entry);
        resolvePromise(outcome);
      },
    };
    timer = deviceClock.setTimeout(() => {
      entry.settle(failOutcome('timeout', options.timeoutMessage, true));
    }, this.timeoutMs);
    this.entries.add(entry);
    return {
      promise,
      cancel: () => entry.settle(failOutcome('cancelled', options.cancelMessage, false)),
    };
  }

  matching(
    role: ActiveRole,
    epoch: number,
    generation: number,
    event: TEvent,
  ): ResponseWaiterEntry<TEvent, TTag>[] {
    return [...this.entries].filter((entry) =>
      entry.role === role
      && entry.epoch === epoch
      && entry.generation === generation
      && entry.matches(event),
    );
  }

  cancelRole(role: ActiveRole, code: string, message: string): void {
    for (const entry of [...this.entries]) {
      if (entry.role === role) entry.settle(failOutcome(code, message, true));
    }
  }

  cancelAll(code: string, message: string): void {
    for (const entry of [...this.entries]) entry.settle(failOutcome(code, message, false));
  }
}
