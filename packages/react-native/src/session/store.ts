export type Listener = () => void;

/**
 * Synchronous immutable snapshot publisher compatible with React's
 * useSyncExternalStore(subscribe, getSnapshot) contract.
 */
export class SessionStore<S> {
  private snapshot: S;
  private readonly listeners = new Set<Listener>();

  constructor(initialSnapshot: S) {
    this.snapshot = initialSnapshot;
  }

  getSnapshot = (): S => this.snapshot;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  publish(next: S): void {
    if (Object.is(next, this.snapshot)) return;
    this.snapshot = next;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

export function freezeSnapshot<S>(value: S): S {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) freezeSnapshot(item);
    return Object.freeze(value);
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  for (const item of Object.values(value)) freezeSnapshot(item);
  return Object.freeze(value);
}
