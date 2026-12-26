import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { Platform, StatusBar, useColorScheme } from 'react-native';

import { SessionProvider } from '../session-provider';

export const unstable_settings = { initialRouteName: '(tabs)' };

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      {Platform.OS === 'android' && (
        <StatusBar barStyle={colorScheme === 'dark' ? 'light-content' : 'dark-content'} />
      )}
      <SessionProvider>
        <Stack>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="connection" options={{ title: 'Connection', headerBackButtonDisplayMode: 'minimal' }} />
        </Stack>
      </SessionProvider>
    </ThemeProvider>
  );
}
