import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ConnectionChooser } from '../session-navigation';

export default function ConnectionRoute() {
  const router = useRouter();
  return (
    <SafeAreaView edges={['left', 'right']} style={{ flex: 1 }}>
      <ConnectionChooser onClose={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
    </SafeAreaView>
  );
}
