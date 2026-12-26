import { scheduleMicrotask } from '../microtask.js';
import type { G2Message, RingPacket } from '@hyperlapse122/odd-realities-protocol';

import type {
  G2FeatureMessage,
  G2FeatureRawNotification,
  R1FeatureMessage,
  SessionFeatureOwner,
} from './base.js';
import type { GattNotification, GattTransport } from '../transport.js';
import type { G2Link } from './g2-link.js';
import type { R1Link } from './r1-link.js';
import type { ActiveLink, SessionHost } from './session-host.js';
import { errorMessageOf, roleTag } from './session-utils.js';
import type { ActiveRole } from './types.js';

/** The single per-session host and links every feature owner is built on. */
export interface SessionFeatureContext {
  readonly host: SessionHost;
  readonly g2Link: G2Link;
  readonly r1Link: R1Link;
  /** The session's GATT transport, or null when the session has a config error. */
  readonly transport: GattTransport | null;
  /** Disconnects the session's own link for a role so another owner can take the device. */
  releaseRole(role: ActiveRole): Promise<void>;
}

/** Feature owners keyed by feature name, e.g. `{ ai: EvenAiOwner; apps: G2AppsOwner }`. */
export type SessionFeatureOwners<T> = { readonly [K in keyof T]: SessionFeatureOwner };

/** One factory per feature; the session builds each owner once against the shared links. */
export type SessionFeatureFactories<T extends SessionFeatureOwners<T>> = {
  readonly [K in keyof T]: (context: SessionFeatureContext) => T[K];
};

export type NoSessionFeatures = Record<never, never>;

/** `features` is required unless the session hosts no features at all. */
export type SessionFeaturesOption<T extends SessionFeatureOwners<T>> = [keyof T] extends [never]
  ? { readonly features?: SessionFeatureFactories<T> }
  : { readonly features: SessionFeatureFactories<T> };

/**
 * Builds the registered feature owners and routes validated protocol input,
 * ready hooks, cancellation, and disposal to every one of them. Each delivery
 * is fenced to the current link, gets its own payload copy, and is isolated so
 * one owner throwing never starves the others.
 */
export class SessionFeatures<T extends SessionFeatureOwners<T>> {
  readonly owners: Readonly<T>;
  private readonly entries: readonly (readonly [string, SessionFeatureOwner])[];
  private readonly host: SessionHost;
  private disposal: Promise<void> | null = null;

  constructor(factories: SessionFeatureFactories<T> | undefined, context: SessionFeatureContext) {
    this.host = context.host;
    const owners: Partial<Record<keyof T, SessionFeatureOwner>> = {};
    if (factories !== undefined) {
      for (const name of Object.keys(factories) as (keyof T & string)[]) {
        owners[name] = factories[name](context);
      }
    }
    this.owners = Object.freeze(owners) as Readonly<T>;
    this.entries = Object.entries(this.owners) as [string, SessionFeatureOwner][];
  }

  dispatchG2(record: ActiveLink, message: G2Message): void {
    this.deliverG2(record, message, (owner, frozen) => owner.handleG2Message?.(frozen));
  }

  /** Fans out a G2 message whose outer result code is nonzero; never reaches handleG2Message. */
  dispatchG2Rejected(record: ActiveLink, message: G2Message): void {
    this.deliverG2(record, message, (owner, frozen) => owner.handleG2Rejected?.(frozen));
  }

  private deliverG2(
    record: ActiveLink,
    message: G2Message,
    send: (owner: SessionFeatureOwner, message: G2FeatureMessage) => void,
  ): void {
    if (record.role === 'r1') return;
    const role = record.role;
    this.deliver(record, (owner) => {
      send(owner, Object.freeze<G2FeatureMessage>({
        role,
        epoch: record.epoch,
        generation: record.generation,
        link: record,
        message: Object.freeze({ ...message, payload: message.payload.slice() }),
      }));
    });
  }

  dispatchG2VersionReadback(record: ActiveLink, left: string | null, right: string | null): void {
    this.deliver(record, (owner) => owner.onG2VersionReadback?.(record.device, left, right));
  }

