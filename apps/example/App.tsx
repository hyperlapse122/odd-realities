import { ExpandSections } from './src/screens/ui';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { ConnectionChooser, SessionConnectionBar, SessionScreen } from './src/session-navigation';
import { SessionProvider } from './src/session-provider';
import { TABS, type TabId } from './src/tabs';

function HarnessNavigation() {
  const [active, setActive] = useState<TabId>('devices');
  const [connectionOpen, setConnectionOpen] = useState(false);

  return (
    <View>
      <SessionConnectionBar onPress={() => setConnectionOpen(true)} />
      {connectionOpen ? (
        <ConnectionChooser onClose={() => setConnectionOpen(false)} />
      ) : (
        <SessionScreen id={active} />
      )}
      {TABS.map(({ id, label }) => (
        <Pressable
          key={id}
          testID={`tab-${id}`}
          accessibilityRole="button"
          accessibilityLabel={`${label} tab`}
          accessibilityState={{ selected: !connectionOpen && active === id }}
          onPress={() => {
            setConnectionOpen(false);
            setActive(id);
          }}
        >
          <Text>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export default function App() {
  return (
    <SessionProvider>
      <ExpandSections.Provider value><HarnessNavigation /></ExpandSections.Provider>
    </SessionProvider>
  );
}
