import {
  BlePlxTransport, createEvenBond, okOutcome, failOutcome, waitForIosBlePermission,
  type BleManagerLike, type BlePlxTransportConfig, type BlePlxOs,
  type BleScanDeviceLike, type BleCharacteristicLike,
} from './transport.js';

export { BLE_PLX_UUIDS } from './transport.js';
export type * from './types.js';
export type { BlePlxTransportConfig };

export interface OddBleModule {
  call(method: string, args: string, callback: (reply: string) => void): void;
}

type Event =
  | { type: 'state'; value: string }
  | { type: 'scan' | 'disconnect'; id?: string; value: BleScanDeviceLike; error?: string }
  | { type: 'notification'; id: string; value: BleCharacteristicLike; error?: string };

function bridge(native: OddBleModule) {
  return function call<T>(method: string, ...args: unknown[]): Promise<T> {
    return new Promise((resolve, reject) => {
      native.call(method, JSON.stringify(args), reply => {
        try {
          const result = JSON.parse(reply);
          if (result.error) reject(new Error(result.error));
          else resolve(result.value);
        } catch (error) {
          reject(error);
        }
      });
    });
  };
}

function createManager(call: ReturnType<typeof bridge>, os: BlePlxOs): BleManagerLike {
  const listeners = new Set<(event: Event) => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling = false;
  let closed = false;
  let scan: ReturnType<typeof subscribe> | undefined;

  async function poll() {
    if (closed || polling || !listeners.size) return;
    polling = true;
    try {
      const events = await call<Event[]>('poll');
      for (const event of events) {
        for (const listener of [...listeners]) listener(event);
      }
    } catch (error) {
      const message = String(error);
      for (const listener of [...listeners]) {
        listener({ type: 'scan', error: message, value: { id: '' } });
      }
    } finally {
      polling = false;
      if (!closed && listeners.size) timer = setTimeout(poll, 32);
    }
  }

  function subscribe(listener: (event: Event) => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      clearTimeout(timer);
      void poll();
    }
    return { remove() { listeners.delete(listener); } };
  }

  return {
    state: () => call('state'),
    onStateChange(listener, emit) {
      const sub = subscribe(event => {
        if (event.type === 'state') listener(event.value);
      });
      if (emit) void call<string>('state').then(listener, () => listener('Unknown'));
      return sub;
    },
    async startDeviceScan(services, options, listener) {
      scan?.remove();
      scan = subscribe(event => {
        if (event.type === 'scan') listener(event.error ? new Error(event.error) : null, event.value);
      });
      await call('startDeviceScan', services, options);
    },
    async stopDeviceScan() {
      scan?.remove();
      await call('stopDeviceScan');
    },
    onDeviceDisconnected(id, listener) {
      return subscribe(event => {
        if (event.type === 'disconnect' && (event.id ?? event.value?.id) === id)
          listener(event.error ? new Error(event.error) : null, event.value);
      });
    },
    monitorCharacteristicForDevice(id, service, uuid, listener, transaction) {
      const sub = subscribe(event => {
        if (event.type === 'notification' && event.id === id &&
            event.value.uuid.toLowerCase() === uuid.toLowerCase())
          listener(event.error ? new Error(event.error) : null, event.value);
      });
      void call('monitorCharacteristicForDevice', id, service, uuid, transaction)
        .catch(error => listener(error, null));
      return { remove() {
        sub.remove();
        void call('unmonitor', id, service, uuid).catch(() => {});
      } };
    },
    connectToDevice: (...args) => call('connectToDevice', ...args),
    cancelDeviceConnection: (...args) => call('cancelDeviceConnection', ...args),
    discoverAllServicesAndCharacteristicsForDevice: (...args) =>
      call('discoverAllServicesAndCharacteristicsForDevice', ...args),
    servicesForDevice: (...args) => call('servicesForDevice', ...args),
    characteristicsForDevice: (...args) => call('characteristicsForDevice', ...args),
    writeCharacteristicWithResponseForDevice: (...args) =>
      call('writeCharacteristicWithResponseForDevice', ...args),
    writeCharacteristicWithoutResponseForDevice: (...args) =>
      call('writeCharacteristicWithoutResponseForDevice', ...args),
    readCharacteristicForDevice: (...args) => call('readCharacteristicForDevice', ...args),
    requestMTUForDevice: (...args) => call('requestMTUForDevice', ...args),
    ...(os === "ios" ? { cancelTransaction: (id: string) => call<void>("cancelTransaction", id) } : {}),
    async destroy() {
      closed = true;
      listeners.clear();
      clearTimeout(timer);
      await call('destroy');
    },
  };
}

export async function createLynxTransport(
  native: OddBleModule,
  config: Partial<BlePlxTransportConfig> = {},
): Promise<BlePlxTransport> {
  if (!native?.call) throw new Error('Register OddBle in the Lynx host before creating a transport');
  const call = bridge(native);
  const { os, androidApiLevel } = await call<{ os: BlePlxOs; androidApiLevel: number | null }>('info');
  if (os !== 'android' && os !== 'ios') throw new Error('Unsupported OddBle platform');
  const bond = createEvenBond(os === 'android' ? {
    bondState: id => call('bondState', id),
    ensureBond: (id, timeout) => call('ensureBond', id, timeout),
    unbond: id => call('unbond', id),
  } : null, os);
  return new BlePlxTransport({
    manager: createManager(call, os), config,
    platform: {
      os, androidApiLevel, bond,
      async requestPermissions(manager, context) {
        if (os === "ios") return waitForIosBlePermission(manager, context.signal, context.timeoutMs);
        return await call<boolean>('requestPermissions')
          ? okOutcome(undefined)
          : failOutcome('permission_denied', 'Bluetooth permission denied', true);
      },
    },
  });
}
