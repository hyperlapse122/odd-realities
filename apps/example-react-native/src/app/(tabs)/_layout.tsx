import { NativeTabs } from 'expo-router/native-tabs';

import { PRIMARY_TABS } from '../../tabs';

export default function TabLayout() {
  return (
    <NativeTabs sidebarAdaptable labelVisibilityMode="labeled">
      {PRIMARY_TABS.map(({ name, id, label, sf, md }) => (
        <NativeTabs.Trigger key={name} name={name} testID={`tab-${id}`} accessibilityLabel={`${label} tab`}>
          <NativeTabs.Trigger.Label>{label}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon sf={sf} md={md} />
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
