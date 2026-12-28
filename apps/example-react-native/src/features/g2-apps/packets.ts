import {
  AudioReportProto,
  ConversateProto,
  DashboardExtLayout,
  DashboardExtProto,
  DashboardProto,
  encodeUtf8,
  EvenHubProto,
  G2Package,
  type EvenHubImageTile,
  HealthProto,
  MenuProto,
  ModuleConfigProto,
  NavigationProto,
  NoteProto,
  OnboardingProto,
  QuicklistProto,
  SyncInfoProto,
  ProtoReader,
  ProtoWriter,
  TelepromptProto,
  TerminalProto,
  TranscribeProto,
  TranslateProto,
  type Int64,
  type LayoutFileInput,
  type TelepromptSetting,
} from '@hyperlapse122/odd-realities-protocol';

import {
  chunkByCodePoints,
  G2AppsLocalEngine,
  noteIdBytes,
  type NotePage,
  type TelepromptPage,
} from './local-engine';
import type {
  ConversateTurn,
  LocalNote,
  LocalQuickItem,
} from './types';

export type NextMagic = () => number;

export function quicklistWireUid(id: Int64): number {
  const big = typeof id === 'bigint' ? id : BigInt(id);
  return Number(BigInt.asIntN(32, big));
}

export function quicklistWireItem(
  item: LocalQuickItem,
  index: number,
  timestamp: bigint,
): {
  uid: number;
  index: number;
  isCompleted: boolean;
  timestamp: bigint;
  title: string;
  errorCode: number;
  tsType: number;
} {
  return {
    uid: quicklistWireUid(item.id),
    index,
    isCompleted: item.done,
    timestamp,
    title: item.text,
    errorCode: 0,
    tsType: QuicklistProto.TsType.DATETIME,
  };
}

export function buildNoteListPackets(
  engine: G2AppsLocalEngine,
  request: { readonly dir: number; readonly requestId: number },
  nextMagic: NextMagic,
): { readonly first: Uint8Array; readonly end: Uint8Array } {
  const items = engine.allNotes().map((note) => ({
    noteId: noteIdBytes(note.id),
    displayTime: '',
    isPinned: false,
    title: note.title,
    summary: note.body.replace(/\n/g, ' ').slice(0, 80),
  }));
  return {
    first: NoteProto.listItem(
      nextMagic(),
      1,
      NoteProto.UpdateType.FULL,
      request.dir,
      NoteProto.BatchStatus.OK,
      items,
      0,
      null,
      request.requestId,
    ),
    end: NoteProto.listItem(
      nextMagic(),
      1,
      NoteProto.UpdateType.FULL,
      request.dir,
      NoteProto.BatchStatus.NO_MORE,
      [],
      0,
      null,
      request.requestId,
    ),
  };
}

export function buildNoteModifiedListPacket(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
): Uint8Array {
  const items = engine.allNotes().map((note) => ({
    noteId: noteIdBytes(note.id),
    displayTime: '',
    isPinned: false,
    title: note.title,
    summary: note.body.replace(/\n/g, ' ').slice(0, 80),
  }));
  return NoteProto.listItem(
    nextMagic(),
    1,
    NoteProto.UpdateType.MODIFY,
    NoteProto.BatchDir.INIT,
    NoteProto.BatchStatus.OK,
    items,
    0,
    null,
    0,
  );
}

export function buildNoteDetailMetaPacket(
  engine: G2AppsLocalEngine,
  request: { readonly noteId: Uint8Array; readonly requestId: number },
  nextMagic: NextMagic,
): Uint8Array {
  const note = engine.findNoteByWireId(request.noteId);
  const magic = nextMagic();
  if (note === null) {
    return NoteProto.detailMeta(
      magic,
      request.noteId,
      '',
      '',
      false,
      0,
      0,
      7,
      request.requestId,
    );
  }
  const pages = engine.notePagesFor(note);
  return NoteProto.detailMeta(
    magic,
    noteIdBytes(note.id),
    note.title,
    '',
    false,
    pages.length,
    pages[0]?.totalLines ?? 0,
    0,
    request.requestId,
  );
}

