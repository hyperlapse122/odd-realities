import type { EvenDiscoveryApi } from '@hyperlapse122/odd-realities-react-native/transport';
import type { BridgeProbe } from './probe';
import type { ConnectionSelection, UserTarget } from './target';

/** What the Connection screen and the app shell need from the platform. */
export interface ConnectionServices {
  load(): Promise<ConnectionSelection>;
  save(target: UserTarget): Promise<void>;
  readonly discovery: EvenDiscoveryApi;
  probe(url: string, token: string, signal: AbortSignal): Promise<BridgeProbe>;
}
