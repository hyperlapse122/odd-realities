import { Stack } from 'expo-router';

import { MORE_SCREENS } from '../../../tabs';

export const unstable_settings = { initialRouteName: 'index' };

export default function MoreLayout() {
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: 'Gear', headerShown: false }} />
      {MORE_SCREENS.map(({ id, label }) => (
        <Stack.Screen key={id} name={id} options={{ title: label, headerTitle: '' }} />
      ))}
    </Stack>
  );
}
