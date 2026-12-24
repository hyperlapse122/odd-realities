import type { DiscoveredService, DiscoveryEvent } from '@hyperlapse122/odd-realities-react-native/transport';

/** DNS-SD service type the emulator bridge advertises (domain `local.`). */
export const EMULATOR_SERVICE_TYPE = '_even-emu._tcp';

/** An advertised bridge whose TXT record matches contract version 1. */
export interface DiscoveredEmulator {
  readonly id: string;
  readonly url: string;
}

export interface DiscoveryState {
  readonly emulators: readonly DiscoveredEmulator[];
  readonly error: string | null;
}

export const INITIAL_DISCOVERY: DiscoveryState = { emulators: [], error: null };

/** Brackets an IPv6 host and percent-encodes its `%scope` zone (RFC 6874), which a link-local address needs. */
function urlHost(host: string): string {
  const bare = host.replace(/\.$/, '');
  return bare.includes(':') ? `[${bare.replaceAll('%', '%25')}]` : bare;
}

/** Reads TXT `v=1`, `path`, `backend`, `fw`; any other version or value is not this contract. */
export function emulatorFromService(service: DiscoveredService): DiscoveredEmulator | null {
  const { txt } = service;
  if (txt.v !== '1') return null;
  if (txt.backend !== 'renode' || txt.fw !== '1') return null;
  if (!/^(?:[a-zA-Z0-9._-]+|[a-fA-F0-9.:]+:[a-fA-F0-9.:]*(?:%[a-zA-Z0-9._-]+)?)$/.test(service.host)) return null;
  const path = txt.path ?? '/';
  if (!path.startsWith('/')) return null;
  return {
    id: service.id,
    url: `ws://${urlHost(service.host)}:${service.port}${path}`,
  };
}

export function reduceDiscovery(state: DiscoveryState, event: DiscoveryEvent): DiscoveryState {
  switch (event.type) {
    case 'found': {
      // A re-resolved instance keeps its row, so the list does not reorder under the user's finger.
      const emulator = emulatorFromService(event.service);
      const { id } = event.service;
      const known = state.emulators.some((entry) => entry.id === id);
      const emulators =
        emulator === null
          ? state.emulators.filter((entry) => entry.id !== id)
          : known
            ? state.emulators.map((entry) => (entry.id === id ? emulator : entry))
            : [...state.emulators, emulator];
      return { emulators, error: null };
    }
    case 'lost':
      return { ...state, emulators: state.emulators.filter((entry) => entry.id !== event.id) };
    case 'ready':
      return { ...state, error: null };
    case 'error':
      return { ...state, error: event.message };
  }
}
