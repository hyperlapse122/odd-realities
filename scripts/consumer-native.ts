
import { registerRootComponent } from 'expo';
import { requireNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

registerRootComponent(() => null);
async function smoke() {
  const discovery = requireNativeModule<{stop(): Promise<void>}>('EvenDiscovery');
  await discovery.stop();
  if (Platform.OS === 'android') {
    const bond = requireNativeModule<{bondState(address: string): Promise<{reason: string}>}>('EvenBond');
    const result = await bond.bondState('invalid');
    if (!result.reason) throw new Error('Missing bond status');
  }
  const session = new CompanionSession({transport: createBlePlxTransport()});
  if (session.getSnapshot().backend !== 'hardware') throw new Error('BLE transport unavailable');
  let updates = 0;
  const unsubscribe = session.subscribe(() => { updates++; });
  await session.refreshBluetoothAccess();
  const access = session.getSnapshot().bluetooth;
  if (!updates || !['ready', 'blocked'].includes(access.status)) throw new Error('No Bluetooth result');
  console.info('ODD_BLUETOOTH', access.status, access.status === 'blocked' ? access.code : '');
  unsubscribe();
  const beforeDispose = updates;
  await session.dispose();
  if (updates !== beforeDispose || !session.getSnapshot().disposed) throw new Error('Session teardown failed');
  console.info('ODD_CONSUMER_NATIVE_OK');
}
smoke().catch(error => console.error('ODD_CONSUMER_NATIVE_FAIL', error));
