import type { G2Message, RingPacket } from '@hyperlapse122/odd-realities-protocol';

import type { GattNotification, ScannedDevice } from '../transport.js';
import type { ActiveLink, ProtocolOwner, SessionHost } from './session-host.js';
import type { FeatureSnapshotKey } from './types.js';
import type { CompanionSnapshot } from './types.js';

export interface G2FeatureMessage {
  readonly role: 'g2_r' | 'g2_l';
  readonly epoch: number;
  readonly generation: number;
  readonly link: ActiveLink;
  readonly message: G2Message;
}

export interface R1FeatureMessage {
  readonly epoch: number;
  readonly generation: number;
  readonly link: ActiveLink;
  readonly packet: RingPacket;
}

/** A left-lens microphone notification (G2_RENDER_NOTIFY); never a G2 frame. */
export interface G2FeatureRawNotification {
  readonly role: 'g2_l';
  readonly epoch: number;
  readonly generation: number;
  readonly link: ActiveLink;
  readonly notification: GattNotification;
}

export interface G2FeatureOwner extends ProtocolOwner {
  handleG2Message(message: G2FeatureMessage): void;
}

export interface R1FeatureOwner extends ProtocolOwner {
  handleR1Message(message: R1FeatureMessage): void;
}

/**
 * What a CompanionSession can drive on a registered feature. Every hook is
 * optional; ready hooks run outside the connection queue and are never awaited.
 */
export interface SessionFeatureOwner extends ProtocolOwner {
  handleG2Message?(message: G2FeatureMessage): void;
  /** A G2 message whose outer result code is nonzero; settle any waiter it answers as failed. */
  handleG2Rejected?(message: G2FeatureMessage): void;
  handleR1Message?(message: R1FeatureMessage): void;
  handleG2RawNotification?(message: G2FeatureRawNotification): void;
  onG2VersionReadback?(device: ScannedDevice, left: string | null, right: string | null): void;
  onG2Ready?(): void | Promise<void>;
  onR1Ready?(): void | Promise<void>;
  dispose?(): void | Promise<void>;
}

export interface FeatureOwnerSnapshot<S> {
  readonly state: S;
  subscribe(listener: () => void): () => void;
}

export function withFeatureState(
  current: CompanionSnapshot,
  key: FeatureSnapshotKey,
  state: unknown,
): CompanionSnapshot {
  return { ...current, features: { ...current.features, [key]: state } };
}

export function publishFeatureState(
  host: SessionHost,
  key: FeatureSnapshotKey,
  state: unknown,
): void {
  host.apply((current) => withFeatureState(current, key, state));
}

export function featureState<T>(snapshot: CompanionSnapshot, key: FeatureSnapshotKey): T | null {
  const state: unknown = snapshot.features[key];
  return state === undefined ? null : state as T;
}
