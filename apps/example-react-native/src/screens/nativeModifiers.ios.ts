import {
  accessibilityAddTraits,
  accessibilityLabel,
  controlSize,
  scrollDismissesKeyboard,
  textFieldStyle,
  textSelection,
} from '@expo/ui/swift-ui/modifiers';

export function labelModifiers(label?: string, heading?: boolean, selectable?: boolean) {
  return [
    ...(label === undefined ? [] : [accessibilityLabel(label)]),
    ...(heading ? [accessibilityAddTraits(['isHeader'])] : []),
    ...(selectable ? [textSelection(true)] : []),
  ];
}

export function buttonModifiers(label: string, compact: boolean, selected?: boolean) {
  return [
    ...labelModifiers(label),
    controlSize(compact ? 'regular' : 'large'),
    ...(selected ? [accessibilityAddTraits(['isSelected'])] : []),
  ];
}

export function fieldModifiers() {
  return [textFieldStyle('roundedBorder')];
}

export function screenModifiers(label: string) {
  return [...labelModifiers(label), scrollDismissesKeyboard('immediately')];
}
