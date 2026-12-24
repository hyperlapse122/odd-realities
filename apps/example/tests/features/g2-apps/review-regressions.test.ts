import { describe, expect, it } from 'vitest';
import {
  AudioReportProto,
  ConversateProto,
  DashboardExtLayout,
  EvenHubCmd,
  G2Package,
  G2Sid,
  NoteProto,
  ProtoReader,
  ProtoWriter,
  NavigationProto,
  QuicklistProto,
  TranslateProto,
  TelepromptProto,
  TranscribeProto,
} from '@hyperlapse122/odd-realities-protocol';

import {
  G2AppsLocalEngine,
  LocalCapacityError,
  MAX_PERSISTED_NOTES,
  MAX_PERSISTED_QUICKLIST,
  MemoryG2AppsDataStore,
  type G2AppsDataStore,
} from '../../../src/features/g2-apps/local-engine';
import {
  emulatorAudioEndNotify,
  emulatorAudioResponse,
  emulatorDashboardExtFragmentResponse,
  emulatorDashboardExtTransmitStart,
  emulatorDashboardExtUpdateSuccess,
  emulatorDashboardExtUpgradeResponse,
} from './inbound-fixtures';
import type { G2AppsOwner } from '../../../src/features/g2-apps/owner';
import { buildTranslateResultPacket } from '../../../src/features/g2-apps/packets';
import type { G2AppsState } from '../../../src/features/g2-apps/types';
import { createFixedClock } from '@hyperlapse122/odd-realities-react-native/session';
import { TestAppsHost } from './test-host';
import { drawAcrossWraparound, holdEveryMagic } from '../../session/magic-fixtures';
import { waitFor } from '../../support/wait';

function quicklistWrites(host: TestAppsHost) {
  return host
    .writtenMessages()
    .filter((m) => m.serviceId === G2Sid.UI_QUICKLIST)
    .map((m) => QuicklistProto.parse(m.payload));
}

/** Acks ITEM and MULT_ITEMS the way the glasses do; a phone commResp gets no reply. */
function installQuicklistDevice(host: TestAppsHost): void {
  host.installResponder((serviceId, payload) => {
    if (serviceId !== G2Sid.UI_QUICKLIST) return;
    const packet = QuicklistProto.parse(payload);
    if (packet.cmd === QuicklistProto.Cmd.ITEM || packet.cmd === QuicklistProto.Cmd.MULT_ITEMS) {
      host.feed(G2Sid.UI_QUICKLIST, QuicklistProto.commResp(packet.magic, packet.cmd, 0));
    }
  });
}

describe('G2 Apps review • Quicklist flows', () => {
  it('confirms a toggle after the ITEM ack and sends the commResp without waiting for a reply to it', async () => {
    const host = new TestAppsHost({ timeoutMs: 40 });
    installQuicklistDevice(host);
    const uid = Number(host.owner.engine.allQuicklist()[0]?.id ?? 1);
    await host.owner.g2QuicklistToggle(uid);
    const state = host.owner.getState();
    expect(state.quicklist.op.status).toBe('confirmed');
    expect(host.getSnapshot().errorState).toBeNull();
    const writes = quicklistWrites(host);
    expect(writes.map((p) => p.cmd)).toEqual([QuicklistProto.Cmd.ITEM, QuicklistProto.Cmd.EVENT]);
    expect(writes[1]?.commRespAcked).toBe(QuicklistProto.Cmd.EVENT);
  });

  it('does not accept a commResp naming another command as the ITEM ack', async () => {
    const host = new TestAppsHost({ timeoutMs: 30 });
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_QUICKLIST) return;
      const magic = new ProtoReader(payload).int(2) ?? 0;
      host.feed(G2Sid.UI_QUICKLIST, QuicklistProto.commResp(magic, QuicklistProto.Cmd.MULT_ITEMS, 0));
    });
    const uid = Number(host.owner.engine.allQuicklist()[0]?.id ?? 1);
    await host.owner.g2QuicklistToggle(uid);
    expect(host.owner.getState().quicklist.op.status).toBe('failed');
    expect(host.getSnapshot().errorState?.code).toBe('timeout');
  });

  it('applies an inbound ITEM write by wire uid, including a new title and a new uid', async () => {
    const host = new TestAppsHost();
    const existing = host.owner.engine.allQuicklist()[0];
    expect(existing).toBeDefined();
    host.feed(
      G2Sid.UI_QUICKLIST,
      QuicklistProto.item(5, { uid: Number(existing?.id), index: 0, isCompleted: true, title: 'Renamed' }),
    );
    host.feed(G2Sid.UI_QUICKLIST, QuicklistProto.item(6, { uid: 7777, index: 1, isCompleted: false, title: 'From glasses' }));
    const local = host.owner.getState().local.quicklist;
    expect(local.find((item) => Number(item.id) === Number(existing?.id))).toMatchObject({ text: 'Renamed', done: true });
    expect(local.find((item) => Number(item.id) === 7777)).toMatchObject({ text: 'From glasses', done: false });
  });

  it('reports a failed write of the response to a glasses UPDATE_DATA_UP event instead of claiming it was sent', async () => {
    const host = new TestAppsHost();
    const uid = Number(host.owner.engine.allQuicklist()[0]?.id ?? 1);
    host.connection.failNextWrite = { code: 'write_failed', message: 'GATT write failed', retryable: false };
    host.feed(G2Sid.UI_QUICKLIST, eventPacket(9, QuicklistProto.EventType.UPDATE_DATA_UP, uid));
    await waitFor(() => host.owner.getState().quicklist.error !== null, 'quicklist write failure');
    const state = host.owner.getState();
    expect(state.quicklist.status).not.toContain('commResp');
    expect(state.quicklist.error).toContain('GATT write failed');
  });
});

