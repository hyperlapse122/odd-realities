import { Pressable, Text, View } from 'react-native';

export type OptionProps = {
  label: string;
  testID: string;
  value: number;
  options: readonly (readonly [number, string])[];
  enabled: boolean;
  onChange: (value: number) => void;
};

export function OptionField({ label, testID, value, options, enabled, onChange }: OptionProps) {
  return (
    <View testID={testID}>
      <Text>{label}</Text>
      {options.map(([key, name]) => (
        <Pressable key={key} testID={`${testID}-option-${key}`} accessibilityRole="radio" accessibilityState={{ checked: key === value }}
          disabled={!enabled} onPress={() => onChange(key)}>
          <Text>{name}</Text>
        </Pressable>
      ))}
    </View>
  );
}
