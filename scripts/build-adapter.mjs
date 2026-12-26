import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

// Compile the same transport and session into each independently installable archive.
const source = mkdtempSync('.adapter-');
try {
  cpSync('../shared', source, { recursive: true });
  cpSync('src', source, { recursive: true });
  writeFileSync(source + '/tsconfig.json', JSON.stringify({
    extends: '../tsconfig.json',
    compilerOptions: { noEmit: false, rootDir: '.', outDir: '../dist' },
    include: ['**/*.ts'],
  }));
  rmSync('dist', { recursive: true, force: true });
  execFileSync('tsc', ['-p', source], { stdio: 'inherit' });
} finally {
  rmSync(source, { recursive: true, force: true });
}