function eventPacket(magic: number, event: number, uid: number): Uint8Array {
  // QuicklistEvent{1 event, 2 uid} inside field 5 of the quicklist package, cmd EVENT.
  const body = [0x08, event, 0x10, ...varint(uid)];
  return Uint8Array.from([0x08, QuicklistProto.Cmd.EVENT, 0x10, ...varint(magic), 0x2a, body.length, ...body]);
}

function varint(value: number): number[] {
  const out: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

describe('G2 Apps review • bounded local collections', () => {
  const clock = createFixedClock(Date.UTC(2026, 11, 18), 0);

  it('refuses a quicklist add past the persisted bound and keeps every saved item', () => {
    const store = new MemoryG2AppsDataStore();
    const items = Array.from({ length: MAX_PERSISTED_QUICKLIST }, (_, i) => ({ id: i + 1, text: `t${i}`, done: false }));
    const engine = new G2AppsLocalEngine({ clock, store, initialNotes: [], initialQuicklist: items });
    expect(() => engine.quicklistAdd('one too many')).toThrow(LocalCapacityError);
    expect(engine.allQuicklist()).toHaveLength(MAX_PERSISTED_QUICKLIST);
    engine.quicklistToggle(MAX_PERSISTED_QUICKLIST);
    const saved = store.dump() as { quicklist: unknown[] };
    expect(saved.quicklist).toHaveLength(MAX_PERSISTED_QUICKLIST);
  });

  it('refuses a note add past the persisted bound', () => {
    const notes = Array.from({ length: MAX_PERSISTED_NOTES }, (_, i) => ({ id: i + 1, title: `n${i}`, body: 'b' }));
    const engine = new G2AppsLocalEngine({ clock, initialNotes: notes, initialQuicklist: [] });
    expect(() => engine.addNote({ body: 'overflow' })).toThrow(LocalCapacityError);
    expect(engine.allNotes()).toHaveLength(MAX_PERSISTED_NOTES);
  });

  it('refuses a note that would push saved text past what the loader accepts, so saved data always reloads', () => {
    const store = new MemoryG2AppsDataStore();
    const engine = new G2AppsLocalEngine({ clock, store, initialNotes: [], initialQuicklist: [] });
    let refused = false;
    for (let i = 0; i < MAX_PERSISTED_NOTES && !refused; i++) {
      try {
        engine.addNote({ title: `n${i}`, body: 'x'.repeat(10_000) });
      } catch (error) {
        expect(error).toBeInstanceOf(LocalCapacityError);
        refused = true;
      }
    }
    expect(refused).toBe(true);
    const reloaded = new G2AppsLocalEngine({ clock, store, initialNotes: [], initialQuicklist: [] });
    expect(reloaded.getPersistenceError()).toBeNull();
    expect(reloaded.allNotes()).toHaveLength(engine.allNotes().length);
  });

  it('refuses an inbound full list longer than the bound instead of truncating it', () => {
    const engine = new G2AppsLocalEngine({ clock, initialNotes: [], initialQuicklist: [] });
    const items = Array.from({ length: MAX_PERSISTED_QUICKLIST + 1 }, (_, i) => ({ id: i + 1, text: `t${i}`, done: false }));
    expect(() => engine.replaceQuicklist(items)).toThrow(LocalCapacityError);
    expect(engine.allQuicklist()).toHaveLength(0);
  });

  it('surfaces a throwing store.load as a persistence error instead of crashing', () => {
    const store: G2AppsDataStore = {
      load: () => {
        throw new Error('disk unreadable');
      },
      save: () => {},
    };
    const engine = new G2AppsLocalEngine({ clock, store });
    expect(engine.getPersistenceError()).toContain('disk unreadable');
  });

  it('reports a full quicklist through the owner as an explicit failure with no write', async () => {
    const host = new TestAppsHost();
    installQuicklistDevice(host);
    for (let i = host.owner.engine.allQuicklist().length; i < MAX_PERSISTED_QUICKLIST; i += 1) {
      host.owner.engine.quicklistAdd(`fill ${i}`);
    }
    await host.owner.g2QuicklistAdd('overflow');
    expect(host.owner.getState().quicklist.op.status).toBe('failed');
    expect(host.getSnapshot().errorState?.code).toBe('local_capacity');
    expect(quicklistWrites(host)).toHaveLength(0);
  });
});

/** A status notify {1 cmd, 2 err} at the service's notify field, as the emulator sends for a control. */
function statusNotify(magic: number, field: number, cmd: number): Uint8Array {
  const body = new ProtoWriter();
  body.intAlways(1, cmd);
  body.intAlways(2, 0);
  return G2Package.build(161, magic, field, body.toByteArray());
}

/** The firmware's answer to a control: a response whose zero error code is omitted. */
function firmwareCommResp(magic: number, command: number, field: number): Uint8Array {
  return G2Package.build(command, magic, field, new Uint8Array(0));
}

interface CorrelationCase {
  readonly name: string;
  readonly serviceId: number;
  readonly section: keyof Pick<G2AppsState, 'note' | 'teleprompt' | 'transcribe' | 'conversate' | 'audioReport' | 'syncInfo'>;
  readonly act: (owner: G2AppsOwner) => Promise<void>;
  readonly reply: (magic: number) => Uint8Array;
  readonly wrongReply: (magic: number) => Uint8Array;
}

const PAUSE_RESUME = { teleprompt: TelepromptProto.Ctrl, transcribe: TranscribeProto.Ctrl, conversate: ConversateProto.Ctrl };

const CORRELATION_CASES: readonly CorrelationCase[] = [
  {
    name: 'Note close',
    serviceId: G2Sid.UI_NOTE,
    section: 'note',
    act: (owner) => owner.g2NoteClose(),
    reply: (magic) => NoteProto.commResp(magic, NoteProto.AppCmd.CONTROL, 0),
    wrongReply: (magic) => NoteProto.commResp(magic, NoteProto.AppCmd.LIST_ITEM, 0),
  },
  {
    name: 'Teleprompt pause',
    serviceId: G2Sid.UI_TELEPROMPT,
    section: 'teleprompt',
    act: (owner) => owner.g2TelepromptControl(PAUSE_RESUME.teleprompt.PAUSE),
    reply: (magic) => firmwareCommResp(magic, TelepromptProto.Cmd.COMM_RESP, 12),
    wrongReply: (magic) => statusNotify(magic, 7, PAUSE_RESUME.teleprompt.RESUME),
  },
  {
    name: 'Transcribe pause',
    serviceId: G2Sid.UI_TRANSCRIBE,
    section: 'transcribe',
    act: (owner) => owner.g2TranscribeControl(PAUSE_RESUME.transcribe.PAUSE),
    reply: (magic) => statusNotify(magic, 5, PAUSE_RESUME.transcribe.PAUSE),
    wrongReply: (magic) => statusNotify(magic, 5, PAUSE_RESUME.transcribe.RESUME),
  },
  {
    name: 'Conversate pause',
    serviceId: G2Sid.UI_CONVERSATE,
    section: 'conversate',
    act: (owner) => owner.g2ConversateControl(PAUSE_RESUME.conversate.PAUSE),
    reply: (magic) => firmwareCommResp(magic, ConversateProto.Cmd.COMM_RESP, 10),
    wrongReply: (magic) => statusNotify(magic, 9, PAUSE_RESUME.conversate.RESUME),
  },
  {
    name: 'AudioReport stop',
    serviceId: G2Sid.UI_AUDIO_REPORT,
    section: 'audioReport',
    act: (owner) => owner.g2AudioReportStop(),
    reply: (magic) => emulatorAudioResponse(magic),
    wrongReply: (magic) => emulatorAudioEndNotify(magic, AudioReportProto.Result.NONE),
  },
];

function hostReplying(testCase: CorrelationCase, build: (magic: number) => Uint8Array): TestAppsHost {
  const host = new TestAppsHost({ timeoutMs: 30 });
  host.installResponder((serviceId, payload) => {
    if (serviceId !== testCase.serviceId) return;
    const magic = new ProtoReader(payload).int(2) ?? 0;
    host.feed(serviceId, build(magic));
  });
  return host;
}

it('keeps dictation controls available until the glasses acknowledge close', async () => {
  const host = new TestAppsHost({ timeoutMs: 40 });
  try {
    expect(host.owner.getState().transcribe.active).toBe(false);
    await host.owner.g2TranscribeStart();
    expect(host.owner.getState().transcribe).toMatchObject({ active: true, op: { status: 'sent' } });
    await host.owner.g2TranscribeStop();
    expect(host.owner.getState().transcribe).toMatchObject({ active: true, op: { status: 'failed' } });
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSCRIBE) return;
      const magic = new ProtoReader(payload).int(2) ?? 0;
      host.feed(serviceId, statusNotify(magic, 5, TranscribeProto.Ctrl.CLOSE));
    });
    await host.owner.g2TranscribeStop();
    expect(host.owner.getState().transcribe).toMatchObject({ active: false, op: { status: 'confirmed' } });
  } finally {
    await host.owner.dispose();
  }
});

