export function labelModifiers(_label?: string, _heading?: boolean, _selectable?: boolean) {
  return [];
}

export function buttonModifiers(label: string, _compact: boolean, _selected?: boolean, _onPress?: () => void) {
  return labelModifiers(label);
}

export function fieldModifiers() {
  return [];
}

export const screenModifiers = labelModifiers;
