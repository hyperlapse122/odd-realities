import { decodeBase64 } from '@hyperlapse122/odd-realities-lynx/transport';
import type { RawImageInput } from './shared/src/features/g2-apps/png';

interface GalleryModule { pick(callback: (result: string) => void): void }

export function pickGalleryImage(): Promise<RawImageInput | null> {
  const gallery: GalleryModule | undefined = NativeModules.ExampleGallery;
  if (!gallery) return Promise.reject(new Error('Photo selection is unavailable in this host'));
  return new Promise((resolve, reject) => {
    gallery.pick(raw => {
      try {
        const result = JSON.parse(raw) as { png?: string | null; error?: string };
        if (result.error) return reject(new Error(result.error));
        if (!result.png) return resolve(null);
        resolve({ kind: 'png', bytes: decodeBase64(result.png) });
      } catch (error) { reject(error); }
    });
  });
}
