import { useRouter } from 'expo-router';

import { DestinationColumns, DestinationGroup, DestinationPage } from './DestinationPage';
import { TaskRow } from './ui';

import { sectionId, tasks, type TaskArea } from './task-specs';
export { sectionId, tasks, type TaskArea } from './task-specs';

export function TaskMenu({ area }: { area: TaskArea }) {
  const router = useRouter();
  return (
    <DestinationPage id={area} title={area === 'tools' ? 'Tools' : 'Settings'}>
      <DestinationColumns>
        {tasks[area].map(([heading, items]) => (
          <DestinationGroup title={heading} key={heading}>
            {items.map(([task, title]) => (
              <TaskRow key={task} testID={`${sectionId(area, task)}-toggle`} text={title}
                onPress={() => router.push({ pathname: '/more/[area]/[task]', params: { area, task } })} />
            ))}
          </DestinationGroup>
        ))}
      </DestinationColumns>
    </DestinationPage>
  );
}
