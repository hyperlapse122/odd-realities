import { arch, platform, report } from 'node:process';

export function prebuiltTarget() {
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (platform === 'linux' && arch === 'x64') {
    const { header } = report.getReport() as { header: { glibcVersionRuntime?: string } };
    if (header.glibcVersionRuntime) return 'linux-x64-gnu';
  }
}
