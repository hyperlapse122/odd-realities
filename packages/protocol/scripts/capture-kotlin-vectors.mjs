#!/usr/bin/env node
import { kotlinSourceSha256 } from '../../../scripts/kotlin-source.mjs';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../..');
const FIXTURE_PATH = join(
  REPO_ROOT,
  'packages/protocol/tests/fixtures/kotlin-golden.json',
);
const HARNESS_PATH = join(SCRIPT_DIR, 'kotlin-golden-harness.java');
const ANDROID_DIR = join(REPO_ROOT, 'examples/android');
const KOTLIN_CLASSES_DIR = join(
  ANDROID_DIR,
  'app/build/tmp/kotlin-classes/debug',
);
const SOURCE_KOTLIN_SHA256 = kotlinSourceSha256(REPO_ROOT);
const HARNESS_CLASS = 'KotlinGoldenHarness';

const HELP = `Usage: node packages/protocol/scripts/capture-kotlin-vectors.mjs [--check] [--help]

Builds the legacy Kotlin protocol classes from examples/android, compiles a temporary
Java harness into an OS temp directory outside git, invokes selected under-tested
Kotlin builders, and writes packages/protocol/tests/fixtures/kotlin-golden.json with
lowercase canonical hex output and the source Kotlin SHA (${SOURCE_KOTLIN_SHA256}).

Options:
  --check   Rebuild and compare against the checked-in fixture without writing it.
  --help    Show this help.

Prerequisites:
  - Node.js 22+.
  - JDK 17+ with java and javac on PATH (the legacy Android module targets JVM 17).
  - Android SDK API 36 / build-tools 36.0.0 exposed through ANDROID_HOME or
    ANDROID_SDK_ROOT for examples/android (Gradle wrapper 8.13; AGP 8.13.1).
  - A Gradle cache (GRADLE_USER_HOME or ~/.gradle) populated by the Gradle build
    with the Kotlin 2.2.20 stdlib jar used on the harness classpath.
  - No firmware files or network-fetched artifacts are read or written.
`;

