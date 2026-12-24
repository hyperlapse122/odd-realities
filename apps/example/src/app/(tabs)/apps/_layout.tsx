import { Stack } from 'expo-router';

export const unstable_settings = { initialRouteName: 'index' };

export default function AppsLayout() {
  return (
    <Stack>
      <Stack.Screen name="index" options={{ title: 'Library', headerShown: false }} />
    </Stack>
  );
}