  dispatchR1(record: ActiveLink, packet: RingPacket): void {
    if (record.role !== 'r1') return;
    this.deliver(record, (owner) => {
      owner.handleR1Message?.(Object.freeze<R1FeatureMessage>({
        epoch: record.epoch,
        generation: record.generation,
        link: record,
        packet: Object.freeze({ ...packet, payload: packet.payload.slice(), hash: packet.hash.slice() }),
      }));
    });
  }

  dispatchG2Mic(record: ActiveLink, notification: GattNotification): void {
    if (record.role !== 'g2_l') return;
    this.deliver(record, (owner) => {
      owner.handleG2RawNotification?.(Object.freeze<G2FeatureRawNotification>({
        role: 'g2_l',
        epoch: record.epoch,
        generation: record.generation,
        link: record,
        notification: Object.freeze({ ...notification, data: notification.data.slice() }),
      }));
    });
  }

  /**
   * Runs ready hooks once setup for `record` has finished and left the role
   * queue. Hooks are never awaited, so one may enqueue role work freely.
   */
  scheduleReady(record: ActiveLink): void {
    if (record.role === 'g2_l') return;
    scheduleMicrotask(() => {
      for (const [name, owner] of this.entries) {
        if (!this.isReady(record)) return;
        const hook = record.role === 'g2_r' ? owner.onG2Ready : owner.onR1Ready;
        if (hook === undefined) continue;
        try {
          void Promise.resolve(hook.call(owner)).catch((error: unknown) => {
            this.reportFailure(roleTag(record.role), name, 'FEATURE_READY_FAILED', error);
          });
        } catch (error) {
          this.reportFailure(roleTag(record.role), name, 'FEATURE_READY_FAILED', error);
        }
      }
    });
  }

  cancelWaitersForRole(role: ActiveRole, code: string, message: string): void {
    this.forEach(roleTag(role), (owner) => owner.cancelWaitersForRole(role, code, message));
  }

  cancelAllWaiters(code: string, message: string): void {
    this.forEach('SESSION', (owner) => owner.cancelAllWaiters(code, message));
  }

  /** Disposes every owner exactly once; later calls return the same promise. */
  dispose(): Promise<void> {
    if (this.disposal !== null) return this.disposal;
    this.disposal = Promise.all(this.entries.map(async ([name, owner]) => {
      try {
        await owner.dispose?.();
      } catch (error) {
        this.reportFailure('SESSION', name, 'FEATURE_DISPOSE_FAILED', error);
      }
    })).then(() => {});
    return this.disposal;
  }

  private isReady(record: ActiveLink): boolean {
    if (this.disposal !== null) return false;
    if (!this.host.isCurrentLink(record.role, record.epoch, record.generation, record.connection)) {
      return false;
    }
    const snapshot = this.host.getSnapshot();
    if (record.role === 'g2_r') return snapshot.g2.right.ready && snapshot.g2.auth.status === 'ok';
    return snapshot.r1.link.ready && snapshot.r1.pair.status === 'ok';
  }

  private deliver(record: ActiveLink, send: (owner: SessionFeatureOwner) => void): void {
    for (const [name, owner] of this.entries) {
      if (this.disposal !== null) return;
      if (!this.host.isCurrentLink(record.role, record.epoch, record.generation, record.connection)) return;
      try {
        send(owner);
      } catch (error) {
        this.reportFailure(roleTag(record.role), name, 'FEATURE_MESSAGE_FAILED', error);
      }
    }
  }

  private forEach(tag: string, run: (owner: SessionFeatureOwner) => void): void {
    for (const [name, owner] of this.entries) {
      try {
        run(owner);
      } catch (error) {
        this.reportFailure(tag, name, 'FEATURE_CANCEL_FAILED', error);
      }
    }
  }

  private reportFailure(tag: string, name: string, label: string, error: unknown): void {
    this.host.appendLog({
      dir: 'SYS',
      tag,
      label,
      summary: `${name} feature callback failed: ${errorMessageOf(error)}`,
    });
  }
}