const CASES = [
  {
    id: 'dashboard-ext-custom-user-layout',
    category: 'dashboard-ext',
    description:
      'DashboardExtLayout.encode of a custom left-position layout with non-default watchface fields, packed widgetSeq, and expanded/mini user widgets plus icon bytes; includes embedded SHA-256 hash.',
    input: {
      pbFileVersion: '2.6.0-custom',
      pos: 0,
      widgetSeq: [0, 3, 6, 7],
      watchfaceLayout: {
        clockType: 2,
        leftSelect: 5,
        rightSelect: 8,
        alignIndex: 1,
        dateEn: 0,
        temperatureEn: 0,
        worldClockCnt: 3,
      },
      userExtCfg: [
        {
          name: 'Custom Weather',
          widgetPositionIndex: 2,
          userExtIndex: 5,
          containerType: 4,
          mini: false,
          layoutX: 12,
          layoutY: 24,
          layoutHeight: 48,
          layoutLength: 132,
          iconDataHex: '01020304',
          setupStatus: 7,
        },
        {
          name: 'Mini',
          widgetPositionIndex: 1,
          userExtIndex: 1,
          containerType: 2,
          mini: true,
          layoutX: 0,
          layoutY: 0,
          layoutHeight: 32,
          layoutLength: 144,
          iconDataHex: '',
          setupStatus: 1,
        },
      ],
    },
  },
  {
    id: 'dashboard-ext-send-file-compressed-fragment',
    category: 'dashboard-ext',
    description:
      'DashboardExtProto.sendPbFileData envelope for a non-zero compression-mode fragment with non-default magic, session, total size, and raw data.',
    input: {
      magic: 13,
      sessionId: 4660,
      totalSize: 5000,
      fragmentIndex: 1,
      fragmentPacketSize: 4094,
      compressMode: 1,
      dataHex: '00017f80ff55aa',
    },
  },
  {
    id: 'dashboard-ext-widget-ctx-response',
    category: 'dashboard-ext',
    description:
      'DashboardExtProto.widgetCtxResponse packet with non-default subcommand, widget position, user extension index, session id, and fragment index.',
    input: {
      magic: 19,
      subCmd: 2,
      widgetPositionIndex: 2,
      userExtIndex: 5,
      mapSessionId: 77,
      mapFragmentIndex: 3,
    },
  },
  {
    id: 'efs-android-notification-start-payload',
    category: 'efs',
    description:
      'EfsTransmitProto.buildStartPayload with the Android notification file type, notification JSON bytes, and a long explicit path truncated to the 63-byte slot.',
    input: {
      fileType: 1,
      path: 'user/notifications/0123456789abcdef0123456789abcdef0123456789abcdef.json',
      notification: {
        msgId: 9876543210123,
        appIdentifier: 'com.example.chat',
        title: 'Quote " and \\ slash',
        subtitle: 'Line\tTab',
        message: 'First\nSecond\rThird \u2022 caf\u00e9',
        timeSec: 1765000123,
        timeMs: 1765000123000,
        displayName: 'Chat App',
        action: 3,
      },
    },
  },
  {
    id: 'evenai-history-item-prompt-agent-topic',
    category: 'evenai',
    description:
      'EvenAiProto.historyPageItem with a NEWER direction, Unicode topic, large 64-bit ids, and a history record covering ask, reply, prompt, and agentSwitchInfo branches.',
    input: {
      magic: 9,
      sessionId: 4,
      requestId: 21,
      direction: 3,
      itemIndex: 5,
      record: {
        createdAtUtcS: 1900000000,
        ask: {
          cmdCnt: 2,
          streamEnable: 1,
          textMode: 0,
          text: 'Find\nnext',
          errorCode: 4096,
          replaceFrom: 3,
          turnId: 123456789012,
          id: 98765432100,
        },
        reply: {
          cmdCnt: 3,
          streamEnable: 1,
          textMode: 0,
          text: 'Next train in 4 min',
          errorCode: 2048,
          fTextEnd: 1,
          turnId: 123456789012,
          id: 98765432101,
        },
        prompt: {
          promptType: 6,
          errorCode: 17,
          turnId: 55,
          id: 66,
          text: 'Prompt \u2022 text',
        },
        agentSwitchInfo: {
          id: 77,
          primaryText: 'Even AI',
          secondaryText: 'Muse',
          anchorId: 88,
        },
      },
      topic: {
        topicId: 501,
        anchorId: 502,
        title: 'Planning \u2022 trip',
        startAtUtcS: 1800000000,
        endAtUtcS: 1800003600,
        recordCount: 8,
        timeText: '12-18 09:00',
      },
    },
  },
  {
    id: 'evenai-history-page-end-error-newer',
    category: 'evenai',
    description:
      'EvenAiProto.historyPageEnd with ERROR status, NEWER direction, false/true pagination flags, and non-default item count.',
    input: {
      magic: 12,
      sessionId: 6,
      requestId: 22,
      direction: 3,
      status: 1,
      itemCount: 7,
      hasOlder: false,
      hasNewer: true,
    },
  },
  {
    id: 'evenai-skill-action-confirm-error',
    category: 'evenai',
    description:
      'EvenAiProto.skillActionConfirm with non-zero error code and multiple selected action ids including explicit zero.',
    input: {
      magic: 13,
      sessionId: 8,
      skillInstanceId: 909,
      selectedActionIds: [0, 7, 12],
      errorCode: 5,
    },
  },
  {
    id: 'evenai-skill-multiselect-actions',
    category: 'evenai',
    description:
      'EvenAiProto.skill carrying a multi-select action sheet, selected action ids including zero, sparse distance-only value UI, and non-zero error/file-end fields.',
    input: {
      magic: 68,
      sessionId: 6,
      info: {
        streamEnable: 1,
        skillId: 7,
        skillParam: 9,
        text: 'Choose items',
        errorCode: 3,
        fTextEnd: 1,
        skillInstanceId: 808,
        actionUi: {
          primaryText: 'Pick',
          secondaryText: 'Multi select',
          actions: [
            { actionId: 4, text: 'Apply' },
            { actionId: 9, text: 'Reset' },
          ],
          focusedActionId: 4,
          selectionMode: 1,
          selectedActionIds: [0, 4, 9],
          minSelectionCount: 1,
          maxSelectionCount: 3,
        },
        valueUi: {
          distance: 120,
          resultText: 'Distance 120m',
        },
        turnId: 12345678901,
        id: 12345678902,
      },
    },
  },
  {
    id: 'evenhub-image-page-mixed-layout',
    category: 'evenhub',
    description:
      'EvenHubProto.createImagePage with three differently positioned image containers, a Unicode title, non-default widget/session ids, and a non-zero magic.',
    input: {
      title: 'Gallery \u2022 1',
      images: [
        { x: 0, y: 32, width: 288, height: 128, id: 10, name: 'hero' },
        { x: 288, y: 32, width: 288, height: 128, id: 11, name: 'side' },
        { x: 144, y: 160, width: 288, height: 96, id: 12, name: 'lower' },
      ],
      widgetId: 10001,
      sessionId: 7,
      magic: 42,
    },
  },
  {
    id: 'evenhub-image-raw-fragment',
    category: 'evenhub',
    description:
      'EvenHubProto.imageRawData compressed fragment carrying non-zero compression mode and binary payload bytes.',
    input: {
      magic: 51,
      containerId: 12,
      containerName: 'tile-1',
      mapSessionId: 77,
      mapTotalSize: 4096,
      compressMode: 1,
      fragmentIndex: 2,
      fragmentPacketSize: 1536,
      dataHex: 'deadbeef007f',
    },
  },
  {
    id: 'evenhub-menu-page-nested-layout',
    category: 'evenhub',
    description:
      'EvenHubProto.createMenuPage with nested sub-items, mixed checked-index presence/null, newline title, and non-default widget/session/magic values.',
    input: {
      title: 'Menu\nEx',
      items: [
        {
          name: 'News',
          itemId: 101,
          position: 0,
          subItems: [
            { name: 'World', itemId: 201 },
            { name: 'Tech', itemId: 202 },
          ],
          checkedIndex: 1,
        },
        {
          name: 'Health',
          itemId: 102,
          position: 1,
          subItems: [],
          checkedIndex: null,
        },
        {
          name: 'Apps',
          itemId: 103,
          position: 2,
          subItems: [{ name: 'Notes', itemId: 301 }],
          checkedIndex: 0,
        },
      ],
      widgetId: 10002,
      sessionId: 9,
      magic: 11,
    },
  },
  {
    id: 'gomore-local-key-deterministic',
    category: 'gomore',
    description:
      'GoMoreLocal.localKeyForDevice preferring a UUID with surrounding whitespace over a serial, producing a deterministic 64-character local key.',
    input: {
      uuid: '  ring-uuid-7F3A  ',
      serial: 'serial-ignored',
    },
  },
  {
    id: 'gomore-offline-health-ready-json',
    category: 'gomore',
    description:
      'GoMoreLocal.buildOfflineHealth and readyJson for a fixed UTC timestamp/seed with heart rate, temperature, ACK exclusion, and sport RAW frames merged into deterministic baseline output.',
    input: {
      nowSec: 1765000000,
      seed: 'ring-7f3a',
      generatedAtMs: 1765000123456,
      rawFrames: [
        {
          time: '12:00:00.000',
          metric: 'heartRate',
          summary: 'heartRate bpm=91',
          hex: '5b',
          values: { bpm: 91 },
          epochMs: 1764999900000,
          moduleWire: 2,
          cmdWire: 1,
          subWire: 2,
          status: 0,
        },
        {
          time: '12:01:00.000',
          metric: 'temperature',
          summary: 'temperature 3682',
          hex: '620e',
          values: { temperature: 3682 },
          epochMs: 1764999960000,
          moduleWire: 2,
          cmdWire: 3,
          subWire: 1,
          status: 0,
        },
        {
          time: '12:01:00.500',
          metric: 'heartRate',
          summary: 'ACK',
          hex: 'ff',
          values: { bpm: 200 },
          epochMs: 1764999961000,
          moduleWire: 2,
          cmdWire: 1,
          subWire: 2,
          status: 1,
        },
        {
          time: '12:01:30.000',
          metric: 'sportRunData',
          summary: 'sport',
          hex: '00',
          values: { duration: 480, distance: 2100, calories: 140 },
          epochMs: 1764999990000,
          moduleWire: 3,
          cmdWire: 8,
          subWire: 0,
          status: 0,
        },
      ],
    },
  },
  {
    id: 'notification-json-special',
    category: 'notification',
    description:
      'NotificationFileJson.notificationJson with escaped quotes/backslashes/newlines/tabs/CR, Unicode text, action=3, and UTC date formatting from a fixed timestamp.',
    input: {
      notification: {
        msgId: 9876543210123,
        appIdentifier: 'com.example.chat',
        title: 'Quote " and \\ slash',
        subtitle: 'Line\tTab',
        message: 'First\nSecond\rThird \u2022 caf\u00e9',
        timeSec: 1765000123,
        timeMs: 1765000123000,
        displayName: 'Chat App',
        action: 3,
      },
    },
  },
  {
    id: 'r1-v2-health-sport-run-start',
    category: 'r1-v2',
    description:
      'R1HealthProtocol.sportRunStart with a non-default sequence id and a four-byte payload.',
    input: {
      seq: 262,
      payloadHex: '01020304',
    },
  },
  {
    id: 'r1-v2-health-temperature-day-selector',
    category: 'r1-v2',
    description:
      'R1HealthProtocol.temperatureDaily with a four-byte little-endian day selector payload.',
    input: {
      seq: 260,
      dayIndex: 3,
    },
  },
  {
    id: 'r1-v2-time-sync-utc',
    category: 'r1-v2',
    description:
      'RingProtocol.timeSync with a fixed timestamp and sequence id under a UTC JVM timezone, covering a 12-byte SET payload and v2 outer/model CRCs.',
    input: {
      seq: 6699,
      unixSec: 1765000123,
    },
  },
];

