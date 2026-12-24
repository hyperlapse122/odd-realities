import { Redirect, Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { FeatureRoute } from '../../../../feature-route';
import { sectionId, tasks } from '../../../../screens/task-pages';
import { ActionButton, ActiveTask } from '../../../../screens/ui';

export default function TaskRoute() {
  const { area, task } = useLocalSearchParams<{ area: string; task: string }>();
  const router = useRouter();
  if (area !== 'tools' && area !== 'settings') return <Redirect href="/more" />;
  const entries: readonly (readonly [string, string])[] = tasks[area].flatMap<readonly [string, string]>(([, items]) => items);
  const entry = entries.find(([id]) => id === task);
  if (!entry) return <Redirect href={area === 'tools' ? '/more/tools' : '/more/settings'} />;
  const parent = area === 'tools' ? 'Tools' : 'Settings';
  return (
    <ActiveTask.Provider value={sectionId(area, task)}>
      <Stack.Screen options={{
        title: entry[1],
        headerBackVisible: false,
        headerLeft: () => (
          <ActionButton testID="task-back" text={parent}
            onPress={() => router.dismissTo(area === 'tools' ? '/more/tools' : '/more/settings')} />
        ),
      }} />
      <FeatureRoute id={area} headerShown />
    </ActiveTask.Provider>
  );
}
