import { createEvenDiscovery } from '@hyperlapse122/odd-realities-react-native/transport';
import type { ConnectionServices } from '../../src/connection/services';
import { HARDWARE_TARGET, type ConnectionSelection } from '../../src/connection/target';

/** Connection services for App tests whose session the test builds itself; nothing is saved or discovered. */
export function connectionStub(
  selection: ConnectionSelection = { locked: false, target: HARDWARE_TARGET },
): ConnectionServices {
  return {
    load: async () => selection,
    save: async () => {},
    discovery: createEvenDiscovery(null),
    probe: async () => ({ ok: false, message: 'no bridge in tests' }),
  };
}
