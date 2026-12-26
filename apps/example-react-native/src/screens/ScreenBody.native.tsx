import { Column, Host, RNHostView, ScrollView } from '@expo/ui';
import { Children } from 'react';
import { View } from 'react-native';

import { screenModifiers } from './nativeModifiers';
import type { ScreenBodyProps } from './ScreenBody';

export function ScreenBody({ id, title, children }: ScreenBodyProps) {
  return (
    <Host style={{ flex: 1 }}>
      <ScrollView testID={`screen-${id}`} modifiers={screenModifiers(`${title} screen`)}
        style={{ paddingHorizontal: 24, paddingTop: 14, paddingBottom: 96 }}>
        <Column spacing={20} style={{ width: '100%' }}>
          {Children.map(children, child => child == null ? null : (
            <RNHostView matchContents={{ vertical: true }} style={{ width: '100%' }}>
              <View collapsable={false} style={{ width: '100%', maxWidth: 760, alignSelf: 'center' }}>
                {child}
              </View>
            </RNHostView>
          ))}
        </Column>
      </ScrollView>
    </Host>
  );
}