export function buildNotePagePacket(
  engine: G2AppsLocalEngine,
  request: { readonly noteId: Uint8Array; readonly pageId: number; readonly requestId: number },
  nextMagic: NextMagic,
): { readonly packet: Uint8Array; readonly page: NotePage | null } {
  const note = engine.findNoteByWireId(request.noteId);
  const magic = nextMagic();
  if (note === null) {
    return {
      packet: NoteProto.detailPage(
        magic,
        request.noteId,
        request.pageId,
        0,
        '',
        0,
        request.requestId,
        7,
      ),
      page: null,
    };
  }
  const pages = engine.notePagesFor(note);
  const page = pages.find((candidate) => candidate.pageId === request.pageId) ?? null;
  const packet = NoteProto.detailPage(
    magic,
    noteIdBytes(note.id),
    request.pageId,
    page?.lineCount ?? 0,
    page?.text ?? '',
    page?.startLine ?? 0,
    request.requestId,
    page === null ? 7 : 0,
  );
  return { packet, page };
}

export function buildNoteDraftAsrPacket(
  replaceFrom: number,
  text: string,
  isFinal: boolean,
  nextMagic: NextMagic,
): Uint8Array {
  const lineCount = text.split('\n').length;
  return NoteProto.draftAsrResult(nextMagic(), replaceFrom, text, lineCount, isFinal);
}

export function buildNoteCommResp(command: number, nextMagic: NextMagic): Uint8Array {
  return NoteProto.commResp(nextMagic(), command, 0);
}

export function buildQuicklistFullSyncPacket(
  engine: G2AppsLocalEngine,
  dataType: number,
  nextMagic: NextMagic,
): Uint8Array {
  const timestamp = engine.quicklistTimestamp();
  const items = engine
    .allQuicklist()
    .map((item, index) => quicklistWireItem(item, index, timestamp));
  return QuicklistProto.multItems(nextMagic(), dataType, items);
}

export function buildQuicklistItemPacket(
  engine: G2AppsLocalEngine,
  item: LocalQuickItem,
  index: number,
  nextMagic: NextMagic,
): Uint8Array {
  return QuicklistProto.item(
    nextMagic(),
    quicklistWireItem(item, index, engine.quicklistTimestamp()),
  );
}

export function buildQuicklistAddPacket(
  engine: G2AppsLocalEngine,
  item: LocalQuickItem,
  nextMagic: NextMagic,
): Uint8Array {
  return QuicklistProto.multItems(
    nextMagic(),
    QuicklistProto.DataType.ADD,
    [quicklistWireItem(item, 0, engine.quicklistTimestamp())],
  );
}

export function buildQuicklistCommResp(ackedCommand: number, nextMagic: NextMagic): Uint8Array {
  return QuicklistProto.commResp(nextMagic(), ackedCommand, 0);
}

export interface TelepromptStartPackets {
  readonly start: Uint8Array;
  readonly firstPage: Uint8Array;
  readonly settings: TelepromptSetting;
  readonly page: TelepromptPage | null;
}

export function buildTelepromptFileListPacket(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
): { readonly packet: Uint8Array; readonly files: readonly TelepromptFile[] } {
  const scripts = engine.telepromptScripts();
  const files = scripts.map((script) => ({ fileId: script.id, filename: script.title }));
  return {
    packet: TelepromptProto.fileList(nextMagic(), files, TelepromptProto.Mode.MANUAL),
    files,
  };
}

export interface TelepromptFile {
  readonly fileId: string;
  readonly filename: string;
}

