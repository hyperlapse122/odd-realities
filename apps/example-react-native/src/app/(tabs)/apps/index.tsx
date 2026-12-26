import { useRouter } from 'expo-router';

import { shelves } from '../../../screens/library-specs';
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