describe('G2 Apps review • ACK correlation names the sent command', () => {
  for (const testCase of CORRELATION_CASES) {
    it(`${testCase.name}: a same-magic reply for another command does not confirm`, async () => {
      const host = hostReplying(testCase, testCase.wrongReply);
      await testCase.act(host.owner);
      expect(host.owner.getState()[testCase.section].op.status).toBe('failed');
      expect(host.getSnapshot().errorState?.code).toBe('timeout');
    });

    it(`${testCase.name}: the reply naming the sent command confirms`, async () => {
      const host = hostReplying(testCase, testCase.reply);
      await testCase.act(host.owner);
      expect(host.owner.getState()[testCase.section].op.status).toBe('confirmed');
    });
  }
});

describe('G2 Apps review • rejected outer resultCode', () => {
  function rejectedFrame(host: TestAppsHost, serviceId: number, payload: Uint8Array, resultCode: number) {
    const base = host.makeMessage(serviceId, payload);
    return { ...base, message: { ...base.message, resultCode } };
  }

  it('fails the waiter with the same service and magic at once, without retrying', async () => {
    const host = new TestAppsHost({ timeoutMs: 2_000, owner: { retryAttempts: 2 } });
    let writes = 0;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE) return;
      writes += 1;
      const magic = TranslateProto.parse(payload).magic;
      host.owner.handleG2Rejected(rejectedFrame(host, serviceId, TranslateProto.response(magic, 0), 9));
    });
    const started = Date.now();
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(writes).toBe(1);
    expect(host.owner.getState().translate.op.status).toBe('failed');
    expect(host.getSnapshot().errorState?.code).toBe('g2_result_code');
  });

  it('leaves a waiter alone when the rejected frame carries another magic', async () => {
    const host = new TestAppsHost({ timeoutMs: 30 });
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE) return;
      const magic = TranslateProto.parse(payload).magic;
      host.owner.handleG2Rejected(rejectedFrame(host, serviceId, TranslateProto.response(magic + 1, 0), 9));
    });
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    expect(host.getSnapshot().errorState?.code).toBe('timeout');
  });
});