export function telepromptSettingsFor(page: TelepromptPage): TelepromptSetting {
  return {
    mode: TelepromptProto.Mode.MANUAL,
    startPageId: 0,
    startLineId: 0,
    totalPages: page.totalPages,
    totalLines: page.totalLines,
    displayWidth: 576,
    scrollIntervalMs: 3000,
    countdownSeconds: 3,
    displayLines: 4,
    scrollMode: 0,
  };
}

export function buildTelepromptStartPackets(
  engine: G2AppsLocalEngine,
  fileId: string,
  nextMagic: NextMagic,
): TelepromptStartPackets {
  const pages = engine.telepromptPages(fileId);
  const first = pages.find((page) => page.pageId === 0) ?? pages[0] ?? null;
  const settings = first === null
    ? telepromptSettingsFor({
        key: 'empty',
        fileId,
        pageId: 0,
        startLine: 0,
        lineCount: 0,
        totalPages: 0,
        totalLines: 0,
        text: '',
      })
    : telepromptSettingsFor(first);
  return {
    start: TelepromptProto.start(nextMagic(), settings),
    firstPage: first === null
      ? TelepromptProto.pageData(nextMagic(), { pageId: 0, pageLineCount: 0, pageText: '' })
      : TelepromptProto.pageData(nextMagic(), {
          pageId: first.pageId,
          pageLineCount: first.lineCount,
          pageText: first.text,
        }),
    settings,
    page: first,
  };
}

export function buildTelepromptPagePacket(
  engine: G2AppsLocalEngine,
  fileId: string,
  pageId: number,
  nextMagic: NextMagic,
): { readonly packet: Uint8Array; readonly page: TelepromptPage | null } {
  const page = engine.findTelepromptPage(fileId, pageId);
  return {
    packet: TelepromptProto.pageData(
      nextMagic(),
      page === null
        ? { pageId, pageLineCount: 0, pageText: '' }
        : { pageId: page.pageId, pageLineCount: page.lineCount, pageText: page.text },
    ),
    page,
  };
}

export function buildTelepromptControlPacket(
  cmd: number,
  nextMagic: NextMagic,
): Uint8Array {
  switch (cmd) {
    case TelepromptProto.Ctrl.START:
      return TelepromptProto.control(
        cmd,
        nextMagic(),
        {
          mode: TelepromptProto.Mode.MANUAL,
          startPageId: 0,
          startLineId: 0,
          totalPages: 1,
          totalLines: 1,
          displayWidth: 576,
          scrollIntervalMs: 3000,
          countdownSeconds: 3,
          displayLines: 4,
          scrollMode: 0,
        },
      );
    case TelepromptProto.Ctrl.PAUSE:
      return TelepromptProto.pause(nextMagic());
    case TelepromptProto.Ctrl.RESUME:
      return TelepromptProto.resume(nextMagic());
    default:
      return TelepromptProto.close(nextMagic());
  }
}

export function buildTranscribeStartPackets(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
  text = engine.transcribeText(),
): { readonly start: Uint8Array; readonly results: readonly Uint8Array[]; readonly heartbeat: Uint8Array } {
  const chunks = chunkByCodePoints(text, 14);
  const results: Uint8Array[] = [];
  let accumulated = '';
  chunks.forEach((chunk, index) => {
    accumulated += chunk;
    results.push(
      TranscribeProto.result(
        nextMagic(),
        accumulated,
        index === chunks.length - 1,
        0,
        'Speaker',
      ),
    );
  });
  return {
    start: TranscribeProto.start(nextMagic()),
    results,
    heartbeat: TranscribeProto.heartbeat(nextMagic(), 0),
  };
}

/** `cueDuration` counts seconds in one byte; the firmware refuses the whole message above 255. */
export const CONVERSATE_SETTINGS = { aiCue: 1, transcribe: 1, autoPopEn: 1, useAudio: 1, cueDuration: 5 };

