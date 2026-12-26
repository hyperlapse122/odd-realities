import { SafeAreaView } from 'react-native-safe-area-context';

import { SessionScreen } from './session-navigation';
import type { TabId } from './tabs';

export function FeatureRoute({ id, headerShown = false }: { readonly id: TabId; readonly headerShown?: boolean }) {
  return (
    <SafeAreaView
      edges={headerShown ? ['left', 'right'] : ['top', 'left', 'right']}
      style={{ flex: 1 }}
    >
      <SessionScreen id={id} />
    </SafeAreaView>
  );
}