describe('G2 Apps review • request magics', () => {
  it('keeps an in-flight request magic reserved until the request settles', async () => {
    const host = new TestAppsHost({ timeoutMs: 2_000 });
    let magic = 0;
    let drawn: number[] = [];
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE || magic !== 0) return;
      magic = TranslateProto.parse(payload).magic;
      drawn = drawAcrossWraparound(host.link);
      host.feed(serviceId, TranslateProto.response(magic, 0));
    });

    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);

    expect(magic).toBeGreaterThan(0);
    expect(drawn).not.toContain(magic);
    expect(drawAcrossWraparound(host.link)).toContain(magic);
  });

  it('fails a request without sending it when every magic is in flight', async () => {
    const host = new TestAppsHost({ timeoutMs: 2_000 });
    let writes = 0;
    host.installResponder((serviceId) => {
      if (serviceId === G2Sid.UI_TRANSLATE) writes += 1;
    });
    const release = holdEveryMagic(host.link);

    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);

    expect(writes).toBe(0);
    expect(host.owner.getState().translate.op.status).toBe('failed');
    expect(host.getSnapshot().errorState?.code).toBe('g2_magic_exhausted');
    await release();
  });
});

describe('G2 Apps review • DashboardExt completion', () => {
  it('does not reuse an update-success pushed before the fragments as upload completion', async () => {
    const host = new TestAppsHost({ timeoutMs: 60, owner: { dashboardExtTimeoutMs: 50 } });
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.SERVICE_MODULE_DASHBOARD_EXT) return;
      const reader = new ProtoReader(payload);
      const cmd = reader.int(1) ?? 0;
      const magic = reader.int(2) ?? 0;
      if (cmd === DashboardExtLayout.CMD_REQUEST_UPGRADE) {
        host.feed(serviceId, emulatorDashboardExtUpgradeResponse(magic, 0));
        host.feed(serviceId, emulatorDashboardExtUpdateSuccess(magic, 0));
        host.feed(serviceId, emulatorDashboardExtTransmitStart(magic, 0));
      } else if (cmd === DashboardExtLayout.CMD_SEND_PB_FILE_DATA) {
        const body = reader.message(8);
        host.feed(serviceId, emulatorDashboardExtFragmentResponse({
          magic,
          sessionId: body?.int(1) ?? 0,
          totalSize: body?.int(2) ?? 0,
          fragmentIndex: body?.int(4) ?? 0,
          fragmentPacketSize: body?.bytes(6)?.length ?? 0,
          osStatus: 0,
        }));
      }
    });
    await host.owner.g2UploadDashboardExtLayout();
    const dashboard = host.owner.getState().dashboard;
    expect(dashboard.op.status).toBe('failed');
    expect(dashboard.extUploadStatus).not.toContain('Complete');
    expect(host.getSnapshot().errorState?.code).toBe('timeout');
  });
});

