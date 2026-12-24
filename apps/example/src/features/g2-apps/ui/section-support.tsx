import { NativeText as Text } from '../../../screens/ui';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import {
  type CompanionSnapshot,
  canSendG2Commands,
} from '@hyperlapse122/odd-realities-react-native/session';

import { ActionButton, StateText } from '../../../screens/ui';
import type { G2AppsPresenter } from '../presenter';
import { appsAction, type AppsActionId } from '../actions';
import type { AppsOpState, G2AppsState } from '../types';

export interface AppsSectionProps {
  readonly state: G2AppsState;
  readonly g2Ready: boolean;
  readonly presenter: G2AppsPresenter;
  readonly snapshot: CompanionSnapshot;
}

export function useG2Ready(snapshot: CompanionSnapshot): boolean {
  return canSendG2Commands(snapshot);
}

export function SectionAction({
  actionId,
  suffix,
  text,
  onPress,
  disabled = false,
  tone = 'secondary',
}: {
  readonly actionId: AppsActionId;
  readonly suffix?: string | undefined;
  readonly text?: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly tone?: 'primary' | 'secondary' | 'danger';
}) {
  const spec = appsAction(actionId);
  return (
    <ActionButton
      testID={suffix ? `${spec.testID}-${suffix}` : spec.testID}
      label={text === undefined ? spec.label : `${spec.label}: ${text}`}
      text={text ?? spec.label}
      tone={tone}
      disabled={disabled}
      onPress={onPress}
    />
  );
}

export function SectionActionVariant({
  actionId,
  suffix,
  text,
  onPress,
  disabled = false,
  tone = 'secondary',
}: {
  readonly actionId: AppsActionId;
  readonly suffix: string;
  readonly text: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly tone?: 'primary' | 'secondary' | 'danger';
}) {
  const spec = appsAction(actionId);
  return (
    <ActionButton
      testID={`${spec.testID}-${suffix}`}
      label={`${spec.label}: ${text}`}
      text={text}
      tone={tone}
      disabled={disabled}
      onPress={onPress}
    />
  );
}

export function ExternalSectionAction({
  actionId,
  handler,
  tone = 'secondary',
}: {
  readonly actionId: AppsActionId;
  readonly handler: (() => void | Promise<void>) | undefined;
  readonly tone?: 'primary' | 'secondary' | 'danger';
}) {
  const spec = appsAction(actionId);
  return (
    <ActionButton
      testID={spec.testID}
      label={spec.label}
      text={spec.label}
      tone={tone}
      disabled={handler === undefined}
      onPress={() => {
        if (handler !== undefined) void handler();
      }}
    />
  );
}

export function ExternalSectionActionVariant({
  actionId,
  suffix,
  text,
  handler,
  tone = 'secondary',
}: {
  readonly actionId: AppsActionId;
  readonly suffix: string;
  readonly text: string;
  readonly handler: (() => void | Promise<void>) | undefined;
  readonly tone?: 'primary' | 'secondary' | 'danger';
}) {
  const spec = appsAction(actionId);
  return (
    <ActionButton
      testID={`${spec.testID}-${suffix}`}
      label={`${spec.label}: ${text}`}
      text={text}
      tone={tone}
      disabled={handler === undefined}
      onPress={() => {
        if (handler !== undefined) void handler();
      }}
    />
  );
}

export function ExternalActionNotice({
  owner,
  injected,
}: {
  readonly owner: string;
  readonly injected: boolean;
}) {
  return (
    <Text>
      {injected
        ? `Delegated to ${owner} feature owner.`
        : `Delegated to ${owner} feature owner; no handler is injected in this build.`}
    </Text>
  );
}

export function InfoRow({ label, value }: { readonly label: string; readonly value: string }) {
  if (!value || value === '-') return null;
  return (
    <View style={{ gap: 3 }}>
      <Text style={{ fontWeight: '600' }}>{label}</Text>
      <Text>{value}</Text>
    </View>
  );
}

export function OpLine({
  testID,
  op,
  fallback,
}: {
  readonly testID: string;
  readonly op: AppsOpState;
  readonly fallback: string;
}) {
  const text = op.error !== null
    ? `${op.status} · ${op.error}`
    : op.detail.length > 0
      ? `${op.status} · ${op.detail}`
      : fallback;
  const tone = op.status === 'failed'
    ? 'warn'
    : op.status === 'confirmed' || op.status === 'sent'
      ? 'ok'
      : 'muted';
  return <StateText testID={testID} text={text} tone={tone} />;
}

export function ActionGroup({ children }: { readonly children: ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>;
}
