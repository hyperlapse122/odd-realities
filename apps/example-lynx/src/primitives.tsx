import { useEffect, useRef } from '@lynx-js/react';
import type { ReactNode } from 'react';
import './primitives.css';

type State = { disabled?: boolean; selected?: boolean; checked?: boolean; expanded?: boolean };
type Style = Record<string, unknown> | readonly (Record<string, unknown> | null | undefined | false)[] | null;
type Common = {
  children?: ReactNode;
  testID?: string;
  style?: Style;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: State;
  [key: string]: unknown;
};

function styleOf(style: Style | undefined): Record<string, unknown> | undefined {
  if (!style) return undefined;
  if (Array.isArray(style)) return Object.assign({}, ...style.filter(Boolean));
  return style as Record<string, unknown>;
}

export function View({ children, testID, style }: Common) {
  return <view className="rn-view" id={testID} style={styleOf(style)}>{children}</view>;
}

export function Text({ children, testID, style, accessibilityRole }: Common) {
  return <text className={accessibilityRole === 'header' ? 'rn-text rn-heading' : 'rn-text'}
    id={testID} style={styleOf(style)} accessibility-heading={accessibilityRole === 'header'}>{children}</text>;
}

export function Pressable({ children, testID, style, accessibilityLabel, accessibilityRole,
  accessibilityState, disabled, onPress }: Common & { disabled?: boolean; onPress?: () => void }) {
  const inactive = disabled || accessibilityState?.disabled;
  const selected = accessibilityState?.selected || accessibilityState?.checked;
  const state = [inactive && 'Disabled', selected && 'Selected', accessibilityState?.expanded && 'Expanded']
    .filter(Boolean).join(', ');
  return <view className={'rn-pressable' + (inactive ? ' rn-disabled' : '') + (selected ? ' rn-selected' : '')}
    id={testID} style={styleOf(style)} bindtap={() => { if (!inactive) onPress?.(); }}
    accessibility-element={true} accessibility-label={accessibilityLabel}
    accessibility-traits={inactive ? 'disabled' : 'button'}
    accessibility-role-description={accessibilityRole === 'switch' ? 'switch' : accessibilityRole === 'radio' ? 'radio' : 'button'}
    accessibility-value={state || undefined}>{children}</view>;
}

export type SwitchProps = Common & {
  disabled?: boolean;
  value?: boolean;
  onValueChange?: (value: boolean) => void;
};

let nextInput = 0;
type Field = Common & {
  value?: string;
  defaultValue?: string;
  onChangeText?: (text: string) => void;
  placeholder?: string;
  editable?: boolean;
  readOnly?: boolean;
  multiline?: boolean;
  keyboardType?: string;
  secureTextEntry?: boolean;
  maxLength?: number;
};

export function TextInput({ value, defaultValue, onChangeText, placeholder, editable, readOnly,
  multiline, keyboardType, secureTextEntry, maxLength, accessibilityLabel, testID, style }: Field) {
  const id = useRef(`rn-field-${++nextInput}`).current;
  const current = useRef(value ?? defaultValue ?? '');
  useEffect(() => {
    if (value === undefined || value === current.current) return;
    current.current = value;
    lynx.createSelectorQuery().select(`#${id}`).invoke({ method: 'setValue', params: { value } }).exec();
  }, [id, value]);
  const common = {
    id,
    className: multiline ? 'rn-input rn-multiline' : 'rn-input',
    style: styleOf(style),
    placeholder,
    'default-value': value ?? defaultValue ?? '',
    readonly: editable === false || readOnly === true,
    maxlength: maxLength ?? 8192,
    'accessibility-label': accessibilityLabel,
    'accessibility-element': true,
    'ios-platform-accessibility-id': testID,
    bindinput: (event: { detail: { value: string } }) => {
      current.current = event.detail.value;
      onChangeText?.(event.detail.value);
    },
  };
  const keyboard = keyboardType === 'numeric' || keyboardType === 'number-pad' ? 'number' : 'text';
  return multiline ? <textarea {...common} type={keyboard} />
    : <input {...common} type={secureTextEntry ? 'password' : keyboard} />;
}

export function ScrollView({ children, testID, accessibilityLabel }: Common) {
  return <scroll-view className="rn-scroll" scroll-orientation="vertical" id={testID}
    accessibility-label={accessibilityLabel}><view className="rn-scroll-content">{children}</view></scroll-view>;
}

export function Image({ source, testID, style, accessibilityLabel }: Common & { source?: { uri?: string } }) {
  return <image className="rn-image" id={testID} src={source?.uri ?? ''} style={styleOf(style)}
    accessibility-label={accessibilityLabel} accessibility-element={Boolean(accessibilityLabel)} />;
}

export const StyleSheet = { create<T extends Record<string, Record<string, unknown>>>(styles: T): T { return styles; } };
export const Platform: { OS: string; select<T>(options: { android?: T; ios?: T; default?: T }): T | undefined } = {
  OS: 'unknown',
  select(options) { return options[Platform.OS as 'android' | 'ios'] ?? options.default; },
};
export function setPlatform(os: 'android' | 'ios'): void { Platform.OS = os; }
