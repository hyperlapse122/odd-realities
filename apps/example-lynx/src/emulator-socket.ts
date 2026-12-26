import type { EmulatorGattWebSocket } from '@hyperlapse122/odd-realities-lynx/emulator';

interface SocketModule {
  connect(url: string, ready: (status: string) => void): void;
  receive(callback: (text: string) => void): void;
  send(text: string): void;
  close(): void;
}

export function emulatorSocket(url: string): EmulatorGattWebSocket {
  const host: SocketModule = NativeModules.ExampleSocket;
  let state = 0;
  const socket: EmulatorGattWebSocket = {
    get readyState() { return state; },
    onopen: null, onmessage: null, onclose: null, onerror: null,
    send(text) {
      if (state !== 1) throw new Error('Emulator socket is closed');
      host.send(text);
    },
    close() {
      if (state === 3) return;
      state = 3;
      host.close();
    },
  };
  function failed() {
    if (state === 3) return;
    socket.close();
    socket.onclose?.({ code: 1006, reason: 'Emulator unavailable' } as never);
  }
  function receive() {
    if (state !== 1) return;
    host.receive(text => {
      if (state !== 1) return;
      if (!text) return failed();
      socket.onmessage?.({ data: text } as never);
      Promise.resolve().then(receive);
    });
  }
  host.connect(url, status => {
    if (state !== 0) return;
    if (status !== 'open') return failed();
    state = 1;
    socket.onopen?.({} as never);
    receive();
  });
  return socket;
}
