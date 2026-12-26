import { cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const rn = fileURLToPath(new URL('../../', import.meta.url));
const lynx = process.argv[2] === 'lynx';
const app = lynx ? resolve(rn, '../example-lynx') : rn;
const root = resolve(app, lynx ? 'src/shared/src' : 'matrix-src');
if (!lynx) {
  rmSync(root, { recursive: true, force: true });
  cpSync(resolve(rn, 'src'), root, {recursive:true});
}
const read = file => readFileSync(file, 'utf8');
const write = (file, text) => writeFileSync(resolve(root, file), text);
let driver = read(resolve(rn,'e2e/mounted/driver.jsx'));
if (lynx) driver = driver.replace("'react'", "'@lynx-js/react'").replace("'react-native'", "'../../../primitives'");
write('screens/matrix.jsx', driver);
const patch = (file, fn) => write(file, fn(read(resolve(root,file))));
patch('screens/ui.tsx', s => s.replaceAll("'./nativeControls'", "'./matrix'").replace('StyleSheet, View', 'StyleSheet').replace('import { NativeButton', 'import { View, NativeButton'));
patch('screens/OptionField.tsx', s => s.replace('Pressable, Text, View','Text, View').replace('export type OptionProps', "import { NativeButton } from './matrix';\nexport type OptionProps").replace('<Pressable key={key}', '<NativeButton text={name} key={key}').replace(/>\s*<Text>\{name\}<\/Text>\s*<\/Pressable>/, '/>'));
if (lynx) {
  write('screens/matrix-platform.js', `
import {createRuntime} from '../../../runtime';
export async function openSession(config) {
  return (await createRuntime()).open({kind:'emulator', ...config, source:'build', label:'Android matrix'});
}
export function request(path, body) {
  return new Promise((resolve, reject) => NativeModules.MatrixHttp.exchange(path, JSON.stringify(body ?? null),
    text => { try { resolve(JSON.parse(text)); } catch(e) { reject(e); } }));
}`);
  write('matrix-entry.tsx', "import '../../polyfills';\nexport { Matrix as App } from './screens/matrix';\n");
  write('../index.tsx', read(resolve(app,'src/index.tsx')).replace("require('./App')","require('./src/matrix-entry')").replace("'./App.css'","'../App.css'"));
} else {
  rmSync(resolve(root,'screens/OptionField.native.tsx'));
  write('screens/matrix-platform.js', `
import {createAppSession} from '../runtime';
export const openSession = config => createAppSession({kind:'emulator', ...config, source:'build', label:'Android matrix'});
export async function request(path, body) {
  const res = await fetch('http://127.0.0.1:48271/' + path, body ? {method:'POST', body:JSON.stringify(body)} : {});
  return res.json();
}`);
  write('matrix-entry.js', "import { registerRootComponent } from 'expo'; import { Matrix } from './screens/matrix'; registerRootComponent(Matrix);\n");
}
for (const file of ['AIScreen', 'ToolsScreen']) {
  patch('screens/' + file + '.tsx', s => "import { View } from './matrix';\n" + s.replace('Platform, View', 'Platform'));
}
write('screens/matrix.jsx', driver + (lynx ? `
function measureTarget(node, element) { return element; }
function bounds(node, id) {
  return new Promise((resolve, reject) => lynx.createSelectorQuery().select('#' + id).invoke({
    method: 'boundingClientRect',
    params: { relativeTo: 'screen', androidEnableTransformProps: true },
    success: r => resolve([r.left, r.top, r.width, r.height]),
    fail: e => reject(Error(JSON.stringify(e))),
  }).exec());
}
` : `
function measureTarget(node, element) {
  return <Container collapsable={false} style={{alignSelf:'flex-start'}} ref={view => { node.view = view; }}>{element}</Container>;
}
function bounds(node) {
  return new Promise(resolve => node.view.measureInWindow((x,y,w,h) => resolve([x,y,w,h])));
}
`));
