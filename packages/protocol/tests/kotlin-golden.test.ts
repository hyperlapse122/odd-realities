import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { DashboardExtLayout } from '../src/g2/dashboard-ext-layout.js';
import { EfsTransmitProto } from '../src/g2/efs-transmit-proto.js';
import { EvenAiProto } from '../src/g2/even-ai-proto.js';
import { EvenHubProto } from '../src/g2/even-hub-proto.js';
import { NotificationFileJson } from '../src/g2/notification-file-json.js';
import { DashboardExtProto } from '../src/g2/even-services-proto.js';
import { GoMoreLocal } from '../src/gomore/gomore-local.js';
import { R1HealthProtocol } from '../src/ring/r1-health-protocol.js';
import { RingProtocol } from '../src/ring/ring-protocol.js';
import { decodeHex, encodeHex } from '../src/hex.js';

// Captured from the Kotlin reference sources in examples/android by
// packages/protocol/scripts/capture-kotlin-vectors.mjs. The capture script needs
// Node 22+, JDK 17+ (java/javac), Android SDK 36 for the legacy Gradle wrapper,
// and the Kotlin 2.2.20 stdlib in the Gradle cache. It compiles the harness into
// an OS temp directory outside git and overwrites the fixture.
const SOURCE_KOTLIN_SHA256 =
  'd1515c9ee115b59a56a5a21efc48b2aaaacd175faf8fd93744f8a9b1d6015e1c';
const FIXTURE_URL = new URL('./fixtures/kotlin-golden.json', import.meta.url);

interface GoldenCase {
  id: string;
  category: string;
  description: string;
  input: Record<string, unknown>;
  hex: string;
}

interface GoldenFixture {
  sourceKotlinSha256: string;
  cases: GoldenCase[];
}

type GoldenInput = Record<string, unknown>;
type TsCase = (input: GoldenInput) => Uint8Array;

function asRecord(value: unknown, label: string): GoldenInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as GoldenInput;
}

function field(record: GoldenInput, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(record, key)) {
    throw new Error(`Missing fixture field ${key}`);
  }
  return record[key];
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`);
  }
  return value;
}

function asInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer`);
  }
  return value;
}

function asBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`${label} must be a boolean`);
  }
  return value;
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  return value;
}

function stringField(record: GoldenInput, key: string): string {
  return asString(field(record, key), key);
}

function integerField(record: GoldenInput, key: string): number {
  return asInteger(field(record, key), key);
}

function booleanField(record: GoldenInput, key: string): boolean {
  return asBoolean(field(record, key), key);
}

function objectField(record: GoldenInput, key: string): GoldenInput {
  return asRecord(field(record, key), key);
}

function integerArrayField(record: GoldenInput, key: string): number[] {
  return asArray(field(record, key), key).map((value, index) =>
    asInteger(value, `${key}[${index}]`),
  );
}

function hexField(record: GoldenInput, key: string): Uint8Array {
  const text = stringField(record, key);
  if (text.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(text)) {
    throw new Error(`${key} must be even-length hex`);
  }
  const bytes = decodeHex(text);
  if (bytes === null) throw new Error(`${key} must be valid hex`);
  return bytes;
}

function numberRecordField(record: GoldenInput, key: string): Record<string, number> {
  const raw = objectField(record, key);
  const result: Record<string, number> = {};
  for (const [name, value] of Object.entries(raw)) {
    result[name] = asInteger(value, `${key}.${name}`);
  }
  return result;
}

function notificationFromFixture(input: GoldenInput): {
  msgId: bigint;
  appIdentifier: string;
  title: string;
  subtitle: string;
  message: string;
  timeSec: bigint;
  dateText: string;
  displayName: string;
  action: number;
} {
  const timeMs = BigInt(integerField(input, 'timeMs'));
  return {
    msgId: BigInt(integerField(input, 'msgId')),
    appIdentifier: stringField(input, 'appIdentifier'),
    title: stringField(input, 'title'),
    subtitle: stringField(input, 'subtitle'),
    message: stringField(input, 'message'),
    timeSec: BigInt(integerField(input, 'timeSec')),
    dateText: NotificationFileJson.dateText(timeMs, true),
    displayName: stringField(input, 'displayName'),
    action: integerField(input, 'action'),
  };
}

