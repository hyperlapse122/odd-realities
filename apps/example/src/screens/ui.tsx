import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { ScreenBody } from './ScreenBody';

import { NativeButton, NativeText, TaskRow } from './nativeControls';

export { TaskRow, NativeField, NativeSwitch, NativeText } from './nativeControls';
import type { TabSpec } from '../tabs';

/** The part of a tab a screen frame needs; screens outside the tab bar supply their own. */
export type ScreenSpec = Pick<TabSpec, 'title' | 'subtitle'> & { readonly id: string };

export type PanelTone = 'neutral' | 'mint' | 'amber';

export function PanelCard({
  children,
  testID,
}: {
  readonly children: ReactNode;
  readonly tone?: PanelTone;
  readonly testID?: string;
}) {
  return (
    <View testID={testID} style={styles.panel}>
      {children}
    </View>
  );
}

export function AccessibleScrollView({
  tab,
  children,
}: {
  readonly tab: ScreenSpec;
  readonly children: ReactNode;
}) {
  return (
    <ScreenBody id={tab.id} title={tab.title}>
      {children}
    </ScreenBody>
  );
}

export function ScreenHeader({ tab }: { readonly tab: ScreenSpec }) {
  if (useContext(ActiveTask)) return null;
  return (
    <View style={styles.header}>
      <NativeText
        testID={`screen-title-${tab.id}`}
        accessibilityRole="header"
        accessibilityLabel={tab.title}
        style={styles.title}
      >
        {tab.title}
      </NativeText>
    </View>
  );
}

type StateTone = 'default' | 'muted' | 'ok' | 'warn';

export function StateText({
  testID,
  text,
}: {
  readonly testID: string;
  readonly text: string;
  readonly tone?: StateTone;
}) {
  return (
    <NativeText
      testID={testID}
      accessibilityLabel={text}
    >
      {text}
    </NativeText>
  );
}

export type ButtonTone = 'primary' | 'secondary' | 'danger';

export function ActionButton({
  testID,
  label,
  text,
  onPress,
  tone = 'secondary',
  disabled = false,
  compact = true,
  selected,
}: {
  readonly testID: string;
  readonly label?: string;
  readonly text: string;
  readonly onPress: () => void;
  readonly tone?: ButtonTone;
  readonly disabled?: boolean;
  readonly compact?: boolean;
  readonly selected?: boolean;
}) {
  return (
    <NativeButton
      testID={testID}
      label={label ?? text}
      text={text}
      onPress={onPress}
      tone={tone}
      disabled={disabled}
      compact={compact}
      selected={selected}
    />
  );
}

export function ButtonRow({ children }: { readonly children: ReactNode }) {
  return <View style={styles.buttonRow}>{children}</View>;
}

const styles = StyleSheet.create({
  header: {
    gap: 4,
  },
  title: { fontSize: 30, fontWeight: '700' },
  panel: {
    gap: 10,
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
});

export const ExpandSections = createContext(false);

export function DetailSection({ title, testID, children, initiallyOpen = false }: {
  title: string;
  testID: string;
  children: ReactNode;
  initiallyOpen?: boolean;
}) {
  const expand = useContext(ExpandSections);
  const [open, setOpen] = useState(initiallyOpen || expand);
  useEffect(() => {
    if (initiallyOpen) setOpen(true);
  }, [initiallyOpen]);
  return (
    <View testID={testID}>
      <TaskRow testID={`${testID}-toggle`} text={title} expanded={open} label={open ? 'Collapse ' + title : 'Expand ' + title}
        onPress={() => setOpen(!open)} />
      {open && <View style={styles.panel}>{children}</View>}
    </View>
  );
}

export const ActiveTask = createContext<string | null>(null);

export function TaskSection({ testID, title, children }: {
  testID: string;
  title: string;
  children: ReactNode;
}) {
  const active = useContext(ActiveTask);
  if (active === null) return <DetailSection title={title} testID={testID}>{children}</DetailSection>;
  return active === testID ? <View testID={testID} style={styles.panel}>{children}</View> : null;
}
