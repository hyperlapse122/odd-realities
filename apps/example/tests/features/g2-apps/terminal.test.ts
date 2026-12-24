import { afterEach, describe, expect, it, vi } from 'vitest';
import { G2Sid, ProtoWriter, TerminalProto } from '@hyperlapse122/odd-realities-protocol';

import { TestAppsHost } from './test-host';
import { waitFor } from '../../support/wait';

const { Cmd, ContentKind } = TerminalProto;

/** A message the glasses send: the command, its magic and one body field. */
function fromGlasses(command: number, field: number, body: Record<number, number> = {}): Uint8Array {
  const inner = new ProtoWriter();
  for (const [key, value] of Object.entries(body)) inner.intAlways(Number(key), value);
  const writer = new ProtoWriter();
  writer.intAlways(1, command);
  writer.intAlways(2, 20);
  writer.message(field, inner.toByteArray());
  return writer.toByteArray();
}

/** Agent 0 (any agent) is left out, so the request's body is empty. */
const newSessionRequest = () => fromGlasses(Cmd.NEW_SESSION_REQUEST, 26);
const switchRequest = (sessionId: number) => fromGlasses(Cmd.SESSION_SWITCH_REQUEST, 25, { 1: sessionId });

function sent(host: TestAppsHost) {
  return host
    .writtenMessages()
    .filter((message) => message.serviceId === G2Sid.UI_TERMINAL)
    .map((message) => TerminalProto.parse(message.payload));
}

/** Shows a session a moment after SESSION_CHANGE and forgets the lines it held, as firmware 2.5.0.14 does. */
function installTerminal(host: TestAppsHost) {
  const screen: { session: number; lines: Map<number, string> } = { session: 0, lines: new Map() };
  host.installResponder((serviceId, payload) => {
    if (serviceId !== G2Sid.UI_TERMINAL) return;
    const packet = TerminalProto.parse(payload);
    if (packet.cmdId === Cmd.CONTENT_UPSERT) screen.lines.set(packet.contentId!, packet.contentText!);
    if (packet.sessionChange === null) return;
    setTimeout(() => {
      screen.session = packet.sessionChange!;
      screen.lines.clear();
      host.feed(G2Sid.UI_TERMINAL, fromGlasses(Cmd.DISPLAY_STATE_NOTIFY, 28, { 1: 3, 2: packet.sessionChange! }));
    }, 5);
  });
  return screen;
}

afterEach(() => vi.useRealTimers());

describe('Terminal sessions', () => {
  it('sends the question and answer after the glasses show the session', async () => {
    const host = new TestAppsHost({ owner: { streamTimeScale: 1 } });
    const screen = installTerminal(host);
    await host.owner.g2TerminalOpenDemo();
    await host.owner.g2TerminalAsk('Hello');
    expect(screen.session).toBe(1);
    expect([...screen.lines.values()][0]).toBe('Hello');
    expect(screen.lines.size).toBe(2);
  });

  it('turns the glasses to the same session again after the terminal was closed', async () => {
    const host = new TestAppsHost({ owner: { streamTimeScale: 1 } });
    installTerminal(host);
    await host.owner.g2TerminalOpenDemo();
    await host.owner.g2TerminalAsk('Hello');
    await host.owner.g2TerminalAsk('Still here');
    await host.owner.g2TerminalClose();
    await host.owner.g2TerminalOpenDemo();
    await host.owner.g2TerminalAsk('Again');
    expect(sent(host).map((packet) => packet.sessionChange).filter((id) => id !== null)).toEqual([1, 1]);
  });

  it('accepts a new session the glasses ask for with any agent', async () => {
    const host = new TestAppsHost({ owner: { streamTimeScale: 1 } });
    const screen = installTerminal(host);
    host.feed(G2Sid.UI_TERMINAL, newSessionRequest());
    await waitFor(() => screen.lines.size === 2);
    expect(sent(host)[0]).toMatchObject({ cmdId: Cmd.NEW_SESSION_RESULT, operationResult: 1 });
  });

  it('sends the lines of a session the glasses turn back to', async () => {
    const host = new TestAppsHost({ owner: { streamTimeScale: 1 } });
    const screen = installTerminal(host);
    await host.owner.g2TerminalOpenDemo();
    await host.owner.g2TerminalAsk('Hello');
    const before = [...screen.lines.values()];
    const asked = sent(host).length;
    host.feed(G2Sid.UI_TERMINAL, switchRequest(1));
    await waitFor(() => sent(host).length === asked + 4);
    expect([...screen.lines.values()]).toEqual(before);
    const [result, change, question, answer] = sent(host).slice(asked);
    expect(result).toMatchObject({ cmdId: Cmd.SESSION_SWITCH_RESULT, operationResult: 1 });
    expect(change).toMatchObject({ sessionChange: 1 });
    expect([question?.contentKind, answer?.contentKind]).toEqual([ContentKind.USER_INPUT, ContentKind.AGENT_RESULT]);
  });

  it('keeps an open terminal alive and stops when it closes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const host = new TestAppsHost();
    const heartbeats = () => sent(host).filter((packet) => packet.heartBeat).length;
    const opened = host.owner.g2TerminalOpenDemo();
    await vi.advanceTimersByTimeAsync(100);
    await opened;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(heartbeats()).toBeGreaterThanOrEqual(3);
    host.feed(G2Sid.UI_TERMINAL, fromGlasses(Cmd.EXIT_NOTIFY, 21));
    await vi.advanceTimersByTimeAsync(100);
    const closed = heartbeats();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(heartbeats()).toBe(closed);
  });
});
