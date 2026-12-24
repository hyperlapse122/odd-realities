import { describe, expect, it } from 'vitest';
import {
  featureState,
  withFeatureState,
  createInitialSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';

describe('feature ownership contracts', () => {
  it('publishes one immutable feature slot without replacing the others', () => {
    const initial = withFeatureState(createInitialSnapshot(), 'health-firmware', { hr: 80 });
    const next = withFeatureState(initial, 'ai', { started: true });
    expect(initial).not.toBe(next);
    expect(initial.features).not.toBe(next.features);
    expect(featureState<{ started: boolean }>(next, 'ai')).toEqual({ started: true });
    expect(featureState<{ hr: number }>(next, 'health-firmware')).toEqual({ hr: 80 });
  });

  it('distinguishes absent features instead of inventing successful initial state', () => {
    expect(featureState(createInitialSnapshot(), 'g2-apps')).toBeNull();
  });
});
