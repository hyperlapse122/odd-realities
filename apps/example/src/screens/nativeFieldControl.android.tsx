import type { TextInputProps } from '@expo/ui';
import { OutlinedTextField, Text } from '@expo/ui/jetpack-compose';
import { fillMaxWidth, semantics, testID as testIDModifier } from '@expo/ui/jetpack-compose/modifiers';

export function FieldControl({
  value, onChangeText, placeholder, accessibilityLabel, testID, editable, readOnly,
  autoFocus, keyboardType, inputMode, autoCapitalize, autoCorrect, multiline, numberOfLines,
  maxLength, secureTextEntry,
}: TextInputProps) {
  const keyboard = keyboardType ?? inputMode;
  const keyboardOptions: NonNullable<React.ComponentProps<typeof OutlinedTextField>['keyboardOptions']> = {
    capitalization: autoCapitalize,
    autoCorrectEnabled: autoCorrect,
    keyboardType:
      keyboard === 'numeric' || keyboard === 'decimal' || keyboard === 'decimal-pad' ? 'decimal' :
      keyboard === 'number-pad' ? 'number' :
      keyboard === 'email-address' || keyboard === 'email' ? 'email' :
      keyboard === 'phone-pad' || keyboard === 'tel' ? 'phone' :
      keyboard === 'url' ? 'uri' :
      secureTextEntry ? 'password' : 'text',
  };
  return (
    <OutlinedTextField
      value={value as React.ComponentProps<typeof OutlinedTextField>["value"]}
      onValueChange={onChangeText}
      readOnly={editable === undefined ? readOnly : !editable}
      autoFocus={autoFocus}
      singleLine={!multiline}
      minLines={multiline ? numberOfLines : undefined}
      maxLength={maxLength}
      visualTransformation={secureTextEntry ? 'password' : 'none'}
      keyboardOptions={keyboardOptions}
      modifiers={[
        fillMaxWidth(),
        ...(testID ? [testIDModifier(testID)] : []),
        ...(accessibilityLabel ? [semantics({ contentDescription: accessibilityLabel })] : []),
      ]}
    >
      {placeholder ? (
        <OutlinedTextField.Placeholder><Text>{placeholder}</Text></OutlinedTextField.Placeholder>
      ) : null}
    </OutlinedTextField>
  );
}