const TS_CASES: Record<string, TsCase> = {
  'dashboard-ext-custom-user-layout': (input) => {
    const watchface = objectField(input, 'watchfaceLayout');
    const userExtCfg = asArray(field(input, 'userExtCfg'), 'userExtCfg').map(
      (value, index) => {
        const widget = asRecord(value, `userExtCfg[${index}]`);
        return {
          name: stringField(widget, 'name'),
          widgetPositionIndex: integerField(widget, 'widgetPositionIndex'),
          userExtIndex: integerField(widget, 'userExtIndex'),
          containerType: integerField(widget, 'containerType'),
          mini: booleanField(widget, 'mini'),
          layoutX: integerField(widget, 'layoutX'),
          layoutY: integerField(widget, 'layoutY'),
          layoutHeight: integerField(widget, 'layoutHeight'),
          layoutLength: integerField(widget, 'layoutLength'),
          iconRawData: hexField(widget, 'iconDataHex'),
          setupStatus: integerField(widget, 'setupStatus'),
        };
      },
    );
    const file = {
      pbFileVersion: stringField(input, 'pbFileVersion'),
      pos: integerField(input, 'pos'),
      widgetSeq: integerArrayField(input, 'widgetSeq'),
      watchfaceLayout: {
        clockType: integerField(watchface, 'clockType'),
        leftSelect: integerField(watchface, 'leftSelect'),
        rightSelect: integerField(watchface, 'rightSelect'),
        alignIndex: integerField(watchface, 'alignIndex'),
        dateEn: integerField(watchface, 'dateEn'),
        temperatureEn: integerField(watchface, 'temperatureEn'),
        worldClockCnt: integerField(watchface, 'worldClockCnt'),
      },
      userExtCfg,
    };
    // The Kotlin app wrote all 64 hash characters, which firmware 2.5.0.14 rejects.
    const pbFileHashCode = DashboardExtLayout.sha256Hex(DashboardExtLayout.encodeWithoutHash(file));
    return DashboardExtLayout.encode({ ...file, pbFileHashCode });
  },
  'dashboard-ext-send-file-compressed-fragment': (input) =>
    DashboardExtProto.sendPbFileData(
      integerField(input, 'magic'),
      integerField(input, 'sessionId'),
      integerField(input, 'totalSize'),
      integerField(input, 'fragmentIndex'),
      integerField(input, 'fragmentPacketSize'),
      hexField(input, 'dataHex'),
      integerField(input, 'compressMode'),
    ),
  'dashboard-ext-widget-ctx-response': (input) =>
    DashboardExtProto.widgetCtxResponse(
      integerField(input, 'magic'),
      integerField(input, 'subCmd'),
      integerField(input, 'widgetPositionIndex'),
      integerField(input, 'userExtIndex'),
      integerField(input, 'mapSessionId'),
      integerField(input, 'mapFragmentIndex'),
    ),
  'efs-android-notification-start-payload': (input) => {
    const notification = notificationFromFixture(
      objectField(input, 'notification'),
    );
    const json = NotificationFileJson.notificationJson(notification);
    return EfsTransmitProto.buildStartPayload(
      integerField(input, 'fileType'),
      encodeUtf8(json),
      stringField(input, 'path'),
    );
  },
  'evenai-history-item-prompt-agent-topic': (input) => {
    const recordInput = objectField(input, 'record');
    const askInput = objectField(recordInput, 'ask');
    const replyInput = objectField(recordInput, 'reply');
    const promptInput = objectField(recordInput, 'prompt');
    const agentInput = objectField(recordInput, 'agentSwitchInfo');
    const topicInput = objectField(input, 'topic');
    const record = {
      createdAtUtcS: BigInt(integerField(recordInput, 'createdAtUtcS')),
      ask: {
        cmdCnt: integerField(askInput, 'cmdCnt'),
        streamEnable: integerField(askInput, 'streamEnable'),
        textMode: integerField(askInput, 'textMode'),
        text: stringField(askInput, 'text'),
        errorCode: integerField(askInput, 'errorCode'),
        replaceFrom: integerField(askInput, 'replaceFrom'),
        turnId: BigInt(integerField(askInput, 'turnId')),
        id: BigInt(integerField(askInput, 'id')),
      },
      reply: {
        cmdCnt: integerField(replyInput, 'cmdCnt'),
        streamEnable: integerField(replyInput, 'streamEnable'),
        textMode: integerField(replyInput, 'textMode'),
        text: stringField(replyInput, 'text'),
        errorCode: integerField(replyInput, 'errorCode'),
        fTextEnd: integerField(replyInput, 'fTextEnd'),
        turnId: BigInt(integerField(replyInput, 'turnId')),
        id: BigInt(integerField(replyInput, 'id')),
      },
      prompt: {
        promptType: integerField(promptInput, 'promptType'),
        errorCode: integerField(promptInput, 'errorCode'),
        turnId: BigInt(integerField(promptInput, 'turnId')),
        id: BigInt(integerField(promptInput, 'id')),
        text: stringField(promptInput, 'text'),
      },
      agentSwitchInfo: {
        id: BigInt(integerField(agentInput, 'id')),
        primaryText: stringField(agentInput, 'primaryText'),
        secondaryText: stringField(agentInput, 'secondaryText'),
        anchorId: BigInt(integerField(agentInput, 'anchorId')),
      },
    };
    const topic = {
      topicId: BigInt(integerField(topicInput, 'topicId')),
      anchorId: BigInt(integerField(topicInput, 'anchorId')),
      title: stringField(topicInput, 'title'),
      startAtUtcS: BigInt(integerField(topicInput, 'startAtUtcS')),
      endAtUtcS: BigInt(integerField(topicInput, 'endAtUtcS')),
      recordCount: integerField(topicInput, 'recordCount'),
      timeText: stringField(topicInput, 'timeText'),
    };
    return EvenAiProto.historyPageItem(
      integerField(input, 'magic'),
      integerField(input, 'sessionId'),
      integerField(input, 'requestId'),
      integerField(input, 'direction'),
      integerField(input, 'itemIndex'),
      record,
      topic,
    );
  },
  'evenai-history-page-end-error-newer': (input) =>
    EvenAiProto.historyPageEnd(
      integerField(input, 'magic'),
      integerField(input, 'sessionId'),
      integerField(input, 'requestId'),
      integerField(input, 'direction'),
      integerField(input, 'status'),
      integerField(input, 'itemCount'),
      booleanField(input, 'hasOlder'),
      booleanField(input, 'hasNewer'),
    ),
  'evenai-skill-action-confirm-error': (input) =>
    EvenAiProto.skillActionConfirm(
      integerField(input, 'magic'),
      integerField(input, 'sessionId'),
      integerField(input, 'skillInstanceId'),
      integerArrayField(input, 'selectedActionIds'),
      integerField(input, 'errorCode'),
    ),
  'evenai-skill-multiselect-actions': (input) => {
    const info = objectField(input, 'info');
    const actionUi = objectField(info, 'actionUi');
    const valueUi = objectField(info, 'valueUi');
    const actions = asArray(field(actionUi, 'actions'), 'actions').map(
      (value, index) => {
        const action = asRecord(value, `actions[${index}]`);
        return {
          actionId: integerField(action, 'actionId'),
          text: stringField(action, 'text'),
        };
      },
    );
    return EvenAiProto.skill(
      integerField(input, 'magic'),
      integerField(input, 'sessionId'),
      {
        streamEnable: integerField(info, 'streamEnable'),
        skillId: integerField(info, 'skillId'),
        skillParam: integerField(info, 'skillParam'),
        text: stringField(info, 'text'),
        errorCode: integerField(info, 'errorCode'),
        fTextEnd: integerField(info, 'fTextEnd'),
        skillInstanceId: integerField(info, 'skillInstanceId'),
        actionUi: {
          primaryText: stringField(actionUi, 'primaryText'),
          secondaryText: stringField(actionUi, 'secondaryText'),
          actions,
          focusedActionId: integerField(actionUi, 'focusedActionId'),
          selectionMode: integerField(actionUi, 'selectionMode'),
          selectedActionIds: integerArrayField(actionUi, 'selectedActionIds'),
          minSelectionCount: integerField(actionUi, 'minSelectionCount'),
          maxSelectionCount: integerField(actionUi, 'maxSelectionCount'),
        },
        valueUi: {
          distance: integerField(valueUi, 'distance'),
          resultText: stringField(valueUi, 'resultText'),
        },
        turnId: BigInt(integerField(info, 'turnId')),
        id: BigInt(integerField(info, 'id')),
      },
    );
  },
  'evenhub-image-page-mixed-layout': (input) => {
    const images = asArray(field(input, 'images'), 'images').map(
      (value, index) => {
        const image = asRecord(value, `images[${index}]`);
        return {
          x: integerField(image, 'x'),
          y: integerField(image, 'y'),
          width: integerField(image, 'width'),
          height: integerField(image, 'height'),
          id: integerField(image, 'id'),
          name: stringField(image, 'name'),
        };
      },
    );
    return EvenHubProto.createImagePage(
      stringField(input, 'title'),
      images,
      integerField(input, 'widgetId'),
      integerField(input, 'sessionId'),
      integerField(input, 'magic'),
    );
  },
  'evenhub-image-raw-fragment': (input) =>
    EvenHubProto.imageRawData(
      integerField(input, 'magic'),
      integerField(input, 'containerId'),
      stringField(input, 'containerName'),
      integerField(input, 'mapSessionId'),
      integerField(input, 'mapTotalSize'),
      integerField(input, 'compressMode'),
      integerField(input, 'fragmentIndex'),
      integerField(input, 'fragmentPacketSize'),
      hexField(input, 'dataHex'),
    ),
  'evenhub-menu-page-nested-layout': (input) => {
    const items = asArray(field(input, 'items'), 'items').map((value, index) => {
      const item = asRecord(value, `items[${index}]`);
      const checkedRaw = field(item, 'checkedIndex');
      let checkedIndex: number | null;
      if (checkedRaw === null) {
        checkedIndex = null;
      } else {
        checkedIndex = asInteger(checkedRaw, `items[${index}].checkedIndex`);
      }
      const subItems = asArray(field(item, 'subItems'), `items[${index}].subItems`).map(
        (subValue, subIndex) => {
          const sub = asRecord(
            subValue,
            `items[${index}].subItems[${subIndex}]`,
          );
          return {
            name: stringField(sub, 'name'),
            itemId: integerField(sub, 'itemId'),
          };
        },
      );
      return {
        name: stringField(item, 'name'),
        itemId: integerField(item, 'itemId'),
        position: integerField(item, 'position'),
        subItems,
        checkedIndex,
      };
    });
    return EvenHubProto.createMenuPage(
      stringField(input, 'title'),
      items,
      integerField(input, 'widgetId'),
      integerField(input, 'sessionId'),
      integerField(input, 'magic'),
    );
  },
  'gomore-local-key-deterministic': (input) =>
    encodeUtf8(
      GoMoreLocal.localKeyForDevice(
        stringField(input, 'uuid'),
        stringField(input, 'serial'),
      ),
    ),
  'gomore-offline-health-ready-json': (input) => {
    const rawFrames = asArray(field(input, 'rawFrames'), 'rawFrames').map(
      (value, index) => {
        const frame = asRecord(value, `rawFrames[${index}]`);
        return {
          time: stringField(frame, 'time'),
          metric: stringField(frame, 'metric'),
          summary: stringField(frame, 'summary'),
          hex: stringField(frame, 'hex'),
          values: numberRecordField(frame, 'values'),
          epochMs: integerField(frame, 'epochMs'),
          moduleWire: integerField(frame, 'moduleWire'),
          cmdWire: integerField(frame, 'cmdWire'),
          subWire: integerField(frame, 'subWire'),
          status: integerField(frame, 'status'),
        };
      },
    );
    const health = GoMoreLocal.buildOfflineHealth(
      integerField(input, 'nowSec'),
      stringField(input, 'seed'),
      rawFrames,
      0,
    );
    return encodeUtf8(
      GoMoreLocal.readyJson(health, integerField(input, 'generatedAtMs')),
    );
  },
  'notification-json-special': (input) =>
    encodeUtf8(
      NotificationFileJson.notificationJson(
        notificationFromFixture(objectField(input, 'notification')),
      ),
    ),
  'r1-v2-health-sport-run-start': (input) =>
    R1HealthProtocol.sportRunStart(
      integerField(input, 'seq'),
      hexField(input, 'payloadHex'),
    ),
  'r1-v2-health-temperature-day-selector': (input) =>
    R1HealthProtocol.temperatureDaily(
      integerField(input, 'seq'),
      R1HealthProtocol.daySelectorPayload(integerField(input, 'dayIndex')),
    ),
  'r1-v2-time-sync-utc': (input) =>
    RingProtocol.timeSync(
      integerField(input, 'seq'),
      integerField(input, 'unixSec'),
      0,
    ),
};

