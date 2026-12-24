import { useRouter } from 'expo-router';

import type { G2AppsSectionId } from '../../../features/g2-apps/types';
import { DestinationColumns, DestinationGroup, DestinationPage } from '../../../screens/DestinationPage';
import { TaskRow } from '../../../screens/ui';

const symbols = {
  'note': 'square.and.pencil',
  'transcribe': 'mic',
  'conversate': 'text.bubble',
  'translate': 'globe',
  'teleprompt': 'text.alignleft',
  'navigation': 'location',
  'quicklist': 'checklist',
  'dashboard': 'rectangle.grid.2x2',
  'image-hub': 'photo',
  'terminal': 'terminal',
  'health-device': 'heart',
  'firmware': 'arrow.down.circle',
} as const;

const shelves = [
  { title: 'Capture a conversation', entries: [
    ['transcribe', 'Transcribe speech'],
    ['conversate', 'Conversation summary'],
    ['translate', 'Translate'],
  ] },
  { title: 'Read on your lenses', entries: [
    ['note', 'Write a note'],
    ['teleprompt', 'Read a script'],
    ['navigation', 'Follow directions'],
    ['quicklist', 'Quick list'],
    ['dashboard', 'Dashboard'],
    ['image-hub', 'Send an image'],
  ] },
  { title: 'Developer tools', entries: [
    ['terminal', 'Terminal'],
  ] },
  { title: 'Health and updates', entries: [
    ['health-device', 'Read ring health data'],
    ['firmware', 'Update device firmware'],
  ] },
] as const satisfies readonly { title: string; entries: readonly (readonly [G2AppsSectionId, string])[] }[];

export default function LibraryRoute() {
  const router = useRouter();
  return (
    <DestinationPage id="apps" title="Library" top>
      <DestinationColumns>
        {shelves.map(({ title, entries }) => (
          <DestinationGroup key={title} title={title}>
            {entries.map(([section, text]) => (
              <TaskRow key={section} symbol={symbols[section]} testID={`apps-section-tab-${section}`} text={text}
                onPress={() => router.push({ pathname: '/apps/[section]', params: { section } })} />
            ))}
          </DestinationGroup>
        ))}
      </DestinationColumns>
    </DestinationPage>
  );
}
