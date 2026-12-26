import { Pressable, Text, TextInput, type SwitchProps } from 'react-native';

import type { ButtonTone } from './ui';

export type NativeButtonProps = {
  testID: string;
  label: string;
  text: string;
  onPress: () => void;
  tone: ButtonTone;
  disabled: boolean;
  compact: boolean;
  selected?: boolean;
};

export { Text as NativeText, TextInput as NativeField };

export function NativeButton({ testID, label, text, onPress, disabled, selected }: NativeButtonProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
    >
      <Text>{text}</Text>
    </Pressable>
  );
}

export function NativeSwitch({
  testID,
  accessibilityLabel,
  disabled,
  value = false,
  onValueChange,
}: SwitchProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange?.(!value)}
    >
      <Text>{value ? 'On' : 'Off'}</Text>
    </Pressable>
  );
}

export type TaskProps = Pick<NativeButtonProps, 'testID' | 'text' | 'onPress'> & {
  label?: string;
  detail?: string;
  expanded?: boolean;
  symbol?: 'waveform' | 'square.and.pencil' | 'globe' | 'battery.75' | 'eyeglasses' | 'antenna.radiowaves.left.and.right'
    | 'mic' | 'text.bubble' | 'globe' | 'text.alignleft' | 'location' | 'checklist' | 'rectangle.grid.2x2' | 'photo' | 'terminal' | 'heart' | 'arrow.down.circle' | 'bell' | 'sun.max' | 'gearshape' | 'wrench.and.screwdriver' | 'info.circle' | 'chevron.down' | 'chevron.right';
};

export function TaskRow({ testID, text, label, onPress, detail, expanded }: TaskProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityLabel={label ?? text}
      accessibilityRole="button"
      accessibilityState={expanded === undefined ? undefined : { expanded }}
      onPress={onPress}
      style={{ minHeight: 48, justifyContent: 'center' }}
    >
      <Text>{text}</Text>
      {detail && <Text>{detail}</Text>}
    </Pressable>
  );
}