function parseFixture(raw: string): GoldenFixture {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid fixture JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const root = asRecord(parsed, 'fixture');
  const rootKeys = Object.keys(root).sort();
  if (
    rootKeys.length !== 2 ||
    rootKeys[0] !== 'cases' ||
    rootKeys[1] !== 'sourceKotlinSha256'
  ) {
    throw new Error('Fixture root must contain exactly cases and sourceKotlinSha256');
  }
  const sourceKotlinSha256 = asString(root['sourceKotlinSha256'], 'sourceKotlinSha256');
  if (sourceKotlinSha256 !== SOURCE_KOTLIN_SHA256) {
    throw new Error(`Fixture source Kotlin SHA must be ${SOURCE_KOTLIN_SHA256}`);
  }
  const rawCases = asArray(root['cases'], 'cases');
  if (rawCases.length === 0) throw new Error('Fixture cases must not be empty');
  const seen = new Set<string>();
  const cases: GoldenCase[] = rawCases.map((value, index) => {
    const entry = asRecord(value, `cases[${index}]`);
    const entryKeys = Object.keys(entry).sort();
    const expectedKeys = ['category', 'description', 'hex', 'id', 'input'];
    if (
      entryKeys.length !== expectedKeys.length ||
      entryKeys.some((key, keyIndex) => key !== expectedKeys[keyIndex])
    ) {
      throw new Error(
        `Fixture case ${index} must contain exactly category, description, hex, id, input`,
      );
    }
    const id = asString(entry['id'], `cases[${index}].id`);
    if (id.length === 0) throw new Error(`Fixture case ${index} has empty id`);
    if (!Object.prototype.hasOwnProperty.call(TS_CASES, id)) {
      throw new Error(`Unknown fixture case id: ${id}`);
    }
    if (seen.has(id)) throw new Error(`Duplicate fixture case id: ${id}`);
    seen.add(id);
    const category = asString(entry['category'], `cases[${index}].category`);
    if (category.length === 0) {
      throw new Error(`Fixture case ${id} has empty category`);
    }
    const description = asString(
      entry['description'],
      `cases[${index}].description`,
    );
    if (description.length === 0) {
      throw new Error(`Fixture case ${id} has empty description`);
    }
    const input = asRecord(entry['input'], `cases[${index}].input`);
    if (Object.keys(input).length === 0) {
      throw new Error(`Fixture case ${id} has empty input`);
    }
    const hex = asString(entry['hex'], `cases[${index}].hex`);
    if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) {
      throw new Error(`Fixture case ${id} hex must be non-empty even-length lowercase hex`);
    }
    return { id, category, description, input, hex };
  });
  const actualIds = cases.map((entry) => entry.id);
  for (let index = 1; index < actualIds.length; index += 1) {
    if (actualIds[index - 1]! >= actualIds[index]!) {
      throw new Error('Fixture cases must be sorted by id');
    }
  }
  const expectedIds = Object.keys(TS_CASES).sort();
  if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
    throw new Error('Fixture case ids do not match the TypeScript comparison cases');
  }
  return { sourceKotlinSha256, cases };
}

