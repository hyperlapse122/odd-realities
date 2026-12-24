import { Button, Column, TextInput, type TextInputProps, type TextInputRef } from '@expo/ui';
import { useRef, useState } from 'react';

export function FieldControl(props: TextInputProps) {
  const input = useRef<TextInputRef>(null);
  const [focused, setFocused] = useState(false);
  return (
    <Column alignment="end" style={{ width: '100%' }}>
      {focused && (
        <Button testID="dismiss-field-keyboard" label="Done" onPress={() => input.current?.blur()} />
      )}
      <TextInput {...props} ref={input} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
    </Column>
  );
}