describe('G2 Apps review • navigation tick producer', () => {
  it('runs one tick producer when two starts are queued back to back', async () => {
    const host = new TestAppsHost({ owner: { navigationTickMs: 3 } });
    const first = host.owner.g2NavigationStart('First');
    const second = host.owner.g2NavigationStart('Second');
    await Promise.all([first, second]);
    await waitFor(() => host.owner.getState().navigation.status === 'Arrived at destination', 'arrival');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const tickLogs = host.getSnapshot().logs.filter((log) => log.label === 'NAV_INFO');
    expect(tickLogs).toHaveLength(6);
    expect(host.owner.getState().navigation.destination).toBe('Second');
  });
});

describe('G2 Apps review • log redaction', () => {
  const SECRET = 'Zq7SecretPayloadText';
  const secretHex = Array.from(new TextEncoder().encode(SECRET), (b) => b.toString(16).padStart(2, '0')).join('');

  function listEvent(selectedName: string): Uint8Array {
    const list = new ProtoWriter();
    list.intAlways(1, 1);
    list.bytesAlways(2, new TextEncoder().encode('menu'));
    list.bytesAlways(3, new TextEncoder().encode(selectedName));
    const dev = new ProtoWriter();
    dev.message(1, list.toByteArray());
    const writer = new ProtoWriter();
    writer.intAlways(1, EvenHubCmd.DEVICE_EVENT);
    writer.intAlways(2, 3);
    writer.message(13, dev.toByteArray());
    return writer.toByteArray();
  }

  it('keeps user text out of log summaries and hex for every app that sends it', async () => {
    const host = new TestAppsHost({ timeoutMs: 15 });
    host.owner.engine.addNote({ title: SECRET, body: `${SECRET} body` });
    host.owner.engine.quicklistAdd(SECRET);
    await host.owner.g2NoteSimulateListRequest();
    await host.owner.g2TelepromptPresent(SECRET, `${SECRET} line`);
    await host.owner.g2TerminalAsk(SECRET);
    await host.owner.g2EvenHubShowMenu(SECRET, [SECRET, 'Other']);
    await host.owner.g2EvenHubShow(SECRET, `${SECRET} body`);
    await host.owner.g2ConversateStart();
    host.feed(G2Sid.UI_EVENHUB, listEvent(SECRET));
    host.feed(G2Sid.UI_QUICKLIST, eventPacket(11, QuicklistProto.EventType.UPDATE_DATA_UP, 1));
    await new Promise((resolve) => setTimeout(resolve, 40));
    const logs = host.getSnapshot().logs;
    expect(logs.length).toBeGreaterThan(10);
    for (const log of logs) {
      expect(log.summary, log.label).not.toContain(SECRET);
      expect(log.hex ?? '', log.label).not.toContain(secretHex);
    }
  });
});