export function buildConversateStartPackets(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
  transcript?: string,
): {
  readonly start: Uint8Array;
  readonly turns: readonly { readonly packet: Uint8Array; readonly tag: Uint8Array | null; readonly turn: ConversateTurn; readonly tagText: string | null }[];
} {
  const sample = transcript === undefined
    ? engine.conversateSamples()
    : { lines: chunkByCodePoints(transcript, 120), tags: [] };
  const start = ConversateProto.start(nextMagic(), CONVERSATE_SETTINGS);
  const turns = sample.lines.map((line, index) => {
    const final = index === sample.lines.length - 1;
    const turn: ConversateTurn = { speaker: 'Speaker', text: line };
    const tagText = final || transcript !== undefined ? null : sample.tags[index] ?? 'KEY';
    const tagType = final ? 0 : index % 12;
    return {
      packet: ConversateProto.transcribeData(nextMagic(), line, final),
      tag: tagText === null
        ? null
        : ConversateProto.tagData(nextMagic(), {
            tagType,
            tagText,
            tagTextExtend: line,
            tagId: index,
          }),
      turn,
      tagText,
    };
  });
  return { start, turns };
}

export function buildConversatePrepNoteListPacket(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
): Uint8Array {
  const notes = engine.allNotes();
  return ConversateProto.prepNoteList(nextMagic(), {
    items: notes.map((note) => ({ id: quicklistWireUid(note.id), title: note.title })),
    selectId: notes[0] === undefined ? 0 : quicklistWireUid(notes[0].id),
    menuConfig: {
      transcribe: 1,
      aiCue: 1,
      curLangKey: 'ko',
      langKeys: [
        ['ko', 'Korean'],
        ['en', 'English'],
      ],
    },
  });
}

export function buildConversatePrepNotePackets(
  engine: G2AppsLocalEngine,
  noteId: number,
  nextMagic: NextMagic,
): readonly Uint8Array[] {
  const note = engine.allNotes().find((candidate) => quicklistWireUid(candidate.id) === noteId)
    ?? engine.allNotes()[0];
  if (note === undefined) return [];
  return engine
    .conversatePrepChunks(note)
    .map((chunk, index) => ConversateProto.prepNotePacket(nextMagic(), index, chunk));
}

export interface NavigationResponse {
  readonly cmd: number;
  readonly magic: number;
  readonly compassDegrees: number | null;
  /** Transport mode the wearer picked in the glasses menu. */
  readonly transportRequest: number | null;
  readonly errorCode: number | null;
  readonly errorMessage: string | null;
}

export function parseNavigationResponse(payload: Uint8Array): NavigationResponse {
  const reader = new ProtoReader(payload);
  const ext = reader.message(3);
  const compass = reader.message(10);
  const transport = reader.message(11);
  return {
    cmd: reader.int(1) ?? 0,
    magic: reader.int(2) ?? 0,
    compassDegrees: compass === null ? null : compass.int(1) ?? 0,
    transportRequest: transport === null ? null : transport.int(1) ?? 0,
    errorCode: optionalIntLocal(ext, 1),
    errorMessage: ext === null ? null : ext.string(2),
  };
}

function optionalIntLocal(reader: import('@hyperlapse122/odd-realities-protocol').ProtoReader | null, field: number): number | null {
  return reader === null ? null : reader.int(field);
}

export function buildNavigationStartPackets(
  destination: string,
  nextMagic: NextMagic,
): readonly Uint8Array[] {
  return [
    NavigationProto.start(nextMagic()),
    NavigationProto.favoriteList(nextMagic(), [
      { name: destination, icon: 1 },
      { name: 'Home', icon: 2 },
      { name: 'Office', icon: 3 },
    ]),
  ];
}

export interface NavigationTick {
  readonly basicInfo: Uint8Array;
  readonly heartbeat: Uint8Array;
  readonly arrive: Uint8Array | null;
  readonly remainDistance: string;
  readonly arrived: boolean;
}

interface NavigationTickOptions {
  readonly destination: string;
  readonly tick: number;
  readonly transportMode: number;
  readonly nextMagic: NextMagic;
}

