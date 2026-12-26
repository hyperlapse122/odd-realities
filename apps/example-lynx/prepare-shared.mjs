import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

// Compile the same feature owners and screens with ReactLynx and the public Lynx SDK.
const root = resolve('../example-react-native');
const output = resolve('src/shared');
const visited = new Set();
rmSync(output, { recursive: true, force: true });
function include(name) {
  const file = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(ext => name + ext)
    .find(candidate => /\.tsx?$/.test(candidate) && existsSync(join(root, candidate)));
  if (!file || file.startsWith('..')) throw new Error('Unresolved shared module: ' + name);
  if (visited.has(file)) return;
  visited.add(file);
  const destination = join(output, file);
  const local = target => relative(dirname(destination), resolve('src', target));
  let source = readFileSync(join(root, file), 'utf8');
  const imports = ts.preProcessFile(source).importedFiles;
  for (const { fileName: spec, pos, end } of imports.reverse()) {
    let replacement = spec;
    if (spec === 'react') replacement = '@lynx-js/react';
    else if (spec === 'react-native') replacement = local('primitives');
    else if (spec.endsWith('/gallery-picker')) replacement = local('gallery');
    else if (spec.startsWith('@hyperlapse122/odd-realities-react-native')) replacement = spec.replace('react-native', 'lynx');
    else if (spec.startsWith('.')) include(join(dirname(file), spec));
    else if (!['fflate', '@hyperlapse122/odd-realities-protocol', '@hyperlapse122/odd-realities-protocol/transport'].includes(spec))
      throw new Error('Bind this platform dependency before sharing ' + file + ': ' + spec);
    if (replacement !== spec) source = source.slice(0, pos + 1) + replacement + source.slice(end + 1);
  }
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, source);
}
for (const entry of ['src/features/even-ai/host-providers', 'src/screens/library-specs', 'src/screens/task-specs', 'src/screens/ConnectionScreen', 'src/app-session', 'src/screen-content', 'src/firmware/service', 'src/firmware/specs', 'src/firmware/zip', 'src/storage/document-storage']) include(entry);
console.log('Shared ' + visited.size + ' feature, screen and session modules');
writeFileSync(join(output, 'inference.ts'), 'export const hostInference = ' + (process.env.EVEN_LOCAL_INFERENCE === 'host') + ';\n');
