import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { RawImageInput } from '../../src/features/g2-apps/png';

/** Stands in for the native photo picker: the "user" picks the photo the matrix seeds on devices. */
export const PICKED_WIDTH = 480;
export const PICKED_HEIGHT = 120;

const fixture = join(dirname(fileURLToPath(import.meta.url)), '../../e2e/fixtures/gallery-pick.png');

export async function pickGalleryImage(): Promise<RawImageInput | null> {
  return { kind: 'png', bytes: new Uint8Array(readFileSync(fixture)) };
}
