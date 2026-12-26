import { Children, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

import { SafeAreaView } from 'react-native-safe-area-context';

import { ScreenBody } from './ScreenBody';
import { NativeText } from './ui';

export function DestinationPage({ id, title, children, top = false }: {
  id: string;
  title: string;
  children: ReactNode;
  top?: boolean;
}) {
  return (
    <SafeAreaView edges={top ? ['top', 'left', 'right'] : ['left', 'right']} style={styles.screen}>
      <ScreenBody id={id} title={title}>
        <NativeText testID={`screen-title-${id}`} accessibilityRole="header" style={styles.title}>
          {title}
        </NativeText>
        {children}
      </ScreenBody>
    </SafeAreaView>
  );
}

export function DestinationGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.group}>
      <NativeText style={styles.heading} accessibilityRole="header">{title}</NativeText>
      {children}
    </View>
  );
}

export function DestinationColumns({ children }: { children: ReactNode }) {
  return (
    <View style={styles.columns}>
      {Children.map(children, (child) => <View style={styles.column}>{child}</View>)}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: 24 },
  column: { flexGrow: 1, flexBasis: 280, minWidth: 0 },
  group: { gap: 12, flexGrow: 1, minWidth: 0 },
  title: { fontSize: 38, fontWeight: '700', letterSpacing: -1 },
  heading: { fontSize: 20, fontWeight: '600' },
});
