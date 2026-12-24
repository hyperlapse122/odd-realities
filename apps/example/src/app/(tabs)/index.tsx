import { useRouter } from 'expo-router';

import { DestinationColumns, DestinationGroup, DestinationPage } from '../../screens/DestinationPage';
import { TaskRow } from '../../screens/ui';
import { SessionConnectionBar, SessionGearShortcut } from '../../session-navigation';

export default function HomeRoute() {
  const router = useRouter();

  return (
    <DestinationPage id="home" title="My glasses" top>
      <SessionConnectionBar onPress={() => router.push('/connection')} />
      <DestinationColumns>
        <DestinationGroup title="Devices">
          <SessionGearShortcut
            onPress={() => router.push('/more/devices', { withAnchor: true })} />
          <TaskRow testID="home-status" text="Device status" symbol="battery.75" detail="Battery, firmware and links"
            onPress={() => router.push('/more/status', { withAnchor: true })} />
          <TaskRow testID="home-display" text="Adjust brightness" symbol="sun.max"
            onPress={() => router.push({ pathname: '/more/[area]/[task]', params: { area: 'settings', task: 'brightness' } }, { withAnchor: true })} />
        </DestinationGroup>
        <DestinationGroup title="Voice and notes">
          <TaskRow testID="home-talk" text="Ask Even" symbol="waveform"
            onPress={() => router.push('/ai')} />
          <TaskRow testID="home-transcribe" text="Transcribe speech" symbol="mic"
            onPress={() => router.push({ pathname: '/apps/[section]', params: { section: 'transcribe' } }, { withAnchor: true })} />
          <TaskRow testID="home-conversate" text="Summarize a conversation" symbol="text.bubble"
            onPress={() => router.push({ pathname: '/apps/[section]', params: { section: 'conversate' } }, { withAnchor: true })} />
          <TaskRow testID="home-note" text="Write a note" symbol="square.and.pencil"
            onPress={() => router.push({ pathname: '/apps/[section]', params: { section: 'note' } }, { withAnchor: true })} />
          <TaskRow testID="home-translate" text="Translate" symbol="globe"
            onPress={() => router.push({ pathname: '/apps/[section]', params: { section: 'translate' } }, { withAnchor: true })} />
        </DestinationGroup>
        <DestinationGroup title="Send to your lenses">
          <TaskRow testID="home-image-hub" text="Image" symbol="photo"
            onPress={() => router.push({ pathname: '/apps/[section]', params: { section: 'image-hub' } }, { withAnchor: true })} />
          <TaskRow testID="home-notify" text="Notification" symbol="bell"
            onPress={() => router.push({ pathname: '/more/[area]/[task]', params: { area: 'tools', task: 'notifications' } }, { withAnchor: true })} />
          <TaskRow testID="home-send" text="Text" symbol="text.alignleft"
            onPress={() => router.push({ pathname: '/more/[area]/[task]', params: { area: 'tools', task: 'send-text' } }, { withAnchor: true })} />
        </DestinationGroup>
      </DestinationColumns>
    </DestinationPage>
  );
}
