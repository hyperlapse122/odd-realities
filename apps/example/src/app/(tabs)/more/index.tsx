import { useRouter } from 'expo-router';

import { DestinationGroup, DestinationPage } from '../../../screens/DestinationPage';
import { TaskRow } from '../../../screens/ui';
import { SessionConnectionBar } from '../../../session-navigation';
import { MORE_SCREENS } from '../../../tabs';

const symbols = {
  devices: 'eyeglasses', status: 'battery.75', settings: 'gearshape',
  tools: 'wrench.and.screwdriver', console: 'terminal', diagnostics: 'waveform', info: 'info.circle',
} as const;

export default function GearRoute() {
  const router = useRouter();
  return (
    <DestinationPage id="more" title="Gear" top>
      <SessionConnectionBar onPress={() => router.push('/connection')} />
      <DestinationGroup title="Manage devices">
        {MORE_SCREENS.slice(0, 3).map(({ id, label, detail, href }) => (
          <TaskRow key={id} symbol={symbols[id]} testID={`tab-${id}`} label={`${label} tab`} text={label} detail={detail}
            onPress={() => router.push(href)} />
        ))}
      </DestinationGroup>
      <DestinationGroup title="Send and troubleshoot">
        {MORE_SCREENS.slice(3).map(({ id, label, detail, href }) => (
          <TaskRow key={id} symbol={symbols[id]} testID={`tab-${id}`} label={`${label} tab`} text={label} detail={detail}
            onPress={() => router.push(href)} />
        ))}
      </DestinationGroup>
    </DestinationPage>
  );
}
