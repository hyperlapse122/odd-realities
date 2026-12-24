/** Only a hang takes this long: a test must not fail because the host is busy. */
const HANG_MS = 60_000;

/** Returns as soon as `predicate` holds. */
export async function waitFor(predicate: () => boolean, what = 'the condition'): Promise<void> {
  const deadline = Date.now() + HANG_MS;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
}
