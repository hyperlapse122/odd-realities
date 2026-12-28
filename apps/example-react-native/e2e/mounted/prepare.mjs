import { cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const app = fileURLToPath(new URL('../../', import.meta.url));
const root = resolve(app, 'matrix-src');
rmSync(root, { recursive: true, force: true });
cpSync(resolve(app, 'src'), root, {recursive:true});
const read = file => readFileSync(file, 'utf8');
const write = (file, text) => writeFileSync(resolve(root, file), text);
const driver = read(resolve(app,'e2e/mounted/driver.jsx'));
const patch = (file, fn) => write(file, fn(read(resolve(root,file))));
patch('screens/ui.tsx', s => s.replaceAll("'./nativeControls'", "'./matrix'").replace('StyleSheet, View', 'StyleSheet').replace('import { NativeButton', 'import { View, NativeButton'));
patch('screens/OptionField.tsx', s => s.replace('Pressable, Text, View','Text, View').replace('export type OptionProps', "import { NativeButton } from './matrix';\nexport type OptionProps").replace('<Pressable key={key}', '<NativeButton text={name} key={key}').replace(/>\s*<Text>\{name\}<\/Text>\s*<\/Pressable>/, '/>'));
rmSync(resolve(root,'screens/OptionField.native.tsx'));
write('screens/matrix-platform.js', `
import {createAppSession} from '../runtime';
export const openSession = config => createAppSession({kind:'emulator', ...config, source:'build', label:'Android matrix'});
export async function request(path, body) {
  const res = await fetch('http://127.0.0.1:48271/' + path, body ? {method:'POST', body:JSON.stringify(body)} : {});
  return res.json();
}`);
write('matrix-entry.js', "import { registerRootComponent } from 'expo'; import { Matrix } from './screens/matrix'; registerRootComponent(Matrix);\n");
for (const file of ['AIScreen', 'ToolsScreen']) {
  patch('screens/' + file + '.tsx', s => "import { View } from './matrix';\n" + s.replace('Platform, View', 'Platform'));
}
write('screens/matrix.jsx', driver + `
function measureTarget(node, element) {
  return <Container collapsable={false} style={{alignSelf:'flex-start'}} ref={view => { node.view = view; }}>{element}</Container>;
}
function bounds(node) {
  return new Promise(resolve => node.view.measureInWindow((x,y,w,h) => resolve([x,y,w,h])));
}
`);
