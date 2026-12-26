import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import {
  createEvenNotifications,
  type CapturedNotificationEvent,
  type EvenNotificationsApi,
  type EvenNotificationsNativeModule,
  type NotificationAccessStatus,
  type NotificationOs,
  type NotificationUnavailableReason,
  type OpenNotificationAccessResult,
} from './src/even-notifications';

export {
  createEvenNotifications,
  type CapturedNotificationEvent,
  type EvenNotificationsApi,
  type EvenNotificationsNativeModule,
  type NotificationAccessStatus,
  type NotificationOs,
  type NotificationUnavailableReason,
  type OpenNotificationAccessResult,
};

const nativeModule = requireOptionalNativeModule<EvenNotificationsNativeModule>('EvenNotifications');
const os: NotificationOs = Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'other';

export const evenNotifications: EvenNotificationsApi = createEvenNotifications(nativeModule, os);

export function getStatus(): Promise<NotificationAccessStatus> {
  return evenNotifications.getStatus();
}

export function openAccessSettings(): Promise<OpenNotificationAccessResult> {
  return evenNotifications.openAccessSettings();
}

export function requestPermission(): Promise<NotificationAccessStatus> {
  return evenNotifications.requestPermission();
}

export function getInterruptionFilter(): Promise<number | null> {
  return evenNotifications.getInterruptionFilter();
}

export function drainEvents(): Promise<CapturedNotificationEvent[]> {
  return evenNotifications.drainEvents();
}

export function ackEvents(throughSequence: number): Promise<void> {
  return evenNotifications.ackEvents(throughSequence);
}

export function subscribe(listener: (event: CapturedNotificationEvent) => void): () => void {
  return evenNotifications.subscribe(listener);
}

export function setCaptureEnabled(enabled: boolean): Promise<void> {
  return evenNotifications.setCaptureEnabled(enabled);
}
