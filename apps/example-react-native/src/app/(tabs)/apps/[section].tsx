import { Redirect, Stack, useLocalSearchParams } from 'expo-router';

import { FeatureRoute } from '../../../feature-route';
import { G2_APPS_SECTIONS } from '../../../features/g2-apps/types';
import { AppSection } from '../../../screens/AppsScreen';

export default function AppRoute() {
  const { section } = useLocalSearchParams<{ section: string }>();
  const app = G2_APPS_SECTIONS.find((item) => item.id === section);
  if (!app) return <Redirect href="/apps" />;
  return (
    <AppSection.Provider value={app.id}>
      <Stack.Screen options={{ title: app.label }} />
      <FeatureRoute id="apps" headerShown />
    </AppSection.Provider>
  );
}