describe('G2 Apps review • Translate and Conversate sessions', () => {
  function translateWrites(host: TestAppsHost) {
    return host
      .writtenMessages()
      .filter((m) => m.serviceId === G2Sid.UI_TRANSLATE)
      .map((m) => TranslateProto.parse(m.payload));
  }

  function ackTranslate(host: TestAppsHost): void {
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_TRANSLATE) return;
      const packet = TranslateProto.parse(payload);
      if (packet.cmd === TranslateProto.Cmd.CTRL) host.feed(serviceId, TranslateProto.response(packet.magic, 0));
    });
  }

  /** A NOTIFY (161) carrying a successful OPEN control: the glasses started Translate. */
  function glassesOpen(pair: string): Uint8Array {
    const ctrl = TranslateProto.open(21, pair, true);
    return Uint8Array.from([0x08, 0xa1, 0x01, ...ctrl.slice(2)]);
  }

  it('reopens an active session with the new pair when the pair changes', async () => {
    const host = new TestAppsHost();
    ackTranslate(host);
    await host.owner.g2TranslateControl(TranslateProto.Ctrl.OPEN);
    await host.owner.g2TranslateSetLanguagePair('en-ko');
    const opens = translateWrites(host).filter((p) => p.cmd === TranslateProto.Cmd.CTRL && p.control?.cmd === TranslateProto.Ctrl.OPEN);
    expect(opens).toHaveLength(2);
    expect(new TextDecoder().decode(opens[1]?.control?.languagePair ?? new Uint8Array())).toBe('en-ko');
    expect(host.owner.getState().translate.op.status).toBe('confirmed');
  });

  it('streams results when the glasses open Translate, then keeps a recurring heartbeat', async () => {
    const host = new TestAppsHost();
    host.feed(G2Sid.UI_TRANSLATE, glassesOpen('en-zh'));
    expect(host.owner.getState().translate).toMatchObject({ active: true, languagePair: 'en-zh' });
    await waitFor(
      () => translateWrites(host).filter((p) => p.cmd === TranslateProto.Cmd.HEARTBEAT).length >= 2,
      'two heartbeats after the results',
    );
    const results = translateWrites(host).filter((p) => p.cmd === TranslateProto.Cmd.RESULT);
    expect(results).toHaveLength(3);
    expect(results[2]?.result?.endFlag).toBe(1);
    expect(translateWrites(host).some((p) => p.cmd === TranslateProto.Cmd.CTRL)).toBe(false);
  });

  it('answers a glasses language switch request with langSwitchResponse', async () => {
    const host = new TestAppsHost();
    host.feed(G2Sid.UI_TRANSLATE, TranslateProto.langSwitchRequest(31, 'ja-en'));
    await waitFor(
      () => translateWrites(host).some((p) => p.cmd === TranslateProto.Cmd.LANG_SWITCH_RSP),
      'language switch response',
    );
    expect(translateWrites(host).find((p) => p.cmd === TranslateProto.Cmd.LANG_SWITCH_RSP)?.langSwitchError).toBe(0);
  });

  it('applies a streamed result from the glasses', () => {
    const host = new TestAppsHost();
    let magic = 40;
    host.feed(G2Sid.UI_TRANSLATE, buildTranslateResultPacket('Bonjour', 'Hello', false, () => (magic += 1)));
    expect(host.owner.getState().translate).toMatchObject({ lastSrc: 'Bonjour', lastDst: 'Hello', status: 'Streaming translation' });
  });

  it('keeps the supplied transcript when Apple generation is unavailable', async () => {
    const unexpected = async () => { throw new Error('Unexpected local request'); };
    const host = new TestAppsHost({ owner: { providers: {
      mode: 'local', source: 'apple', availability: async () => 'Model not ready',
      ai: { answer: unexpected, translate: unexpected, summarize: unexpected },
      asr: { transcribe: unexpected },
    } } });
    await host.owner.g2ConversateStart('Meet at the station');
    await waitFor(() => host.owner.getState().conversate.summary !== null, 'mock summary');
    const state = host.owner.getState().conversate;
    expect(state.turns.map(turn => turn.text)).toEqual(['Meet at the station']);
    expect(state.status).toContain('Mock');
  });

  it('streams the Conversate transcript after START and summarizes when it ends', async () => {
    const host = new TestAppsHost();
    await host.owner.g2ConversateStart();
    expect(host.owner.getState().conversate).toMatchObject({ active: true, status: 'Conversation started' });
    await waitFor(() => host.owner.getState().conversate.summary !== null, 'conversate summary');
    const conversate = host.owner.getState().conversate;
    expect(conversate.active).toBe(false);
    expect(conversate.turns).toHaveLength(4);
    expect(conversate.tags).toEqual(['GENERAL', 'KEY', 'KEY']);
  });
});

