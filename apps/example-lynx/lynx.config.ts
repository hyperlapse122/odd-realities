declare const process: { env: Record<string, string | undefined> };
import { defineConfig } from '@lynx-js/rspeedy';
import { pluginReactLynx } from '@lynx-js/react-rsbuild-plugin';

export default defineConfig({
  output: { distPath: { root: process.env.MATRIX_MOUNTED === 'lynx' ? 'dist-matrix' : 'dist' } },
  source: { entry: process.env.MATRIX_MOUNTED === 'lynx' ? './src/shared/index.tsx' : './src/index.tsx' },
  plugins: [pluginReactLynx({ engineVersion: '4.3', optimizeBundleSize: true })],
});
