import { staleNativeReason } from '../scripts/native-stamp.mjs';

export default function assertFreshNativeAddon() {
  const reason = staleNativeReason();
  if (reason) throw new Error(`${reason}\nRun \`pnpm --filter @hyperlapse122/odd-realities-emulator build:native\` before the tests.`);
}