describe('G2 Apps review • image size bound', () => {
  it('rejects an oversized image by its size before decoding it', async () => {
    const host = new TestAppsHost({ owner: { maxImageBytes: 1024 } });
    await host.owner.g2EvenHubShowBitmap({ kind: 'png', bytes: new Uint8Array(4096) });
    expect(host.getSnapshot().errorState?.message).toContain('exceeds limit');
    expect(host.writtenMessages()).toHaveLength(0);
  });
});

describe('G2 Apps review • stream and device-ended sessions', () => {
  it('starts a new navigation only after the glasses have closed the arrival page', async () => {
    const host = new TestAppsHost({ owner: { streamTimeScale: 1 } });
    await host.owner.g2NavigationArrive();
    const starts = () => host.writtenMessages().filter((m) => m.serviceId === G2Sid.UI_NAVIGATION
      && m.payload[0] === 0x08 && m.payload[1] === NavigationProto.Cmd.START).length;
    const starting = host.owner.g2NavigationStart('Seoul Station');
    await waitFor(() => host.owner.getState().navigation.status === 'Starting navigation', 'the start');
    expect(starts()).toBe(0);
    host.feed(G2Sid.UI_NAVIGATION, Uint8Array.from([0x08, NavigationProto.Cmd.DEVICE_EXIT, 0x10, 1]));
    await starting;
    expect(starts()).toBe(1);
  });

  it('stops the Conversate heartbeats when navigation takes over the glasses', async () => {
    const host = new TestAppsHost();
    await host.owner.g2ConversateStart();
    // A paused conversation sends only heartbeats.
    host.feed(G2Sid.UI_CONVERSATE, statusNotify(50, 9, ConversateProto.Ctrl.PAUSE));
    const heartbeats = () => host.writtenMessages().filter((m) => m.serviceId === G2Sid.UI_CONVERSATE
      && ConversateProto.parse(m.payload).cmdId === ConversateProto.Cmd.HEARTBEAT).length;
    await waitFor(() => heartbeats() > 0, 'conversate heartbeat');
    await host.owner.g2NavigationStart('Seoul Station');
    const atStart = heartbeats();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(heartbeats()).toBe(atStart);
  });

  it('does not revive a Conversate session the glasses closed while a transcript step was being sent', async () => {
    const host = new TestAppsHost();
    let closed = false;
    host.installResponder((serviceId, payload) => {
      if (serviceId !== G2Sid.UI_CONVERSATE || closed || ConversateProto.parse(payload).tagData === null) return;
      closed = true;
      host.feed(serviceId, statusNotify(50, 9, ConversateProto.Ctrl.CLOSE));
    });
    await host.owner.g2ConversateStart();
    await waitFor(() => closed && !host.owner.getState().conversate.active, 'the close');
    // A revived session would send its next transcript step in this time.
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(host.owner.getState().conversate.active).toBe(false);
    const lines = host.writtenMessages().filter((m) => m.serviceId === G2Sid.UI_CONVERSATE && ConversateProto.parse(m.payload).transcribeData !== null);
    expect(lines).toHaveLength(1);
  });
});
