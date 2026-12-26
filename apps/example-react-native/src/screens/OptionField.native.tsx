import { Host, Picker } from '@expo/ui';
import { View } from 'react-native';

import { NativeText } from './nativeControls';
import type { OptionProps } from './OptionField';

export function OptionField({ label, testID, value, options, enabled, onChange }: OptionProps) {
  return (
    <View testID={`${testID}-field`} style={{ gap: 4 }}>
      <NativeText>{label}</NativeText>
      <Host fitContents={{ vertical: true }} style={{ width: '100%' }}>
        <Picker testID={testID} accessibilityLabel={label} selectedValue={value}
          enabled={enabled} onValueChange={onChange}>
          {options.map(([key, name]) => <Picker.Item key={key} value={key} label={name} />)}
        </Picker>
      </Host>
    </View>
  );
}