const remainingDistance = (tick: number): string => `${Math.max(0, 120 - tick * 20)}m`;

/** Basic info carries the transport mode; the glasses ignore a switch request from the phone. */
export function buildNavigationInfoPacket(options: NavigationTickOptions): Uint8Array {
  return NavigationProto.basicInfo(
    options.nextMagic(),
    {
      directionSignIndex: (options.tick % 3) + 1,
      distance: '20m',
      roadName: `${options.destination} direction`,
      spendTime: '2 min',
      remainDistance: remainingDistance(options.tick),
      etaTime: '12:30',
      speed: '1.2m/s',
      method: options.transportMode,
    },
    options.tick,
  );
}

export function buildNavigationTickPackets(options: NavigationTickOptions): NavigationTick {
  const arrived = options.tick >= 6;
  return {
    basicInfo: buildNavigationInfoPacket(options),
    heartbeat: NavigationProto.heartbeat(options.nextMagic()),
    arrive: arrived ? NavigationProto.arrive(options.nextMagic()) : null,
    remainDistance: remainingDistance(options.tick),
    arrived,
  };
}

export function buildTerminalOpenPacket(
  agents: readonly string[],
  sessionId: number | null,
  nextMagic: NextMagic,
): Uint8Array {
  const agentRows = agents.map((displayName, index) => ({
    agentId: index + 1,
    displayName,
  }));
  const sessions = sessionId === null
    ? []
    : [{ sessionId, title: 'Demo session', agentId: 1, state: TerminalProto.SessionState.IDLE }];
  return TerminalProto.open(nextMagic(), {
    agents: agentRows,
    currentSessionId: sessionId ?? 0,
    sessions,
  });
}

export interface TerminalAskPacket {
  readonly payload: Uint8Array;
  readonly txLabel: 'TERM_LIST' | 'TERM_CONTENT' | 'TERM_STATE';
  readonly summary: string;
}

/**
 * A question and its answer. The glasses refuse the state and content of any session but the
 * current one, so the session list that makes it current goes first. Content with an id the glasses
 * know replaces that line, which is how the answer grows. The lines take `contentId` and
 * `contentId + 1`.
 */
export function buildTerminalAskPackets(options: {
  readonly prompt: string;
  readonly sessionId: number;
  readonly contentId: number;
  readonly answer: string;
  readonly nextMagic: NextMagic;
}): readonly TerminalAskPacket[] {
  const { sessionId, nextMagic } = options;
  const { SessionState, ContentKind } = TerminalProto;
  const list = (state: number, summary: string): TerminalAskPacket => ({
    payload: TerminalProto.sessionListUpdate(nextMagic(), {
      currentSessionId: sessionId,
      sessions: [{ sessionId, title: options.prompt.slice(0, 30), agentId: 1, state }],
    }),
    txLabel: 'TERM_LIST',
    summary,
  });
  const content = (id: number, kind: number, text: string, summary: string): TerminalAskPacket => ({
    payload: TerminalProto.contentUpsert(nextMagic(), sessionId, id, kind, text),
    txLabel: 'TERM_CONTENT',
    summary,
  });
  const state = (value: number, summary: string): TerminalAskPacket => ({
    payload: TerminalProto.sessionState(nextMagic(), sessionId, value),
    txLabel: 'TERM_STATE',
    summary,
  });
  let shown = '';
  const chunks = chunkByCodePoints(options.answer, 40);
  return [
    list(SessionState.THINKING, 'Terminal session thinking'),
    content(options.contentId, ContentKind.USER_INPUT, options.prompt, 'Terminal question'),
    state(SessionState.RESPONDING, 'Terminal responding'),
    ...chunks.map((chunk, index) => {
      shown += chunk;
      return content(options.contentId + 1, ContentKind.AGENT_RESULT, shown, `Terminal answer ${index + 1}/${chunks.length}`);
    }),
    state(SessionState.IDLE, 'Terminal idle'),
  ];
}