const EXPECTED_IDS = new Set(CASES.map((entry) => entry.id));
if (EXPECTED_IDS.size !== CASES.length) {
  throw new Error('Duplicate case ids in capture metadata');
}

function parseArgs(argv) {
  let check = false;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP);
      process.exit(0);
    }
    if (arg === '--check') {
      check = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}\n\n${HELP}`);
  }
  return { check };
}

function runOrThrow(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
  });
  if (result.error) {
    throw new Error(`${command} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n');
    throw new Error(
      `${command} ${args.join(' ')} exited with status ${result.status}\n${output}`,
    );
  }
  return result;
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function findFileRecursive(directory, predicate) {
  if (!existsSync(directory)) return null;
  const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) =>
    compareText(left.name, right.name),
  );
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = findFileRecursive(path, predicate);
      if (nested !== null) return nested;
    } else if (entry.isFile() && predicate(entry.name, path)) {
      return path;
    }
  }
  return null;
}

function findKotlinStdlib() {
  const gradleHome = process.env.GRADLE_USER_HOME || join(homedir(), '.gradle');
  const moduleRoot = join(
    gradleHome,
    'caches/modules-2/files-2.1/org.jetbrains.kotlin/kotlin-stdlib',
  );
  const exactVersionDir = join(moduleRoot, '2.2.20');
  const exact = findFileRecursive(
    exactVersionDir,
    (name) =>
      name.startsWith('kotlin-stdlib-') &&
      name.endsWith('.jar') &&
      !name.endsWith('-sources.jar') &&
      !name.endsWith('-javadoc.jar'),
  );
  if (exact !== null) return exact;
  const fallback = findFileRecursive(
    moduleRoot,
    (name) =>
      name.startsWith('kotlin-stdlib-2.2.20') &&
      name.endsWith('.jar') &&
      !name.endsWith('-sources.jar') &&
      !name.endsWith('-javadoc.jar'),
  );
  if (fallback !== null) return fallback;
  throw new Error(
    `Could not find kotlin-stdlib 2.2.20 under ${moduleRoot}. Run the examples/android Gradle build with network/cache available first, or set GRADLE_USER_HOME to the populated Gradle cache.`,
  );
}

