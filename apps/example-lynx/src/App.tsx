import './polyfills';
import { useEffect, useRef, useState } from '@lynx-js/react';
import {
  backendText, capabilitiesText, executesFirmwareText, logEntryText, sessionDiagnostics,
  canSendG2Commands, canSyncRingTime, type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-lynx/session';
import { hostInference } from './shared/inference';
import { createRuntime } from './runtime';
import { ScreenContent } from './shared/src/screen-content';
import { ConnectionScreen } from './shared/src/screens/ConnectionScreen';
import { AppSection } from './shared/src/screens/AppsScreen';
import { ActiveTask } from './shared/src/screens/ui';
import { shelves } from './shared/src/screens/library-specs';
import { tasks, sectionId } from './shared/src/screens/task-specs';
import { G2_APPS_SECTIONS, type G2AppsSectionId } from './shared/src/features/g2-apps/types';
import { MORE_SCREENS, PRIMARY_TABS, TABS, type TabId } from './shared/src/tabs';
import { targetLabel, type ConnectionSelection, type UserTarget } from './shared/src/connection/target';
import './App.css';

type Runtime = Awaited<ReturnType<typeof createRuntime>>;
type Session = Awaited<ReturnType<Runtime['open']>>;
type Page = TabId | 'home' | 'more' | 'connection' | 'diagnostics';
type Route = { page: Page; section?: G2AppsSectionId; task?: string; title?: string };

function Row({ label, detail, tap }: { label: string; detail?: string; tap: () => void }) {
  return <view className="row" bindtap={tap} accessibility-element={true} accessibility-label={label} accessibility-traits="button">
    <view className="row-label">
      <text className="label">{label}</text>
      {detail && <text className="detail">{detail}</text>}
    </view>
    <text className="arrow">›</text>
  </view>;
}

function Diagnostics({ snapshot }: { snapshot: CompanionSnapshot }) {
  return <>
    <text className="detail">{backendText(snapshot)}</text>
    <text className="detail">{executesFirmwareText(snapshot)}</text>
    <text className="detail">{capabilitiesText(snapshot)}</text>
    {sessionDiagnostics(snapshot).links.map(link => <view key={link.role} className="group">
      <text className="label">{link.role} · {link.phase} · MTU {link.mtu ?? 'unknown'}</text>
      <text className="detail">Ignored notifications: {link.ignoredNotifications}</text>
      {link.discoveredGatt?.map((service, i) => <text key={i} className="detail">{service.uuid} · {service.characteristics.join(', ')}</text>)}
    </view>)}
    <text className="heading">Latest activity</text>
    {snapshot.logs.length === 0 && <text className="detail">No log entries yet.</text>}
    {snapshot.logs.slice(0, 100).map(entry => <text key={entry.id} className="detail">{logEntryText(entry)}</text>)}
  </>;
}

export function App() {
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const [selection, setSelection] = useState<ConnectionSelection | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [snapshot, setSnapshot] = useState<CompanionSnapshot | null>(null);
  const [error, setError] = useState('');
  const [stack, setStack] = useState<Route[]>([{ page: 'home' }]);
  const lifecycle = useRef(Promise.resolve());
  useEffect(() => {
    let disposed = false;
    void createRuntime().then(async value => {
      const initial = await value.services.load();
      if (!disposed) { setRuntime(value); setSelection(initial); }
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, []);
  useEffect(() => {
    if (!runtime || !selection) return;
    let disposed = false;
    let active: Session | null = null;
    let unsubscribe: (() => void) | undefined;
    setSession(null);
    setSnapshot(null);
    lifecycle.current = lifecycle.current.then(async () => {
      if (disposed) return;
      active = await runtime.open(selection.target);
      if (disposed) return;
      const current = active;
      setSession(current);
      setSnapshot(current.getSnapshot());
      unsubscribe = current.subscribe(() => setSnapshot(current.getSnapshot()));
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => {
      disposed = true;
      unsubscribe?.();
      lifecycle.current = lifecycle.current.then(async () => { await active?.dispose(); })
        .catch(reason => setError(String(reason)));
    };
  }, [runtime, selection]);

  const route = stack[stack.length - 1]!;
  const { page, section, task } = route;
  const go = (next: Route) => setStack(current => [...current, next]);
  const back = () => setStack(current => current.length > 1 ? current.slice(0, -1) : current);
  function choose(target: UserTarget) {
    setError('');
    setSelection({ locked: false, target });
    void runtime?.services.save(target).catch(reason => setError(String(reason)));
    back();
  }
  const library = (id: G2AppsSectionId) => go({ page: 'apps', section: id, title: G2_APPS_SECTIONS.find(item => item.id === id)?.label });
  const tab = TABS.find(item => item.id === page);
  const parent = stack[0]!.page;
  const connection = <Row label="Connection" detail={selection ? targetLabel(selection.target) : 'Loading…'} tap={() => go({ page: 'connection' })} />;
  const menu = page === 'home' || page === 'more' || page === 'diagnostics' || page === 'info'
    || (page === 'apps' && !section) || ((page === 'tools' || page === 'settings') && !task);
  const title = page === 'home' ? 'My glasses' : page === 'more' ? 'Gear' : page === 'apps' ? 'Library'
    : page === 'diagnostics' ? 'Diagnostics' : tab?.title ?? 'Connection';

  return <view className="shell">
    {stack.length > 1 && <view className="back" bindtap={back} accessibility-element={true} accessibility-label="Back" accessibility-traits="button">
      <text className="back-link">‹ Back</text><text className="back-title">{route.title ?? title}</text>
    </view>}
    {error && <text className="error">{error}</text>}
    <view className="stage" key={page + (section ?? task ?? '')}>
      {page === 'connection' && runtime && selection
        ? <ConnectionScreen selection={selection} services={runtime.services} onSelect={choose} onClose={back} />
        : menu ? <scroll-view className="page" scroll-orientation="vertical"><view className="content">
          {stack.length === 1 && <text className="title">{title}</text>}
          {(page === 'home' || page === 'more') && connection}
          {page === 'home' && <>
            <text className="heading">Devices</text>
            <view className="group">
              <Row label="Manage connections" detail={snapshot && canSendG2Commands(snapshot) ? 'Glasses ready' : snapshot && canSyncRingTime(snapshot) ? 'Ring ready' : 'Find and pair glasses or a ring'} tap={() => go({ page: 'devices' })} />
              <Row label="Device status" detail="Battery, firmware and links" tap={() => go({ page: 'status' })} />
              <Row label="Adjust brightness" tap={() => go({ page: 'settings', task: 'brightness', title: 'Brightness' })} />
            </view>
            <text className="heading">Voice and notes</text>
            <view className="group">
              <Row label="Ask Even" tap={() => setStack([{ page: 'ai' }])} />
              <Row label="Transcribe speech" tap={() => library('transcribe')} />
              <Row label="Summarize a conversation" tap={() => library('conversate')} />
              <Row label="Write a note" tap={() => library('note')} />
              <Row label="Translate" tap={() => library('translate')} />
            </view>
            <text className="heading">Send to your lenses</text>
            <view className="group">
              <Row label="Image" tap={() => library('image-hub')} />
              <Row label="Notification" tap={() => go({ page: 'tools', task: 'notifications', title: 'Send a notification' })} />
              <Row label="Text" tap={() => go({ page: 'tools', task: 'send-text', title: 'Send text' })} />
            </view>
          </>}
          {page === 'more' && <view className="group">{MORE_SCREENS.map(item =>
            <Row key={item.id} label={item.label} detail={item.detail} tap={() => go({ page: item.id as Page })} />)}</view>}
          {page === 'apps' && shelves.map(({ title, entries }) => <view key={title} className="block">
            <text className="heading">{title}</text>
            <view className="group">{entries.map(([id, label]) =>
              <Row key={id} label={label} tap={() => library(id)} />)}</view>
          </view>)}
          {(page === 'settings' || page === 'tools') && tasks[page].map(([heading, items]) => <view key={heading} className="block">
            <text className="heading">{heading}</text>
            <view className="group">{items.map(([id, label]) => <Row key={id} label={label} tap={() => go({ page, task: id, title: label })} />)}</view>
          </view>)}
          {page === 'diagnostics' && snapshot && <Diagnostics snapshot={snapshot} />}
          {page === 'info' && <>
            <text className="label">Odd Realities · ReactLynx</text>
            <text className="detail">Even G2 and R1 · firmware 2.5.0 and 2.5.1. Use Connection to select Bluetooth or a local emulator. Device controls need a connected link. {hostInference ? 'Talk uses the local inference bridge.' : 'Talk uses offline demo replies.'} Firmware downloads start only on request.</text>
          </>}
        </view></scroll-view> : session && snapshot && tab
          ? <AppSection.Provider value={section ?? null}>
            <ActiveTask.Provider value={task && (page === 'settings' || page === 'tools') ? sectionId(page, task) : null}>
              <ScreenContent tab={tab} session={session} snapshot={snapshot} />
            </ActiveTask.Provider>
          </AppSection.Provider>
          : <text className="detail">{error || 'Opening session…'}</text>}
    </view>
    <view className="tabs">{PRIMARY_TABS.map(item => <view key={item.id} className="tab" bindtap={() => setStack([{ page: item.id }])}
      accessibility-element={true} accessibility-label={item.label} accessibility-traits="button">
      <text className={parent === item.id ? 'tab-text active' : 'tab-text'}>{item.label}</text>
    </view>)}</view>
  </view>;
}