export function buildDashboardDemoPackets(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
): { readonly weather: Uint8Array; readonly schedules: Uint8Array } {
  const snapshot = engine.snapshot().data;
  const nowSec = engine.unixSecondsBigInt();
  const weather = DashboardProto.weather(nextMagic(), {
    temperature: snapshot.weather.tempC,
    unit: 1,
    type: 1,
    updateTime: nowSec,
    statusString: snapshot.weather.condition,
  });
  const schedules = DashboardProto.schedules(
    nextMagic(),
    snapshot.events.map((event, index) => ({
      scheduleId: index + 1,
      title: event.title,
      location: event.location,
      time: event.time,
      endTimestamp: nowSec + BigInt((index + 1) * 3600),
    })),
  );
  return { weather, schedules };
}

export function buildHealthSnapshotPackets(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
): { readonly single: Uint8Array; readonly mult: Uint8Array; readonly sleep: Uint8Array } {
  const metrics = engine.healthMetrics();
  const nowSec = engine.unixSecondsBigInt();
  const single = HealthProto.single(nextMagic(), metrics[0] ?? {});
  const mult = HealthProto.mult(nextMagic(), {
    dataType: HealthProto.DataType.ALL,
    dataSet: metrics,
    errorCode: 0,
    updatedAt: Number(nowSec & 0xffffffffn),
    historyState: 2,
  });
  const sleepInfo = engine.healthSleep();
  const sleep = HealthProto.sleepDetail(nextMagic(), {
    gradeText: sleepInfo.gradeText,
    startAt: sleepInfo.startAt,
    endAt: sleepInfo.endAt,
    segments: sleepInfo.segments,
    utcOffsetMinutes: engine.offsetMinutes(Number(sleepInfo.startAt) * 1000),
    errorCode: 0,
  });
  return { single, mult, sleep };
}

export function buildMenuInfoPacket(
  engine: G2AppsLocalEngine,
  nextMagic: NextMagic,
): Uint8Array {
  return MenuProto.sendMenuInfo(nextMagic(), engine.menuItems());
}

export function buildOnboardingPacket(
  processId: number,
  subProcessId: number | null,
  nextMagic: NextMagic,
): Uint8Array {
  return OnboardingProto.config(nextMagic(), processId, subProcessId);
}

export function buildTranslateResultPacket(
  source: string,
  target: string,
  endFlag: boolean,
  nextMagic: NextMagic,
): Uint8Array {
  const writer = new ProtoWriter();
  writer.bytesAlways(1, encodeUtf8(source));
  writer.bytesAlways(2, encodeUtf8(target));
  writer.intAlways(3, 0);
  writer.intAlways(4, endFlag ? 1 : 0);
  return G2Package.build(TranslateProto.Cmd.RESULT, nextMagic(), 4, writer.toByteArray());
}

export function buildTranslateControlPacket(
  cmd: number,
  languagePair: string,
  useAudio: boolean,
  nextMagic: NextMagic,
): Uint8Array {
  return TranslateProto.ctrl(nextMagic(), cmd, encodeUtf8(languagePair), useAudio);
}

export function buildTranslateModePacket(mode: number, nextMagic: NextMagic): Uint8Array {
  return TranslateProto.modeSwitch(nextMagic(), mode);
}

export function buildAudioReportStartPacket(prompt: string, nextMagic: NextMagic): Uint8Array {
  return AudioReportProto.start(nextMagic(), prompt);
}

export function buildAudioReportStopPacket(nextMagic: NextMagic): Uint8Array {
  return AudioReportProto.stop(nextMagic());
}

export function buildSyncInfoRequestPacket(nextMagic: NextMagic): Uint8Array {
  return SyncInfoProto.request(nextMagic());
}

