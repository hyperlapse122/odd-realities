import { defaultMinSize, selectable, semantics } from '@expo/ui/jetpack-compose/modifiers';

export function labelModifiers(label?: string) {
  return label === undefined ? [] : [semantics({ contentDescription: label })];
}

export function buttonModifiers(label: string, compact: boolean, selected?: boolean, onPress?: () => void) {
  return [
    ...labelModifiers(label),
    defaultMinSize({ minHeight: compact ? 48 : 56 }),
    ...(selected !== undefined && onPress ? [selectable(selected, onPress)] : []),
  ];
}

export function fieldModifiers() {
  return [];
}

export const screenModifiers = labelModifiers;
