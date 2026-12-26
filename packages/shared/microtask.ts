// PrimJS may lack queueMicrotask. Read the host function at dispatch time.
export function scheduleMicrotask(callback: () => void): void {
  if (typeof queueMicrotask === 'function') queueMicrotask(callback);
  else void Promise.resolve().then(callback);
}