export function buildLanguageIndexPacket(index: number, nextMagic: NextMagic): Uint8Array {
  return ModuleConfigProto.systemGeneralSetting(nextMagic(), index);
}

export function buildDashboardAutoClosePacket(value: number, nextMagic: NextMagic): Uint8Array {
  return ModuleConfigProto.dashboardAutoClose(nextMagic(), value);
}

export interface EvenHubPageImage {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly id: number;
  readonly name: string;
}

export function evenHubPageImagesForTiles(tiles: readonly EvenHubImageTile[]): EvenHubPageImage[] {
  return tiles.map((tile, index) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.height,
    id: 10 + index,
    name: `img${index}`,
  }));
}

export function evenHubImageCreatePacket(options: {
  readonly title: string;
  readonly tiles: readonly EvenHubImageTile[];
  readonly sessionId: number;
  readonly nextMagic: NextMagic;
}): Uint8Array {
  return EvenHubProto.createImagePage(
    options.title.slice(0, 14),
    evenHubPageImagesForTiles(options.tiles),
    EvenHubProto.PAGE_WIDGET_ID,
    options.sessionId,
    options.nextMagic(),
  );
}

export function evenHubImageRebuildPacket(options: {
  readonly title: string;
  readonly tiles: readonly EvenHubImageTile[];
  readonly nextMagic: NextMagic;
}): Uint8Array {
  return EvenHubProto.rebuildImagePage(
    options.title.slice(0, 14),
    evenHubPageImagesForTiles(options.tiles),
    options.nextMagic(),
  );
}

export function evenHubImageFragmentPacket(options: {
  readonly tileIndex: number;
  readonly tileBmpSize: number;
  readonly sessionId: number;
  readonly fragmentIndex: number;
  readonly data: Uint8Array;
  readonly nextMagic: NextMagic;
}): Uint8Array {
  return EvenHubProto.imageRawData(
    options.nextMagic(),
    10 + options.tileIndex,
    `img${options.tileIndex}`,
    options.sessionId,
    options.tileBmpSize,
    0,
    options.fragmentIndex,
    options.data.length,
    options.data,
  );
}

export function evenHubMenuItems(names: readonly string[]): Array<{
  name: string;
  itemId: number;
  position: number;
  subItems: Array<{ name: string; itemId: number }>;
  checkedIndex: number;
}> {
  return names.map((name, index) => ({
    name,
    itemId: index + 1,
    position: index,
    subItems: [
      { name: 'Open', itemId: 100 + index },
      { name: 'Settings', itemId: 200 + index },
    ],
    checkedIndex: 0,
  }));
}

export function buildEvenHubMenuPacket(options: {
  readonly title: string;
  readonly itemNames: readonly string[];
  readonly sessionId: number;
  readonly nextMagic: NextMagic;
}): Uint8Array {
  const names = options.itemNames.filter((name) => name.trim().length > 0).slice(0, 10);
  const items = evenHubMenuItems(
    names.length === 0 ? ['Translate', 'Notes', 'Quicklist', 'Even AI'] : names,
  );
  return EvenHubProto.createMenuPage(
    options.title.trim().slice(0, 14) || 'Odd Realities',
    items,
    EvenHubProto.PAGE_WIDGET_ID,
    options.sessionId,
    options.nextMagic(),
  );
}

export interface DashboardExtLayoutParams {
  readonly extPos: number;
  readonly extWidgets: readonly number[];
  readonly extUserExtName: string;
  readonly extMini: boolean;
  readonly extLayoutX: number;
  readonly extLayoutY: number;
  readonly extLayoutHeight: number;
  readonly extLayoutLength: number;
}

