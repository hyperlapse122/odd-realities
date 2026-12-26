import {
  EvenAiHistoryDirection,
  MockBackend,
  type EvenAiHistoryPageRequest,
  type EvenAiHistoryRecord,
  type EvenAiHistoryTopic,
} from '@hyperlapse122/odd-realities-protocol';

import {
  formatHistoryTimestamp,
  historyRecordViewFromProtocol,
  type EvenAiHistoryRecordView,
} from './model';

export interface MockAiClock {
  readonly nowMs: number;
  readonly offsetMinutes: number;
}

export interface LocalHistoryRecord {
  readonly createdAtUtcS: bigint;
  readonly ask: string;
  readonly reply: string;
  readonly askId: bigint;
  readonly replyId: bigint;
  readonly turnId: bigint;
}

export interface LocalHistoryPage {
  readonly page: readonly LocalHistoryRecord[];
  readonly hasOlder: boolean;
  readonly hasNewer: boolean;
  readonly topic: EvenAiHistoryTopic;
}

const LOCAL_HISTORY_LIMIT = 100;
const DEFAULT_MAX_RECORDS = 20;

export function mockAiAnswer(question: string, clock: MockAiClock): string {
  return MockBackend.aiAnswer(question, '', clock.nowMs, clock.offsetMinutes);
}

export function normalizeMockQuestion(question: string): string {
  const trimmed = question.trim();
  return trimmed.length === 0 ? 'Hello Even, what can you do?' : trimmed;
}

export function defaultHistoryAnchor(direction: number, clock: MockAiClock): bigint {
  const nowUnixS = BigInt(Math.floor(clock.nowMs / 1000));
  if (direction === EvenAiHistoryDirection.OLDER) return nowUnixS;
  if (direction === EvenAiHistoryDirection.NEWER) return nowUnixS - 6n * 3600n;
  return 0n;
}

export function seedLocalHistory(
  clock: MockAiClock,
  startSeq: bigint,
): { readonly records: readonly LocalHistoryRecord[]; readonly nextSeq: bigint } {
  const baseUnixS = BigInt(Math.floor(clock.nowMs / 1000)) - 3n * 3600n;
  const seeds: readonly (readonly [string, string])[] = [
    ['How is the weather today?', '[Mock] It is sunny and 22°C today.'],
    [
      'What is on my schedule today?',
      '[Mock] You have 3 events today: design review, walk, evening meeting.',
    ],
    [
      'How to use translation',
      '[Mock] You can enable live translation via the Translate service (0x05).',
    ],
  ];
  let seq = startSeq;
  const records: LocalHistoryRecord[] = [];
  seeds.forEach(([ask, reply], index) => {
    const turnId = BigInt(index + 1);
    seq += 1n;
    const askId = seq;
    seq += 1n;
    const replyId = seq;
    records.push({
      createdAtUtcS: baseUnixS + BigInt(index) * 600n,
      ask,
      reply,
      askId,
      replyId,
      turnId,
    });
  });
  return { records, nextSeq: seq };
}

export function createLocalHistoryRecord(
  question: string,
  answer: string,
  turnId: bigint,
  createdAtUtcS: bigint,
  startSeq: bigint,
): { readonly record: LocalHistoryRecord; readonly nextSeq: bigint } {
  const askId = startSeq + 1n;
  const replyId = startSeq + 2n;
  return {
    record: {
      createdAtUtcS,
      ask: question,
      reply: answer,
      askId,
      replyId,
      turnId,
    },
    nextSeq: replyId,
  };
}

export function appendLocalHistory(
  records: readonly LocalHistoryRecord[],
  record: LocalHistoryRecord,
): readonly LocalHistoryRecord[] {
  const next = [...records, record];
  return next.length > LOCAL_HISTORY_LIMIT
    ? next.slice(next.length - LOCAL_HISTORY_LIMIT)
    : next;
}

export function localHistoryToProtocol(record: LocalHistoryRecord): EvenAiHistoryRecord {
  return {
    createdAtUtcS: record.createdAtUtcS,
    ask: {
      cmdCnt: 0,
      streamEnable: 0,
      textMode: 0,
      text: record.ask,
      errorCode: 0,
      replaceFrom: 0,
      turnId: record.turnId,
      id: record.askId,
    },
    reply: {
      cmdCnt: 0,
      streamEnable: 1,
      textMode: 0,
      text: record.reply,
      errorCode: 0,
      fTextEnd: 1,
      turnId: record.turnId,
      id: record.replyId,
    },
    skill: null,
    prompt: null,
    agentSwitchInfo: null,
  };
}

function compareRecords(left: LocalHistoryRecord, right: LocalHistoryRecord): number {
  if (left.createdAtUtcS !== right.createdAtUtcS) {
    return left.createdAtUtcS < right.createdAtUtcS ? -1 : 1;
  }
  if (left.askId !== right.askId) return left.askId < right.askId ? -1 : 1;
  return 0;
}

export function selectLocalHistoryPage(
  records: readonly LocalHistoryRecord[],
  request: EvenAiHistoryPageRequest,
  offsetMinutes: number,
): LocalHistoryPage {
  const sorted = [...records].sort(compareRecords);
  const maxRecords = request.maxRecords > 0 ? request.maxRecords : DEFAULT_MAX_RECORDS;
  let page: LocalHistoryRecord[];
  if (request.direction === EvenAiHistoryDirection.OLDER) {
    page =
      request.anchorId === 0n
        ? sorted.slice(0, maxRecords)
        : sorted.filter((record) => record.createdAtUtcS < request.anchorId).slice(-maxRecords);
  } else if (request.direction === EvenAiHistoryDirection.NEWER) {
    page =
      request.anchorId === 0n
        ? sorted.slice(-maxRecords)
        : sorted.filter((record) => record.createdAtUtcS > request.anchorId).slice(0, maxRecords);
  } else {
    page = sorted.slice(-maxRecords);
  }
  const oldest = sorted[0]?.createdAtUtcS ?? 0n;
  const newest = sorted[sorted.length - 1]?.createdAtUtcS ?? 0n;
  const startAtUtcS = page[0]?.createdAtUtcS ?? 0n;
  const endAtUtcS = page[page.length - 1]?.createdAtUtcS ?? 0n;
  const hasOlder = page.length > 0 && startAtUtcS > oldest;
  const hasNewer = page.length > 0 && endAtUtcS < newest;
  const lastRecord = page[page.length - 1];
  const topicTime =
    lastRecord === undefined
      ? ''
      : formatHistoryTimestamp(lastRecord.createdAtUtcS, offsetMinutes, '');
  return {
    page,
    hasOlder,
    hasNewer,
    topic: {
      topicId: 1n,
      anchorId: endAtUtcS,
      title: 'Even AI conversation history',
      startAtUtcS,
      endAtUtcS,
      recordCount: page.length,
      timeText: topicTime,
    },
  };
}

export function localHistoryViews(
  records: readonly LocalHistoryRecord[],
  offsetMinutes: number,
): readonly EvenAiHistoryRecordView[] {
  const sorted = [...records].sort((left, right) => -compareRecords(left, right));
  return sorted.map((record) =>
    historyRecordViewFromProtocol(localHistoryToProtocol(record), 0, null, offsetMinutes),
  );
}
