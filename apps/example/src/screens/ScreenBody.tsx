import type { ReactNode } from 'react';
import { ScrollView } from 'react-native';

export type ScreenBodyProps = { id: string; title: string; children: ReactNode };

export function ScreenBody({ id, title, children }: ScreenBodyProps) {
  return (
    <ScrollView testID={`screen-${id}`} accessibilityLabel={`${title} screen`}
      contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center',
        paddingHorizontal: 24, paddingTop: 14, paddingBottom: 96, gap: 20 }}>
      {children}
    </ScrollView>
  );
}