function buildLegacyClasses() {
  const gradle = join(ANDROID_DIR, 'gradlew');
  if (!existsSync(gradle)) {
    throw new Error(`Gradle wrapper not found: ${gradle}`);
  }
  process.stdout.write('Building legacy Kotlin classes with Gradle...\n');
  const result = spawnSync(
    gradle,
    ['--no-daemon', ':app:compileDebugKotlin', '--console=plain'],
    {
      cwd: ANDROID_DIR,
      env: process.env,
      stdio: 'inherit',
    },
  );
  if (result.error) {
    throw new Error(`Gradle failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Gradle compileDebugKotlin exited with status ${result.status}`);
  }
  if (!existsSync(KOTLIN_CLASSES_DIR)) {
    throw new Error(`Compiled Kotlin classes not found at ${KOTLIN_CLASSES_DIR}`);
  }
}

function runHarness() {
  const kotlinStdlib = findKotlinStdlib();
  const tempDir = mkdtempSync(join(tmpdir(), 'kotlin-golden-'));
  try {
    const harnessCopy = join(tempDir, 'KotlinGoldenHarness.java');
    const harnessClasses = join(tempDir, 'classes');
    mkdirSync(harnessClasses, { recursive: true });
    writeFileSync(harnessCopy, readFileSync(HARNESS_PATH));
    const classpath = `${KOTLIN_CLASSES_DIR}${delimiter}${kotlinStdlib}`;
    const javac = spawnSync(
      'javac',
      ['-encoding', 'UTF-8', '-cp', classpath, '-d', harnessClasses, harnessCopy],
      { encoding: 'utf8' },
    );
    if (javac.error) {
      throw new Error(`javac failed to start: ${javac.error.message}`);
    }
    if (javac.status !== 0) {
      throw new Error(
        `javac exited with status ${javac.status}\n${[javac.stdout, javac.stderr]
          .filter(Boolean)
          .join('\n')}`,
      );
    }
    const runtimeClasspath = `${harnessClasses}${delimiter}${classpath}`;
    const run = spawnSync(
      'java',
      ['-Duser.timezone=UTC', '-Dfile.encoding=UTF-8', '-cp', runtimeClasspath, HARNESS_CLASS],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    );
    if (run.error) {
      throw new Error(`java failed to start: ${run.error.message}`);
    }
    if (run.status !== 0) {
      throw new Error(
        `Kotlin harness exited with status ${run.status}\n${[run.stdout, run.stderr]
          .filter(Boolean)
          .join('\n')}`,
      );
    }
    const hexById = new Map();
    const lines = run.stdout.split(/\r?\n/).filter((line) => line.length > 0);
    for (const line of lines) {
      const separator = line.indexOf('\t');
      if (separator <= 0) {
        throw new Error(`Unexpected harness output line: ${JSON.stringify(line)}`);
      }
      const id = line.slice(0, separator);
      const hex = line.slice(separator + 1);
      if (!EXPECTED_IDS.has(id)) {
        throw new Error(`Harness emitted unknown case id: ${id}`);
      }
      if (hexById.has(id)) {
        throw new Error(`Harness emitted duplicate case id: ${id}`);
      }
      if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) {
        throw new Error(`Case ${id} emitted non-canonical hex: ${JSON.stringify(hex)}`);
      }
      hexById.set(id, hex);
    }
    const missing = [...EXPECTED_IDS].filter((id) => !hexById.has(id));
    if (missing.length > 0) {
      throw new Error(`Harness did not emit cases: ${missing.sort().join(', ')}`);
    }
    return hexById;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function buildFixture(hexById) {
  const cases = CASES.map((entry) => ({
    id: entry.id,
    category: entry.category,
    description: entry.description,
    input: entry.input,
    hex: hexById.get(entry.id),
  })).sort((left, right) => compareText(left.id, right.id));
  return `${JSON.stringify(
    {
      sourceKotlinSha256: SOURCE_KOTLIN_SHA256,
      cases,
    },
    null,
    2,
  )}\n`;
}

function main() {
  const { check } = parseArgs(process.argv.slice(2));
  buildLegacyClasses();
  const hexById = runHarness();
  const fixtureText = buildFixture(hexById);
  if (check) {
    if (!existsSync(FIXTURE_PATH)) {
      throw new Error(`Fixture does not exist: ${FIXTURE_PATH}`);
    }
    const existing = readFileSync(FIXTURE_PATH, 'utf8');
    if (existing !== fixtureText) {
      const existingLines = existing.split('\n');
      const freshLines = fixtureText.split('\n');
      const maxLines = Math.max(existingLines.length, freshLines.length);
      let lineNumber = 1;
      while (
        lineNumber <= maxLines &&
        existingLines[lineNumber - 1] === freshLines[lineNumber - 1]
      ) {
        lineNumber += 1;
      }
      throw new Error(
        `Captured fixture differs from ${FIXTURE_PATH} at line ${lineNumber}.\nExisting: ${JSON.stringify(
          existingLines[lineNumber - 1],
        )}\nCaptured: ${JSON.stringify(freshLines[lineNumber - 1])}`,
      );
    }
    process.stdout.write(
      `Fixture matches captured Kotlin vectors (${CASES.length} cases, source Kotlin ${SOURCE_KOTLIN_SHA256}).\n`,
    );
    return;
  }
  mkdirSync(dirname(FIXTURE_PATH), { recursive: true });
  writeFileSync(FIXTURE_PATH, fixtureText);
  process.stdout.write(
    `Wrote ${FIXTURE_PATH} (${CASES.length} cases, source Kotlin ${SOURCE_KOTLIN_SHA256}).\n`,
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
