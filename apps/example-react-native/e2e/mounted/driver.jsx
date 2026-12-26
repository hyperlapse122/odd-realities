// Copied into a test-only entry by prepare.mjs. Observe mounted controls, never call owners directly.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import * as controls from './nativeControls';
import { View as Container } from 'react-native';
import { ScreenContent } from '../screen-content';
import { ExpandSections } from './ui';
import { TABS } from '../tabs';
import { openSession, request } from './matrix-platform';

let received;
const ids = new Map();
const Parents = createContext([]);
function observe(Control, type) {
  return function Observed(props) {
    const parents = useContext(Parents);
    const node = useRef({ children: new Set() }).current;
    const id = props.testID;
    useEffect(() => {
      node.props = props;
      node.type = type;
      if (id) ids.set(id, node);
      for (const parent of parents) parent.children.add(node);
      return () => {
        if (id && ids.get(id) === node) ids.delete(id);
        for (const parent of parents) parent.children.delete(node);
      };
    });
    const input = { ...props };
    if (id?.startsWith('action-')) {
      for (const key of ['onPress', 'onValueChange']) {
        if (props[key]) input[key] = (...args) => {
          received = id;
          return props[key](...args);
        };
      }
    }
    const element = <Control {...input} />;
    if (id?.startsWith('action-') && (type === 'button' || type === 'switch')) {
      return measureTarget(node, element);
    }
    return id && type === 'group' ? <Parents.Provider value={[...parents, node]}>{element}</Parents.Provider> : element;
  };
}
export const View = observe(Container, 'group');
export const NativeText = observe(controls.NativeText, 'text');
export const NativeButton = observe(controls.NativeButton, 'button');
export const NativeField = observe(controls.NativeField, 'field');
export const NativeSwitch = observe(controls.NativeSwitch, 'switch');
export const TaskRow = observe(controls.TaskRow, 'button');
function label(node) {
  const p = node.props;
  if (node.type === 'group') return [...node.children].filter(n => n.type !== 'group').map(label).join(' ');
  if (node.type === 'text') return String(p.accessibilityLabel ?? [p.children].flat().join(''));
  return String(p.label ?? p.text ?? p.accessibilityLabel ?? p.value ?? '');
}
async function execute(cmd, navigate) {
  const id = cmd.target ?? '';
  if (cmd.op === 'tap' && id.startsWith('tab-')) {
    navigate(id.slice(4));
    return {};
  }
  if (cmd.op === 'receipt') return { text: received };
  const node = ids.get(id);
  if (cmd.op === 'bounds') {
    received = null;
    if (!node || node.props.disabled) throw Error(id + ' not ready');
    return { rect: await bounds(node, id) };
  }
  const p = node?.props;
  if (cmd.op === 'read') return { text: node ? label(node) : null, enabled: !!node && !p.disabled };
  if (cmd.op === 'screenshot' || cmd.op === 'pickPhoto' || cmd.op === 'done') return {};
  if (!p || p.disabled || p.editable === false) throw Error(id + (p ? ' disabled' : ' not mounted'));
  if (cmd.op === 'type' && p.onChangeText) p.onChangeText(cmd.text);
  else if (cmd.op === 'tap' && p.onPress) p.onPress();
  else if (cmd.op === 'tap' && p.onValueChange) p.onValueChange(!p.value);
  else throw Error('No mounted handler for ' + id);
  return {};
}
export function Matrix() {
  const [tab, navigate] = useState('devices');
  const [session, setSession] = useState(null);
  const [snapshot, update] = useState(null);
  useEffect(() => {
    let stopped = false;
    let dispose;
    async function run() {
      const config = await request('config');
      const current = await openSession(config);
      dispose = current.subscribe(() => update(current.getSnapshot()));
      setSession(current);
      update(current.getSnapshot());
      while (!stopped) {
        const cmd = await request('next');
        let reply;
        try { reply = { ok: true, ...await execute(cmd, navigate) }; }
        catch (e) { reply = { ok: false, error: String(e) }; }
        await request('result', { seq: cmd.seq, ...reply });
        if (cmd.op === 'done') break;
      }
    }
    run().catch(e => console.error('Matrix driver', String(e)));
    return () => { stopped = true; dispose?.(); };
  }, []);
  if (!session || !snapshot) return null;
  return <ExpandSections.Provider value><ScreenContent tab={TABS.find(t => t.id === tab)}
    session={session} snapshot={snapshot} /></ExpandSections.Provider>;
}