export function buildDashboardExtLayoutFile(params: DashboardExtLayoutParams): {
  readonly bytes: Uint8Array;
  readonly parsed: ReturnType<typeof DashboardExtLayout.parse>;
  readonly fragments: readonly Uint8Array[];
  readonly input: LayoutFileInput;
  readonly rejection: string | null;
} {
  const widgets = [...new Set(params.extWidgets)];
  const userExt = widgets.includes(DashboardExtLayout.WIDGET_USER_EXT)
    ? [
        {
          name: params.extUserExtName.trim() || 'Custom widget',
          widgetPositionIndex: widgets.indexOf(DashboardExtLayout.WIDGET_USER_EXT),
          userExtIndex: 0,
          containerType: 0,
          mini: params.extMini,
          layoutX: params.extLayoutX,
          layoutY: params.extLayoutY,
          layoutHeight: Math.max(0, params.extLayoutHeight),
          layoutLength: Math.max(0, params.extLayoutLength),
        },
      ]
    : [];
  const input: LayoutFileInput = {
    pbFileVersion: '1.0.0',
    pos: Math.min(2, Math.max(0, params.extPos)),
    widgetSeq: widgets,
    userExtCfg: userExt,
  };
  const bytes = DashboardExtLayout.encode(input);
  return {
    bytes,
    parsed: DashboardExtLayout.parse(bytes),
    fragments: DashboardExtLayout.fragments(bytes),
    input,
    rejection: DashboardExtLayout.rejection(input),
  };
}

export function buildDashboardExtInfoRequest(nextMagic: NextMagic): Uint8Array {
  return DashboardExtProto.requestPbInfo(nextMagic());
}

export function buildDashboardExtUpgradeRequest(nextMagic: NextMagic): Uint8Array {
  return DashboardExtProto.requestUpgrade(nextMagic());
}

export function buildDashboardExtDataPacket(options: {
  readonly sessionId: number;
  readonly totalSize: number;
  readonly fragmentIndex: number;
  readonly data: Uint8Array;
  readonly nextMagic: NextMagic;
}): Uint8Array {
  return DashboardExtProto.sendPbFileData(
    options.nextMagic(),
    options.sessionId,
    options.totalSize,
    options.fragmentIndex,
    DashboardExtLayout.FRAGMENT_DATA_SIZE,
    options.data,
  );
}

export function buildDashboardExtWidgetCtxResponse(options: {
  readonly widgetPositionIndex: number;
  readonly userExtIndex: number;
  readonly mapSessionId: number;
  readonly mapFragmentIndex: number;
  readonly nextMagic: NextMagic;
}): Uint8Array {
  return DashboardExtProto.widgetCtxResponse(
    options.nextMagic(),
    2,
    options.widgetPositionIndex,
    options.userExtIndex,
    options.mapSessionId,
    options.mapFragmentIndex,
  );
}

export function buildHealthMetricUi(
  data: {
    readonly dataType: number;
    readonly goal: number;
    readonly value: number;
    readonly avgValue: number | null;
    readonly duration: number;
    readonly trend: number | null;
    readonly minValue: number | null;
    readonly maxValue: number | null;
  },
  historyState: number | null = null,
  updatedAt: number | null = null,
) {
  return {
    type: data.dataType,
    label: HealthProto.dataTypeLabel(data.dataType),
    value: data.value,
    goal: data.goal === 0 ? null : data.goal,
    avgValue: data.avgValue,
    duration: data.duration === 0 ? null : data.duration,
    trend: data.trend,
    minValue: data.minValue,
    maxValue: data.maxValue,
    historyState,
    updatedAt,
  };
}

export function buildLocalNoteFromDraft(
  engine: G2AppsLocalEngine,
  draft: string,
  titlePrefix = 'Memo',
): LocalNote | null {
  const trimmed = draft.trim();
  if (trimmed.length === 0) return null;
  const nextId = engine.allNotes().reduce((max, note) => {
    const value = typeof note.id === 'bigint' ? note.id : BigInt(note.id);
    return value > max ? value : max;
  }, 0n) + 1n;
  const id = nextId <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(nextId) : nextId;
  return engine.addNote({ title: `${titlePrefix} ${id}`, body: trimmed, id });
}