function actualHexFor(golden: GoldenCase): string {
  const check = TS_CASES[golden.id];
  if (check === undefined) {
    throw new Error(`No TypeScript check registered for ${golden.id}`);
  }
  return encodeHex(check(golden.input)).toLowerCase();
}

function assertCaseMatches(golden: GoldenCase): void {
  const actual = actualHexFor(golden);
  if (actual !== golden.hex) {
    throw new Error(
      `Byte mismatch for ${golden.id}\nKotlin:     ${golden.hex}\nTypeScript: ${actual}`,
    );
  }
}

const fixture = parseFixture(readFileSync(FIXTURE_URL, 'utf8'));

/**
 * Byte ranges where the port follows the glasses firmware instead of the Kotlin app. The Kotlin
 * file START leaves the file type at 0, adds 2 to the size and carries an IEEE CRC-32; the
 * firmware reads all three and rejects the file.
 */
const FIRMWARE_CORRECTED: Readonly<Record<string, readonly [number, number]>> = {
  'efs-android-notification-start-payload': [1, 13],
};

describe('Kotlin golden protocol vectors', () => {
  it('pins the Kotlin source SHA and covers each requested category', () => {
    expect(fixture.sourceKotlinSha256).toBe(SOURCE_KOTLIN_SHA256);
    expect(fixture.cases.length).toBeGreaterThanOrEqual(8);
    expect(new Set(fixture.cases.map((entry) => entry.category))).toEqual(
      new Set([
        'dashboard-ext',
        'efs',
        'evenai',
        'evenhub',
        'gomore',
        'notification',
        'r1-v2',
      ]),
    );
  });

  for (const golden of fixture.cases) {
    it(`${golden.id} matches Kotlin bytes`, () => {
      const [from, to] = FIRMWARE_CORRECTED[golden.id] ?? [0, 0];
      const compared = (hex: string): string => hex.slice(0, from * 2) + hex.slice(to * 2);
      expect(compared(actualHexFor(golden))).toBe(compared(golden.hex));
    });
  }
});

