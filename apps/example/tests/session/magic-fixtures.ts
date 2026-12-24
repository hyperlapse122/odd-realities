import type { G2Link } from '@hyperlapse122/odd-realities-react-native/session';
import type { Outcome } from '@hyperlapse122/odd-realities-react-native/transport';

/** Reserves all 255 request magics until the returned release runs. */
export function holdEveryMagic(link: G2Link): () => Promise<void> {
  const releases: Array<() => void> = [];
  const settled = Array.from({ length: 255 }, () => link.withMagic((magic) =>
    new Promise<Outcome<number>>((resolve) => {
      releases.push(() => resolve({ ok: true, value: magic }));
    })));
  return async () => {
    for (const release of releases) release();
    await Promise.all(settled);
  };
}

/** Draws enough fire-and-forget magics to wrap the counter twice. */
export function drawAcrossWraparound(link: G2Link): number[] {
  return Array.from({ length: 600 }, () => link.fireAndForgetMagic());
}
