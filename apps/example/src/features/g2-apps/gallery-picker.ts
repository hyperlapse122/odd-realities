import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { launchImageLibraryAsync } from 'expo-image-picker';

import { decodeBase64 } from '@hyperlapse122/odd-realities-react-native/transport';
import { EVENHUB_IMAGE_MAX_HEIGHT, EVENHUB_IMAGE_MAX_WIDTH, type RawImageInput } from './png';

/**
 * Opens the system photo picker and returns the chosen image as a PNG that fits the lens, or null
 * when the user cancels. The OS decodes the source (JPEG, HEIC, WebP, PNG, GIF), as Kotlin's
 * `BitmapFactory.decodeStream` did, so the feature's PNG decoder only sees a small PNG.
 */
export async function pickGalleryImage(): Promise<RawImageInput | null> {
  const picked = await launchImageLibraryAsync({ mediaTypes: 'images', quality: 1 });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (asset === undefined) return null;
  const scale = Math.min(EVENHUB_IMAGE_MAX_WIDTH / asset.width, EVENHUB_IMAGE_MAX_HEIGHT / asset.height, 1);
  const context = ImageManipulator.manipulate(asset.uri);
  if (scale < 1) {
    context.resize({
      width: Math.max(1, Math.trunc(asset.width * scale)),
      height: Math.max(1, Math.trunc(asset.height * scale)),
    });
  }
  try {
    const image = await context.renderAsync();
    try {
      const saved = await image.saveAsync({ format: SaveFormat.PNG, base64: true });
      if (saved.base64 === undefined) throw new Error('image manipulator returned no PNG data');
      return { kind: 'png', bytes: decodeBase64(saved.base64) };
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
}