describe('Kotlin golden fixture validation', () => {
  it('rejects malformed JSON, wrong source SHA, malformed cases, and unknown ids', () => {
    const rawText = readFileSync(FIXTURE_URL, 'utf8');
    const raw = asRecord(JSON.parse(rawText), 'fixture');
    const rawCases = asArray(raw['cases'], 'cases').map((entry, index) =>
      asRecord(entry, `cases[${index}]`),
    );
    expect(() => parseFixture('{')).toThrow(/Invalid fixture JSON/);
    expect(() =>
      parseFixture(
        JSON.stringify({ ...raw, sourceKotlinSha256: '0'.repeat(64) }),
      ),
    ).toThrow(/source Kotlin SHA/);
    expect(() =>
      parseFixture(
        JSON.stringify({
          ...raw,
          cases: rawCases.map((entry, index) =>
            index === 0 ? { ...entry, hex: String(entry['hex']).toUpperCase() } : entry,
          ),
        }),
      ),
    ).toThrow(/lowercase hex/);
    expect(() =>
      parseFixture(
        JSON.stringify({
          ...raw,
          cases: rawCases.map((entry, index) => {
            if (index !== 0) return entry;
            return {
              id: entry['id'],
              category: entry['category'],
              input: entry['input'],
              hex: entry['hex'],
            };
          }),
        }),
      ),
    ).toThrow(/must contain exactly/);
    expect(() =>
      parseFixture(JSON.stringify({ ...raw, cases: rawCases.slice(0, -1) })),
    ).toThrow(/case ids do not match/);
    expect(() =>
      parseFixture(
        JSON.stringify({
          ...raw,
          cases: rawCases.map((entry, index) =>
            index === 0 ? { ...entry, id: 'unknown-case' } : entry,
          ),
        }),
      ),
    ).toThrow(/Unknown fixture case id/);
  });

  it('fails comparison when expected bytes or inputs are tampered', () => {
    const sample = fixture.cases.find(
      (entry) => entry.id === 'dashboard-ext-widget-ctx-response',
    );
    if (sample === undefined) {
      throw new Error('Missing dashboard-ext-widget-ctx-response fixture case');
    }
    const tamperedHex =
      sample.hex.slice(0, -1) + (sample.hex.endsWith('0') ? '1' : '0');
    expect(() => assertCaseMatches({ ...sample, hex: tamperedHex })).toThrow(
      /Byte mismatch/,
    );
    const tamperedInput = {
      ...sample,
      input: {
        ...sample.input,
        magic: integerField(sample.input, 'magic') + 1,
      },
    };
    expect(() => assertCaseMatches(tamperedInput)).toThrow(/Byte mismatch/);
  });
});
