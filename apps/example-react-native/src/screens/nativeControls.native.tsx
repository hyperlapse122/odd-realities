import { Button, Host, Icon, ListItem, Switch, Text, useNativeState } from '@expo/ui';
import { useLayoutEffect, useReducer, useRef, type ReactNode } from 'react';
import {
  Platform,
  StyleSheet,
  View,
  Text as RNText,
  type SwitchProps,
  type TextInputProps,
  type TextProps,
} from 'react-native';

import type { NativeButtonProps, TaskProps } from './nativeControls';
import { buttonModifiers, fieldModifiers, labelModifiers } from './nativeModifiers';
import { FieldControl } from './nativeFieldControl';

export function NativeButton({ testID, label, text, onPress, tone, disabled, compact, selected }: NativeButtonProps) {
  return (
    <Host fitContents>
      <Button
        testID={testID}
        label={text}
        onPress={onPress}
        disabled={disabled}
        variant={(selected ?? (tone === 'primary')) ? 'filled' : 'outlined'}
        modifiers={buttonModifiers(label, compact, selected, disabled ? undefined : onPress)}
      />
    </Host>
  );
}

function plainText(children: ReactNode): string | undefined {
  if (children == null || typeof children === 'boolean') return '';
  if (typeof children === 'string' || typeof children === 'number' || typeof children === 'bigint') {
    return String(children);
  }
  if (!Array.isArray(children)) return undefined;
  const parts = children.map(plainText);
  return parts.includes(undefined) ? undefined : parts.join('');
}

export function NativeText(props: TextProps) {
  const { children, testID, accessibilityLabel, accessibilityRole, numberOfLines, selectable } = props;
  const text = plainText(children);
  if (text === undefined || props.onPress || (selectable && Platform.OS === 'android')) {
    return <RNText {...props} />;
  }

  const { fontSize, letterSpacing, fontWeight } = StyleSheet.flatten(props.style) ?? {};
  const content = (
    <Host fitContents={{ vertical: true }}>
      <Text
        textStyle={{ fontSize: fontSize ?? (accessibilityRole === 'header' ? 20 : undefined), letterSpacing, fontWeight: fontWeight === '700' || fontWeight === '600' ? fontWeight : accessibilityRole === 'header' ? '600' : undefined }}
        testID={testID}
        numberOfLines={numberOfLines || undefined}
        modifiers={labelModifiers(accessibilityLabel, accessibilityRole === 'header', selectable)}
      >
        {text}
      </Text>
    </Host>
  );
  if (Platform.OS !== 'ios' || !testID) return content;
  return (
    <View testID={testID} accessible={!selectable} accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? text}>
      {content}
    </View>
  );
}

export function NativeField({
  value,
  defaultValue,
  onChangeText,
  multiline,
  numberOfLines,
  rows,
  spellCheck,
  autoCorrect,
  ...props
}: TextInputProps) {
  const nativeValue = useNativeState(value ?? defaultValue ?? '');
  const lastEdit = useRef<string | null>(null);
  const [revision, reconcile] = useReducer((count: number) => count + 1, 0);

  useLayoutEffect(() => {
    // A newer native keystroke may already be waiting for its JS callback.
    const edit = lastEdit.current;
    lastEdit.current = null;
    if (edit !== null && value === edit) return;
    if (value !== undefined && nativeValue.get() !== value) nativeValue.set(value);
  }, [nativeValue, revision, value]);

  const {
    testID, accessibilityLabel, placeholder, editable, readOnly, autoFocus, autoCapitalize,
    keyboardType, inputMode, returnKeyType, enterKeyHint, secureTextEntry, maxLength,
    selectTextOnFocus,
  } = props;
  return (
    <Host fitContents={{ vertical: true }} style={{ width: '100%' }}>
      <FieldControl
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        placeholder={placeholder}
        editable={editable}
        readOnly={readOnly}
        autoFocus={autoFocus}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect ?? spellCheck}
        keyboardType={keyboardType}
        inputMode={inputMode}
        returnKeyType={returnKeyType}
        enterKeyHint={enterKeyHint}
        secureTextEntry={secureTextEntry}
        maxLength={maxLength}
        selectTextOnFocus={selectTextOnFocus}
        multiline={multiline}
        numberOfLines={numberOfLines ?? rows ?? (multiline ? 3 : undefined)}
        value={nativeValue}
        onChangeText={(text) => {
          lastEdit.current = text;
          onChangeText?.(text);
          if (value !== undefined) reconcile();
        }}
        style={{ width: '100%' }}
        modifiers={fieldModifiers()}
      />
    </Host>
  );
}

export function NativeSwitch({ value = false, disabled, onValueChange, testID, accessibilityLabel }: SwitchProps) {
  return (
    <Host fitContents>
      <Switch
        testID={testID}
        value={value}
        disabled={disabled}
        onValueChange={(next) => onValueChange?.(next)}
        modifiers={labelModifiers(accessibilityLabel)}
      />
    </Host>
  );
}

export function TaskRow({ testID, text, label, onPress, detail, symbol, expanded }: TaskProps) {
  return (
    <Host fitContents={{ vertical: true }} style={{ width: '100%', minHeight: 48 }}>
      <ListItem testID={testID} supportingText={detail} modifiers={labelModifiers(label)} onPress={onPress}
        leading={Platform.OS === 'ios' && symbol ? <Icon name={symbol} /> : undefined}
        trailing={Platform.OS === 'ios' ? <Icon name={expanded ? 'chevron.down' : 'chevron.right'} /> : undefined}
      >
        {text}
      </ListItem>
    </Host>
  );
}
