/**
 * The BLE stack is process-wide: react-native-ble-plx hands every BleManager one shared native
 * instance, and destroying a manager destroys that instance. A new session may only start once
 * the previous session has finished disposing, or the old dispose tears down the new session's BLE.
 */
let previousDisposal: Promise<void> = Promise.resolve();

/** A dispose that never settles must not block every later session; past this bound the next one starts. */
export const DISPOSE_WAIT_LIMIT_MS = 10_000;

function settledWithin(work: Promise<void>, limitMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, limitMs);
    void work.catch(() => {}).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Creates a session once every earlier one has disposed; the returned close disposes it. */
export function openAfterPreviousDisposal<S extends { dispose(): Promise<void> }>(
  create: () => S,
  onChange: (session: S | null) => void,
): () => void {
  let closed = false;
  let session: S | null = null;
  void previousDisposal.then(() => {
    if (closed) return;
    session = create();
    onChange(session);
  });
  return () => {
    closed = true;
    onChange(null);
    if (session !== null) previousDisposal = settledWithin(session.dispose(), DISPOSE_WAIT_LIMIT_MS);
  };
}
