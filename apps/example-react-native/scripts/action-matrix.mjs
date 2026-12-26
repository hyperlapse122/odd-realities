#!/usr/bin/env node
/**
 * Native runtime action matrix. Runs every parity action of `parity/actions.json` on a real app
 * against an in-process emulator bridge and asserts each one on raw bridge evidence. The table is
 * `e2e/action-matrix.mjs`.
 *
 * The host owns the bridge and the matrix; a platform driver (XCUITest, UIAutomator, or the Node
 * react-test-renderer driver) polls `GET /next` for one UI command at a time and answers on
 * `POST /result`. A command is `{ seq, op, target?, text? }` with op tap, type, read, screenshot or
 * done; the answer is `{ seq, ok, text?, enabled?, error? }`.
 *
 * The run ends in `report.json`, whose exit code is the process's: 0 every selected entry passed, 1 an
 * entry failed, 2 it could not run, 3 incomplete, 130 or 143 interrupted. See `matrix-report.mjs`.
 *
 * Usage: node scripts/action-matrix.mjs <ios|android|node> [--reuse-build] [--plant-failure]
 *        [--only <regex>] [--record] [--capture-all] [--build-only] [--soak N] [--drop-every N] [--delay-ms N] [--disconnect-after N] [--battery N]
 *
 * Runs are isolated so several can share a machine. A run owns a run id, an output directory per
 * device, a bridge port, and per-run files on the device. Two things stay
 * shared and are serialized: the generated native tree (a build lock, waited for) and the device
 * (a device lock, which fails fast naming the holder). See `run-context.mjs` and `locks.mjs`.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { constants } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { buildFingerprint, reusableBuild } from './build-record.mjs';
import { groupStopper, spawnGroup } from './child-group.mjs';
import { decodeWireIn, decodeWireOut, parseProtoFields } from './emulator-evidence.mjs';
import { findFileRecursive } from './native-evidence.mjs';
import { HOST_STALL_MS, startWorkbench } from './matrix-gpui.mjs';
import { parseMatrixFaults, startFaultRelay } from './matrix-faults.mjs';
import { createReport, firmwareOf, processExitCode, reproCommand } from './matrix-report.mjs';
import { LockHeldError } from './locks.mjs';
import { claimDevice, deviceFor, deviceFile, lockBuildTree, newRunId, outDirName } from './run-context.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '../..');
const emulatorRoot = join(repoRoot, 'apps/emulator');
const mounted = process.env.MATRIX_MOUNTED;
if (mounted && !['lynx', 'rn'].includes(mounted)) throw Error('Unknown mounted target');
const bundleIdentifier = mounted === 'lynx' ? 'com.oddrealities.example.lynx.matrix' : mounted === 'rn' ? 'com.oddrealities.example.matrix' : 'com.oddrealities.example';
const iosSimUdid = deviceFor('ios');
const androidSerial = deviceFor('android');
const BAKED_BRIDGE_PORT = 47_811;
/** The bridge port a run asks for: `MATRIX_BRIDGE_PORT`, or 0 for a free one the bridge reports. */
const requestedBridgePort = Number(process.env.MATRIX_BRIDGE_PORT ?? 0);
export function androidBridgeRoute(serial, env = process.env) {
  const match = /^emulator-(\d+)$/.exec(serial);
  if (!match || env.MATRIX_ANDROID_REVERSE === '1') return { direct: false, port: BAKED_BRIDGE_PORT };
  const port = Number(env.MATRIX_BRIDGE_PORT ?? 0) || BAKED_BRIDGE_PORT + Number(match[1]) - 5554;
  return { direct: true, port };
}
const androidRoute = androidBridgeRoute(androidSerial);
const directAndroid = androidRoute.direct;
const PLATFORMS = ['ios', 'android', 'node'];
const PLAN_OUTCOMES = new Set(['pass', 'unavailable_on_platform', 'unsupported_by_emulator']);
const RAW_KEYS = ['g2', 'r1', 'raw', 'bridge', 'scanStopped', 'state', 'drew', 'restarted', 'quiet'];
const CLOCK_POLL_MS = 5;
/** Device time between two looks: short at first for what shows briefly, longer when it takes long. */
const FIRST_STEP_MS = 200;
const LONGEST_STEP_MS = 1_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const LINK_TIMEOUT_MS = 30_000;
const FIRMWARE_TIMEOUT_MS = 45_000;
const RECORD_SETTLE_MS = 2_500;
const PLANTED_ACTION = 'action-settings-g2-set-brightness';

/** How the G2 firmware logs a command it did not carry out. */
const FIRMWARE_REJECTS = /unknown (?:command|cmd)|unsupported .*command|handler failed|FrameDataProcess failed|result=-1|ret: -1|decode failed|action execution failed|no match action|No callback found|ignore stale|ignored|req matches failed|dropped: note_id|not allow to|(?:COMM_RESP|RX CONTROL).*err=[1-9]/i;
/**
 * The navigation page logs its own commands this way too, after it has drawn them, and LVGL
 * ignores the alignment of a BMP it then draws.
 */
const FIRMWARE_NOISE = /navigation_ui_reflash_page_handler: receive unknown cmd|lv_draw_buf_init: Data is not aligned, ignored/;
/** Device time an entry waits after its proof, so a late rejection or error still counts. */
const FIRMWARE_SETTLE_MS = 1_000;

function log(message) {
  process.stdout.write(`[action-matrix] ${message}\n`);
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/**
 * The devices run only while the matrix waits for them, and never ahead of the app, which follows the
 * same clock. Every wait and limit below counts that time. A busy computer then makes a run take
 * longer, but changes neither the order of what happens nor the verdict.
 */
export class DeviceTime {
  /** `drive(untilMs)` lets the devices run to `untilMs` and returns the time they have reached. */
  constructor(drive, stallMs = HOST_STALL_MS) {
    this.drive = drive;
    this.stallMs = stallMs;
    this.nowMs = drive(0);
  }

  async run(ms) {
    const untilMs = this.nowMs + ms;
    let movedAt = Date.now();
    for (;;) {
      const nowMs = this.drive(untilMs);
      if (nowMs > this.nowMs) movedAt = Date.now();
      this.nowMs = nowMs;
      if (nowMs >= untilMs) return;
      if (Date.now() - movedAt > this.stallMs) {
        throw new Error(`the devices stood still at ${nowMs} ms for ${this.stallMs / 1000} s: the app stopped following their clock, or the emulator hangs`);
      }
      await sleep(CLOCK_POLL_MS);
    }
  }

  /**
   * Calls `check` with the devices stopped and lets them run a little between calls, until it
   * returns something other than null or `timeoutMs` of device time has passed. Returns that, or
   * null. `check` gets whether this is its last call.
   */
  async until(timeoutMs, check) {
    const deadline = this.nowMs + timeoutMs;
    let stepMs = FIRST_STEP_MS;
    for (;;) {
      const last = this.nowMs >= deadline;
      const found = await check(last);
      if (found !== null || last) return found;
      await this.run(Math.min(stepMs, deadline - this.nowMs));
      stepMs = Math.min(LONGEST_STEP_MS, stepMs * 1.5);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Matrix spec

/** The entry with its platform override applied. */
export function planFor(entry, platform, filtered = false) {
  const override = entry[platform] ?? {};
  const picker = mounted && entry.steps?.some(step => step.tap?.startsWith('picker-option:'));
  const selection = filtered ? { ...entry.whenFiltered, ...override.whenFiltered } : {};
  return {
    outcome: override.outcome ?? entry.outcome ?? 'pass',
    tap: (override.tap ?? entry.tap) !== false,
    reason: override.reason ?? entry.reason,
    rejects: override.rejects ?? entry.rejects,
    expect: selection.expect ?? override.expect ?? entry.expect ?? [],
    prerequisites: override.prerequisites ?? entry.prerequisites ?? [],
    steps: selection.steps ?? override.steps ?? (picker ? entry.node?.steps : null) ?? entry.steps ?? [],
    then: override.then ?? entry.then ?? [],
    timeoutMs: override.timeoutMs ?? entry.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  };
}

/** Loads `e2e/action-matrix.mjs` and fails unless it covers every parity action exactly once. */
export async function loadMatrix(path = join(appRoot, 'e2e/action-matrix.mjs')) {
  const { entries, HEARTBEATS } = await import(pathToFileURL(path).href);
  const parity = JSON.parse(readFileSync(join(appRoot, 'parity/actions.json'), 'utf8')).actions.map((action) => action.testID);
  const seen = new Map();
  for (const entry of entries) seen.set(entry.action, (seen.get(entry.action) ?? 0) + 1);
  const problems = [
    ...parity.filter((id) => !seen.has(id)).map((id) => `missing parity action ${id}`),
    ...[...seen.keys()].filter((id) => !parity.includes(id)).map((id) => `unknown action ${id}`),
    ...[...seen].filter(([, count]) => count > 1).map(([id]) => `duplicate action ${id}`),
  ];
  for (const entry of entries) {
    for (const platform of PLATFORMS) {
      const modes = entry.whenFiltered || entry[platform]?.whenFiltered ? [false, true] : [false];
      for (const filtered of modes) {
        const plan = planFor(entry, platform, filtered);
        const where = `${entry.action} ${platform}${filtered ? ' --only' : ''}`;
        if (!PLAN_OUTCOMES.has(plan.outcome)) problems.push(`${where}: unknown outcome ${plan.outcome}`);
        if (plan.outcome !== 'pass' && !plan.reason) problems.push(`${where}: ${plan.outcome} needs a reason`);
        if (plan.rejects !== undefined && !plan.reason) problems.push(`${where}: an expected firmware rejection needs a reason`);
        if (plan.expect.length === 0) problems.push(`${where}: no expectation`);
        const hasRaw = plan.expect.some((expect) => RAW_KEYS.some((key) => expect[key] !== undefined));
        const hasUi = plan.expect.some((expect) => expect.ui !== undefined);
        if (plan.outcome === 'pass' && !hasRaw) problems.push(`${where}: a pass needs raw evidence`);
        if (plan.outcome !== 'pass' && !hasUi) problems.push(`${where}: ${plan.outcome} must assert the reason the app shows`);
        if (plan.expect.some((expect) => expect.quiet) && !plan.reason) problems.push(`${where}: a quiet action needs a reason`);
      }
    }
  }
  if (problems.length > 0) throw new Error(`action matrix is invalid:\n${problems.join('\n')}`);
  return { entries, heartbeats: HEARTBEATS, parityCount: parity.length };
}

// ---------------------------------------------------------------------------------------------
// Evidence

function hex(value) {
  return `0x${value.toString(16).padStart(2, '0')}`;
}

function topFields(payload) {
  try {
    return parseProtoFields(payload);
  } catch {
    return [];
  }
}

/** The protobuf entry at a nested field path, or null; every step but the last must be bytes. */
function protoAt(payload, path) {
  let fields = topFields(payload);
  for (const [index, number] of path.entries()) {
    const entry = fields.find((candidate) => candidate.field === number);
    if (entry === undefined) return null;
    if (index === path.length - 1) return entry;
    if (entry.bytes === undefined) return null;
    fields = topFields(entry.bytes);
  }
  return null;
}

function describeFrame(frame) {
  const where = `${frame.peer}/${frame.characteristic}#${frame.seq}`;
  if (frame.kind === 'g2') {
    const fields = topFields(frame.payload).map((entry) => entry.field).filter((field) => field > 2);
    return `${where} g2 sid=${hex(frame.serviceId)} cmd=${frame.commandId} fields=${fields.join(',')}`;
  }
  if (frame.kind === 'r1') return `${where} r1 module=${frame.module} cmd=${frame.cmd} sub=${frame.sub}`;
  if (frame.kind === 'undecoded') return `${where} undecoded ${frame.hex.slice(0, 32)} (${frame.error})`;
  return `${where} raw ${frame.hex.slice(0, 32)}`;
}

function g2Matches(frame, expect) {
  if (frame.kind !== 'g2' || frame.peer !== (expect.peer ?? 'g2_r') || frame.serviceId !== expect.g2) return false;
  if (expect.command !== undefined && frame.commandId !== expect.command) return false;
  if (expect.field !== undefined && protoAt(frame.payload, [expect.field]) === null) return false;
  if (expect.path !== undefined) {
    const entry = protoAt(frame.payload, expect.path);
    if (entry === null) return false;
    if (expect.equals !== undefined && entry.varint !== BigInt(expect.equals)) return false;
    if (expect.text !== undefined && (entry.bytes === undefined || !Buffer.from(entry.bytes).toString('utf8').includes(expect.text))) return false;
  }
  return true;
}

function isHeartbeat(frame, heartbeats) {
  return heartbeats.some((beat) => g2Matches(frame, { ...beat, peer: frame.peer }));
}

function needsSnapshot(expect) {
  return expect.state !== undefined || expect.drew !== undefined;
}

function snapshotValue(snapshot, path) {
  return path.split('.').reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), snapshot);
}

/**
 * Checks one expectation against the evidence since the action's tap. Returns the evidence pointer
 * (wire event `peer/characteristic#seq`, bridge command, snapshot path, or UI text) when it holds,
 * otherwise null.
 */
async function checkExpectation(expect, evidence, driver, heartbeats) {
  if (expect.g2 !== undefined) {
    const frame = evidence.frames.find((candidate) => g2Matches(candidate, expect));
    if (frame === undefined) return null;
    if (expect.answered !== true) return `wire_in ${describeFrame(frame)}`;
    const answer = evidence.answers.find((candidate) => candidate.kind === 'g2' && candidate.seq > frame.seq
      && candidate.serviceId === frame.serviceId
      && protoAt(candidate.payload, [2])?.varint === protoAt(frame.payload, [2])?.varint);
    return answer === undefined ? null : `wire_in ${describeFrame(frame)} answered by wire_out ${describeFrame(answer)}`;
  }
  if (expect.r1 !== undefined) {
    const [module, cmd, sub] = expect.r1;
    const matches = (candidate) => candidate.kind === 'r1'
      && candidate.module === module && candidate.cmd === cmd && candidate.sub === sub;
    const text = Buffer.from(expect.text ?? '').toString('hex');
    const frame = evidence.frames.find((candidate) => matches(candidate) && candidate.hex.toLowerCase().includes(text));
    if (expect.silent === true) {
      const line = `ble proto rx:cmd:0x${Buffer.from(expect.r1).toString('hex')}`;
      const taken = evidence.events.find((event) => event.seq > frame?.seq && event.device === 'r1'
        && event.kind === 'r1logs' && event.data.line?.includes(line));
      return taken === undefined ? null : `wire_in ${describeFrame(frame)} taken by the ring at event seq ${taken.seq}`;
    }
    const answer = evidence.answers.find((candidate) => candidate.seq > frame?.seq && matches(candidate));
    return answer === undefined ? null : `wire_in ${describeFrame(frame)} answered by wire_out ${describeFrame(answer)}`;
  }
  if (expect.raw !== undefined) {
    const frame = evidence.frames.find((candidate) => candidate.peer === expect.peer
      && candidate.characteristic === expect.characteristic.toUpperCase()
      && (expect.raw === null || candidate.hex.toLowerCase() === expect.raw.toLowerCase()));
    return frame === undefined ? null : `wire_in ${frame.peer}/${frame.characteristic}#${frame.seq} hex=${frame.hex}`;
  }
  if (expect.bridge !== undefined) {
    const command = evidence.commands.find((candidate) => candidate.type === expect.bridge
      && (expect.peer === undefined || candidate.peer === expect.peer)
      && (candidate.type !== 'subscribe' || candidate.enable === true));
    return command === undefined ? null : `bridge ${command.type} peer=${command.peer} at event seq ${command.eventSeq}`;
  }
  if (expect.scanStopped !== undefined) {
    const last = evidence.lastScanCommand;
    return last?.type === 'scan_stop' ? `bridge latest scan command is scan_stop #${last.index} at event seq ${last.eventSeq}` : null;
  }
  if (expect.state !== undefined) {
    const value = snapshotValue(evidence.snapshot, expect.state);
    return JSON.stringify(value) === JSON.stringify(expect.equals) ? `snapshot ${expect.state}=${JSON.stringify(value)}` : null;
  }
  if (expect.drew !== undefined) {
    const { g2 } = evidence.snapshot;
    return g2.frame_seq > evidence.frameBefore && lensLit(g2) ? `lens frame ${g2.frame_seq} after ${evidence.frameBefore}` : null;
  }
  if (expect.restarted !== undefined) {
    const reboot = evidence.events.find((event) => event.device === expect.restarted && event.kind === 'reboot');
    return reboot === undefined ? null : `${expect.restarted} firmware restart at event seq ${reboot.seq}`;
  }
  if (expect.quiet !== undefined) {
    const loud = evidence.frames.filter((frame) => !isHeartbeat(frame, heartbeats));
    if (loud.length > 0 || evidence.commands.length > 0) return null;
    return `no wire_in or bridge command since tap (${evidence.frames.length} heartbeat writes ignored)`;
  }
  if (expect.ui !== undefined) {
    const { text, enabled } = await driver.read(expect.ui);
    evidence.uiSeen[expect.ui] = text;
    if (expect.absent === true) return text === null ? `ui ${expect.ui} absent` : null;
    if (expect.disabled === true) return text !== null && enabled === false ? `ui ${expect.ui} disabled` : null;
    const match = text === null ? null : findText(text, expect.contains);
    return match === null ? null : `ui ${expect.ui}="${match.at > 40 ? '…' : ''}${text.slice(Math.max(0, match.at - 40), match.at + match.length + 80)}"`;
  }
  throw new Error(`unknown expectation ${JSON.stringify(expect)}`);
}

function describeExpectation(expect) {
  if (expect.g2 !== undefined) {
    const parts = [`G2 ${expect.peer ?? 'g2_r'} sid=${hex(expect.g2)}`];
    if (expect.command !== undefined) parts.push(`cmd=${expect.command}`);
    if (expect.field !== undefined) parts.push(`field ${expect.field}`);
    if (expect.answered === true) parts.push('and its answer');
    if (expect.path !== undefined) parts.push(`path ${expect.path.join('.')}${expect.equals === undefined ? '' : `=${expect.equals}`}${expect.text === undefined ? '' : ` contains "${expect.text}"`}`);
    return parts.join(' ');
  }
  if (expect.r1 !== undefined) return `R1 module/cmd/sub=${expect.r1.join('/')}${expect.text === undefined ? '' : ` with "${expect.text}"`} and ${expect.silent === true ? 'its line in the ring log' : "the ring's answer"}`;
  if (expect.raw !== undefined) return `raw ${expect.peer}/${expect.characteristic} ${expect.raw ?? 'any bytes'}`;
  if (expect.bridge !== undefined) return `bridge ${expect.bridge}${expect.peer === undefined ? '' : ` ${expect.peer}`}`;
  if (expect.scanStopped !== undefined) return 'bridge latest scan command is scan_stop';
  if (expect.state !== undefined) return `snapshot ${expect.state}=${JSON.stringify(expect.equals)}`;
  if (expect.drew !== undefined) return 'a new lit frame on the lens';
  if (expect.restarted !== undefined) return `a restart of the ${expect.restarted} firmware`;
  if (expect.quiet !== undefined) return 'no non-heartbeat wire_in or bridge command';
  if (expect.absent === true) return `ui ${expect.ui} absent`;
  if (expect.disabled === true) return `ui ${expect.ui} disabled`;
  return `ui ${expect.ui} contains ${expect.contains instanceof RegExp ? expect.contains : `"${expect.contains}"`}`;
}

/** Whether the lens shows anything: its display is on and the last frame has lit pixels. */
function lensLit(g2) {
  return g2.display_on === true && (g2.executor?.capture?.frame?.nonzero_bytes ?? 0) > 0;
}

/** The G2 firmware log lines that say it did not carry out a command. */
export function firmwareRejects(events) {
  return events
    .filter((event) => event.device === 'g2' && event.kind === 'uart1')
    .map((event) => (event.data.line ?? '').replace(/\u001b\[[0-9;]*m/g, ''))
    .filter((line) => FIRMWARE_REJECTS.test(line) && !FIRMWARE_NOISE.test(line));
}

class EvidenceSource {
  constructor(bridge) {
    this.bridge = bridge;
  }

  /** Where the evidence of an action starts. `expects` tells whether the lens frame matters. */
  marker(expects = []) {
    const frame = expects.some((expect) => expect.drew !== undefined) ? this.bridge.emulator.snapshot().g2.frame_seq : null;
    return { seq: this.bridge.emulator.lastEventSeq(), frame, commandIndex: this.bridge.commands().at(-1)?.index ?? -1 };
  }

  eventsSince(seq) {
    const events = [];
    let since = seq;
    for (;;) {
      const page = this.bridge.emulator.events(since, undefined, 2_000);
      events.push(...page);
      if (page.length < 2_000) return events;
      since = page[page.length - 1].seq;
    }
  }

  since(marker, uiSeen = {}) {
    const { emulator } = this.bridge;
    let snapshot = null;
    const commands = this.bridge.commands();
    const events = this.eventsSince(marker.seq);
    return {
      frames: decodeWireIn(events),
      answers: decodeWireOut(events),
      events,
      frameBefore: marker.frame,
      rejects: firmwareRejects(events),
      commands: commands.filter((command) => command.index > marker.commandIndex),
      lastScanCommand: commands.findLast((command) => command.type === 'scan_start' || command.type === 'scan_stop') ?? null,
      get snapshot() {
        snapshot ??= emulator.snapshot();
        return snapshot;
      },
      uiSeen,
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Driver channel: the driver pulls one command at a time over HTTP.

export class DriverChannel {
  constructor(time) {
    this.time = time;
    this.queue = [];
    this.waitingPoll = null;
    this.pending = new Map();
    this.nextSeq = 1;
    this.connected = new Promise((resolveConnected) => {
      this.markConnected = resolveConnected;
    });
    this.server = createServer((request, response) => this.route(request, response));
    // A driver reuses its connection after minutes on one action. Node would close it after 5 idle
    // seconds, and a request sent at that moment is reset.
    this.server.keepAliveTimeout = 0;
  }

  async listen() {
    await new Promise((resolveListen) => this.server.listen(0, '127.0.0.1', resolveListen));
    this.url = `http://127.0.0.1:${this.server.address().port}`;
    return this.url;
  }

  route(request, response) {
    if (request.method === 'GET' && request.url === '/next') {
      this.markConnected();
      const command = this.queue.shift();
      if (command !== undefined) {
        this.reply(response, command);
      } else {
        this.waitingPoll = response;
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/result') {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        let result;
        try {
          result = JSON.parse(body);
        } catch {
          response.writeHead(400).end();
          return;
        }
        if (!Number.isSafeInteger(result?.seq) || result.seq < 1) {
          response.writeHead(400).end();
          return;
        }
        this.reply(response, { ok: true });
        const waiter = this.pending.get(result.seq);
        if (waiter !== undefined) {
          this.pending.delete(result.seq);
          waiter(result);
        }
      });
      return;
    }
    response.writeHead(404).end();
  }

  reply(response, value) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  }

  send(command) {
    const seq = this.nextSeq;
    this.nextSeq += 1;
    const message = { seq, ...command };
    return new Promise((resolveSend, rejectSend) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        rejectSend(new Error(`driver did not answer ${command.op} ${command.target ?? ''} within ${HOST_STALL_MS} ms`));
      }, HOST_STALL_MS);
      this.pending.set(seq, (result) => {
        clearTimeout(timer);
        resolveSend(result);
      });
      if (this.waitingPoll !== null) {
        const poll = this.waitingPoll;
        this.waitingPoll = null;
        this.reply(poll, message);
      } else {
        this.queue.push(message);
      }
    });
  }

  async tap(id) {
    await this.act('tap', id);
  }

  async type(id, text) {
    await this.act('type', id, { text });
  }

  /** An element can still wait for the devices, so a refused action is tried again as they run. */
  async act(op, target, extra = {}) {
    let error;
    const done = await this.time.until(DEFAULT_TIMEOUT_MS, async () => {
      const result = await this.send({ op, target, ...extra });
      error = result.error;
      return result.ok ? true : null;
    });
    if (done === null) throw new Error(`${op} ${target}: ${error}`);
  }

  /** `{ text, enabled }`; text is null when no element has that testID. */
  async read(id) {
    const result = await this.send({ op: 'read', target: id });
    if (!result.ok) throw new Error(`read ${id}: ${result.error}`);
    return { text: result.text ?? null, enabled: result.enabled ?? null };
  }

  /** Picks the newest photo in the system photo picker the app has open. */
  async pickPhoto() {
    const result = await this.send({ op: 'pickPhoto' });
    if (!result.ok) throw new Error(`pickPhoto: ${result.error}`);
  }

  async screenshot(name) {
    const result = await this.send({ op: 'screenshot', target: name });
    if (!result.ok) throw new Error(result.error);
    return result.png;
  }

  async done() {
    await this.send({ op: 'done' }).catch(() => undefined);
  }

  close() {
    this.server.closeAllConnections?.();
    this.server.close();
  }
}

// ---------------------------------------------------------------------------------------------
// Steps and the run loop

/** Where `contains` (a string or a RegExp) first matches in `text`, or null. */
function findText(text, contains) {
  if (contains instanceof RegExp) {
    const match = contains.exec(text);
    return match === null ? null : { at: match.index, length: match[0].length };
  }
  const at = text.indexOf(contains);
  return at < 0 ? null : { at, length: contains.length };
}

async function waitForUi(driver, id, contains, timeoutMs) {
  let last = null;
  const shown = await driver.time.until(timeoutMs, async () => {
    last = (await driver.read(id)).text;
    return last !== null && findText(last, contains) !== null ? true : null;
  });
  if (shown === null) throw new Error(`ui ${id} never contained ${contains instanceof RegExp ? contains : `"${contains}"`} (last: ${JSON.stringify(last)})`);
}

async function waitForEnabled(driver, id, timeoutMs) {
  const enabled = await driver.time.until(timeoutMs, async () => (await driver.read(id)).enabled === true || null);
  if (enabled === null) throw new Error(`${id} never became enabled`);
}

/** The Devices-tab card of each link an `ensure` step can restore. */
const LINKS = {
  g2: { role: 'g2_r', connect: 'action-devices-connect-g2', ready: 'G2 right: ready' },
  'g2-left': { role: 'g2_l', connect: 'action-devices-connect-g2-left', ready: 'G2 left: ready' },
  ring: { role: 'r1', connect: 'action-devices-connect-ring', ready: 'Ring R1: ready' },
};

/** Connects a link from the Devices tab unless it is already ready; scans first when its card is gone. */
async function ensureLink(driver, name) {
  const link = LINKS[name];
  if (link === undefined) throw new Error(`unknown link ${name}`);
  await driver.tap('tab-devices');
  if ((await driver.read(`link-state-${link.role}`)).text?.includes(link.ready)) return;
  if ((await driver.read(link.connect)).text === null) {
    if ((await driver.read('action-devices-start-scan')).text !== null) await driver.tap('action-devices-start-scan');
    await waitForUi(driver, `device-name-${link.role}`, '', LINK_TIMEOUT_MS);
  }
  await driver.tap(link.connect);
  await waitForUi(driver, `link-state-${link.role}`, link.ready, LINK_TIMEOUT_MS);
}

/** Disconnects a link from the Devices tab when it is up. */
async function dropLink(driver, name) {
  const link = LINKS[name];
  if (link === undefined) throw new Error(`unknown link ${name}`);
  await driver.tap('tab-devices');
  if (!(await driver.read(`link-state-${link.role}`)).text?.includes(link.ready)) return;
  await driver.tap(`disconnect-${link.role}`);
  const dropped = await driver.time.until(LINK_TIMEOUT_MS, async () =>
    !(await driver.read(`link-state-${link.role}`)).text?.includes(link.ready) || null);
  if (dropped === null) throw new Error(`${link.role} stayed ready after disconnect`);
}

/** Opens a fresh Even AI session the way a wearer does: the glasses hear "Hey Even". */
async function startAiSession(driver, context) {
  if ((await driver.read('ai-session-summary')).text?.includes('Listening session')) {
    await driver.tap('action-ai-g2-even-ai-exit');
    await waitForUi(driver, 'ai-session-summary', 'Start a session', FIRMWARE_TIMEOUT_MS);
  }
  // Glasses that are still closing the last session ignore the call, so the wearer says it again.
  for (let attempt = 1; ; attempt += 1) {
    await context.options.heyEven();
    try {
      return await waitForUi(driver, 'ai-session-summary', 'Listening session', DEFAULT_TIMEOUT_MS);
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

async function waitForExpect(expects, driver, context, timeoutMs) {
  let missing = expects;
  const held = await driver.time.until(timeoutMs, async () => {
    const since = context.evidence.since(context.marker);
    missing = [];
    for (const expect of expects) {
      const pointer = await checkExpectation(expect, since, driver, context.options.heartbeats);
      if (pointer === null) missing.push(expect);
    }
    return missing.length === 0 ? true : null;
  });
  if (held === null) throw new Error(`missing ${missing.map(describeExpectation).join('; ')}`);
}

async function runStep(step, driver, context) {
  if (step.tab !== undefined) return driver.tap(`tab-${step.tab}`);
  if (step.section !== undefined) return driver.tap(`apps-section-tab-${step.section}`);
  if (step.ensure !== undefined) return ensureLink(driver, step.ensure);
  if (step.drop !== undefined) return dropLink(driver, step.drop);
  if (step.ensureScan === true) {
    if ((await driver.read('scan-status')).text?.includes('Scan: scanning')) return;
    return driver.tap('action-devices-start-scan');
  }
  if (step.tap !== undefined) {
    if (step.unless?.ui !== undefined && await checkExpectation(step.unless, { uiSeen: {} }, driver, [])) return;
    await driver.tap(step.tap);
    if (step.then !== undefined) await runSteps(step.then, driver, context);
    return;
  }
  if (step.type !== undefined) return driver.type(step.type[0], step.type[1]);
  if (step.waitUi !== undefined) return waitForUi(driver, step.waitUi, step.contains, step.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (step.waitEnabled !== undefined) return waitForEnabled(driver, step.waitEnabled, step.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (step.heyEven === true) return startAiSession(driver, context);
  if (step.sleepMs !== undefined) return driver.time.run(step.sleepMs);
  if (step.waitExpect !== undefined) return waitForExpect(step.waitExpect, driver, context, step.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (step.pickPhoto === true) return driver.pickPhoto();
  throw new Error(`unknown step ${JSON.stringify(step)}`);
}

async function runSteps(steps, driver, context) {
  for (const step of steps) await runStep(step, driver, context);
}

/** Runs one entry and returns what it saw; `error` says why it failed. */
async function runEntry(entry, platform, driver, evidence, options) {
  const plan = planFor(entry, platform, options.filtered);
  const navigation = [{ tab: entry.tab }, ...(entry.section === undefined ? [] : [{ section: entry.section }])];
  const leavesTab = plan.steps.some((step) => step.ensure !== undefined || step.drop !== undefined || step.tab !== undefined);
  const context = { evidence, options, marker: evidence.marker() };
  try {
    await runSteps(navigation, driver, context);
    if (options.filtered) {
      for (const step of plan.prerequisites) {
        if (step.unless !== undefined &&
            await checkExpectation(step.unless, evidence.since(context.marker), driver, [])) continue;
        await runStep(step, driver, context);
        if (step.ensure !== undefined || step.drop !== undefined) await runSteps(navigation, driver, context);
      }
    }
    context.marker = evidence.marker();
    await runSteps(plan.steps, driver, context);
    if (leavesTab) await runSteps(navigation, driver, context);
  } catch (error) {
    return { phase: 'precondition', error: `precondition: ${error.message}`, evidence: [], markerSeq: context.marker.seq };
  }
  const marker = evidence.marker(plan.expect);
  try {
    if (plan.tap) await (driver.touch ? driver.touch(entry.action) : driver.tap(entry.action));
    await runSteps(plan.then, driver, context);
  } catch (error) {
    return { phase: 'interaction', error: error.message, evidence: [], markerSeq: marker.seq };
  }
  try {
    return await pollExpectations(plan, driver, evidence, marker, options);
  } catch (error) {
    return { error: error.message, evidence: [], markerSeq: marker.seq };
  }
}

/** Reads each UI expectation that has not shown yet; a UI proof counts once it has shown since the tap. */
async function readUi(expects, driver, options, shownUi, uiSeen) {
  for (const expect of expects) {
    if (expect.ui === undefined || (shownUi.has(expect) && !expect.matchesAiReply && !expect.absent)) continue;
    const pointer = await checkExpectation(expect, { uiSeen }, driver, options.heartbeats);
    if (pointer !== null) shownUi.set(expect, pointer);
    else if (expect.absent) shownUi.delete(expect);
  }
}

/**
 * Checks a list of expectations: UI ones by what `readUi` saw, the rest on `since`. A snapshot
 * stops the emulated devices for longer than a poll, so without `snapshots` the expectations that
 * need one count as missing until everything else holds.
 */
async function checkAll(expects, since, options, shownUi, snapshots) {
  const pointers = [];
  const missing = [];
  for (const expect of [...expects].sort((a, b) => Number(needsSnapshot(a)) - Number(needsSnapshot(b)))) {
    if (needsSnapshot(expect) && missing.length > 0 && !snapshots) {
      missing.push(expect);
      continue;
    }
    const pointer = expect.ui !== undefined
      ? shownUi.get(expect) ?? null
      : await checkExpectation(expect, since, null, options.heartbeats);
    if (expect.matchesAiReply) {
      const replies = since.frames.filter(frame => g2Matches(frame, { g2: 7, command: 5, field: 7 }));
      const displayed = since.uiSeen[expect.ui];
      const answer = replies.map(frame => Buffer.from(protoAt(frame.payload, [7, 4])?.bytes ?? []).toString('utf8')).join('');
      const complete = replies.length > 0 && protoAt(replies.at(-1).payload, [7, 6])?.varint === 1n;
      if (!complete || !answer || (displayed !== answer && displayed !== `Reply: ${answer}`)) {
        missing.push(expect);
        continue;
      }
    }
    if (pointer === null) missing.push(expect);
    else pointers.push(pointer);
  }
  return { pointers, missing };
}

/** Polls until the expectations hold or the window ends. */
async function pollExpectations(plan, driver, evidence, marker, options) {
  const firmwareWait = plan.expect.some((expect) => expect.g2 !== undefined || expect.r1 !== undefined || expect.raw !== undefined || expect.state !== undefined || expect.drew !== undefined || expect.restarted !== undefined);
  const timeoutMs = firmwareWait ? Math.max(plan.timeoutMs, FIRMWARE_TIMEOUT_MS) : plan.timeoutMs;
  // Later app activity may replace a UI proof that has already shown.
  const shownUi = new Map();
  // Whether everything has held once; the verdict waits FIRMWARE_SETTLE_MS more.
  let settled = false;
  return driver.time.until(options.record ? RECORD_SETTLE_MS : timeoutMs, async (last) => {
    // A device UI read can take seconds, so read the UI before taking the wire evidence: a write
    // the app made during the read then counts, and the last poll judges the wire at its end.
    const uiSeen = {};
    await readUi(plan.expect, driver, options, shownUi, uiSeen);
    let since = evidence.since(marker, uiSeen);
    let { pointers, missing } = await checkAll(plan.expect, since, options, shownUi, last);
    // `quiet` and `scanStopped` can only break, so they wait out the window like a record run.
    const waitOut = options.record || plan.expect.some((expect) => expect.quiet || expect.scanStopped);
    if (missing.length === 0 && !settled && !options.record) {
      settled = true;
      await driver.time.run(FIRMWARE_SETTLE_MS);
      since = evidence.since(marker, uiSeen);
      ({ pointers, missing } = await checkAll(plan.expect, since, options, shownUi, last));
    }
    const refused = plan.rejects === undefined || since.rejects.some((line) => plan.rejects.test(line));
    if ((missing.length === 0 && refused && !waitOut) || last) {
      const observed = since.frames.map(describeFrame).concat(since.commands.map((command) => `bridge ${command.type} ${command.peer ?? ''}`.trim()));
      const held = missing.length === 0;
      const shown = missing.filter((expect) => expect.ui !== undefined).map((expect) => `${expect.ui}=${JSON.stringify(since.uiSeen[expect.ui] ?? null)}`);
      let error = held ? undefined : `missing ${missing.map(describeExpectation).join('; ')}${shown.length === 0 ? '' : ` (shown: ${shown.join('; ')})`}`;
      const rejected = since.rejects.filter((line) => !plan.rejects?.test(line));
      if (held && rejected.length > 0) {
        error = `the firmware did not carry it out: ${rejected.slice(0, 3).join(' | ')}`;
      } else if (held && !refused) {
        error = `the firmware never logged the expected rejection ${plan.rejects}`;
      }
      return {
        evidence: pointers,
        ...(error === undefined ? {} : { error }),
        ...(since.rejects.length === 0 ? {} : { firmwareRejects: since.rejects }),
        ...(options.record || error !== undefined ? { observed } : {}),
        markerSeq: marker.seq,
      };
    }
    return null;
  });
}

/** A planted control: the brightness action must fail when it expects a brightness the app did not send. */
function plantFailure(entries) {
  return entries.map((entry) => (entry.action === PLANTED_ACTION
    ? { ...entry, expect: entry.expect.map((expect) => (expect.equals === 37 ? { ...expect, equals: 38 } : expect)) }
    : entry));
}

// ---------------------------------------------------------------------------------------------
// Bridge, builds, drivers

/** Takes a build lock without blocking the event loop, so a signal still stops the wait. */
async function holdBuildTree(tree, interrupt) {
  for (let first = true; ; first = false) {
    try {
      return lockBuildTree(tree, appRoot, { wait: false });
    } catch (error) {
      if (!(error instanceof LockHeldError)) throw error;
      if (first) log(`waiting: ${error.message}`);
    }
    interrupt.check();
    await sleep(500);
  }
}

/** Builds `apps/emulator/dist` and loads it. Runs rewrite `dist/` in place, so one at a time. */
async function importEmulator(interrupt) {
  const lock = await holdBuildTree('emulator', interrupt);
  try {
    const built = spawnSync('pnpm', ['--dir', emulatorRoot, 'build:ts'], { encoding: 'utf8' });
    if (built.status !== 0) throw new Error(`emulator build:ts failed\n${built.stdout}${built.stderr}`);
    const { openEmulator } = await import(pathToFileURL(join(emulatorRoot, 'dist/index.js')).href);
    const { startGattBridge } = await import(pathToFileURL(join(emulatorRoot, 'dist/gatt-bridge.js')).href);
    return { openEmulator, startGattBridge };
  } finally {
    lock.release();
  }
}

function run(command, args, { cwd = appRoot, env = {}, logFile } = {}) {
  const result = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (logFile !== undefined) writeFileSync(logFile, `$ ${command} ${args.join(' ')}\n${result.stdout ?? ''}${result.stderr ?? ''}\n[exit ${result.status}]\n`);
  if (result.status !== 0) {
    const tail = `${result.stdout ?? ''}${result.stderr ?? ''}`.split('\n').slice(-40).join('\n');
    throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}\n${tail}`);
  }
  return result;
}

/** Builds the Release app with `emulatorEnv` baked in and returns its path. */
async function buildRelease(platform, buildDir, emulatorEnv) {
  const { buildIosRelease, buildAndroidRelease } = await import('./native-evidence.mjs');
  if (platform === 'ios') return buildIosRelease(buildDir, emulatorEnv).appPath;
  // The generated android/ tree is shared with the smoke run, so keep this APK beside its token.
  const app = join(buildDir, 'app-release.apk');
  copyFileSync(buildAndroidRelease(buildDir, emulatorEnv).apkPath, app);
  return app;
}

/**
 * Builds the Release app, or with `reuse` keeps a previous build of this checkout while the sources
 * it was built from are unchanged. Returns the build record `{ port, token, app, sources }`: the
 * bridge port and token baked into the build. Android embeds the direct host or reverse tunnel URL.
 * An iOS run patches the bridge URL of its own copy of the app. The caller holds the build lock. `build` makes the app and returns its path.
 */
export async function ensureBuild(platform, buildDir, reuse, build = buildRelease, sourceRoot = repoRoot) {
  if (platform === 'node') return { port: BAKED_BRIDGE_PORT, token: randomBytes(24).toString('base64url'), app: null };
  const recordPath = join(buildDir, 'matrix-build.json');
  // The bridge settings baked into the app; the token is per build and kept in the record.
  const direct = platform === 'android' && directAndroid;
  const port = direct ? androidRoute.port : BAKED_BRIDGE_PORT;
  const baked = {
    EXPO_PUBLIC_EVEN_INFERENCE: process.env.EXPO_PUBLIC_EVEN_INFERENCE ?? 'mock',
    EVEN_EMULATOR_WS_URL: `ws://${direct ? '10.0.2.2' : '127.0.0.1'}:${port}/`,
  };
  // Taken before the build, so an edit made while it runs leaves the record stale. The NDK
  // override changes the Android binary without being baked into the app.
  const ndk = platform === 'android' ? { ANDROID_NDK_VERSION: process.env.ANDROID_NDK_VERSION ?? '' } : {};
  const sources = buildFingerprint(sourceRoot, { ...baked, ...ndk });
  if (reuse) {
    const kept = reusableBuild(recordPath, sources);
    if (kept !== null) {
      log(`${platform}: reusing Release build ${kept.app}`);
      return kept;
    }
    if (existsSync(recordPath)) log(`${platform}: the kept Release build is not of the current sources; rebuilding`);
  }
  rmSync(buildDir, { recursive: true, force: true });
  mkdirSync(buildDir, { recursive: true });
  const token = randomBytes(24).toString('base64url');
  const emulatorEnv = { ...baked, EVEN_EMULATOR_TOKEN: token };
  log(`${platform}: building Release with the bridge at ${emulatorEnv.EVEN_EMULATOR_WS_URL}`);
  const app = await build(platform, buildDir, emulatorEnv);
  const record = { port, token, app, sources, builtAt: new Date().toISOString() };
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/**
 * Takes the build lock, builds or reuses the Release app, and copies it into the run's own
 * directory so that a rebuild by another run cannot remove it. Returns `{ record, app }`.
 */
async function prepareApp(platform, buildDir, outDir, reuse, interrupt) {
  if (platform === 'node') return { record: await ensureBuild(platform, buildDir, reuse), app: null };
  const lock = await holdBuildTree(platform, interrupt);
  try {
    const record = await ensureBuild(platform, buildDir, reuse);
    const stageDir = join(outDir, 'stage');
    mkdirSync(stageDir, { recursive: true });
    const app = join(stageDir, basename(record.app));
    if (platform === 'ios') run('cp', ['-R', record.app, app]);
    else copyFileSync(record.app, app);
    return { record, app };
  } finally {
    lock.release();
  }
}

/** Points the run's own copy of the iOS app at its bridge by rewriting the config the build embedded. */
function pointAppAtBridge(app, url) {
  const configPath = findFileRecursive(app, 'app.config');
  if (configPath === null) throw new Error(`${app} has no embedded app.config`);
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.extra.evenEmulator.url = url;
  writeFileSync(configPath, JSON.stringify(config));
}

/** The photo the show-bitmap entry picks; seeding it again makes it the newest in the library. */
const galleryPhoto = join(appRoot, 'e2e/fixtures/gallery-pick.png');

/** The photo's place in the Android picker, named by run so two runs never share it. */
const galleryPhotoOnDevice = (runId) => deviceFile(runId, 'gallery-pick.png', '/sdcard/Pictures');

function installFresh(platform, app, outDir, { runId, bakedPort, hostPort }) {
  if (platform === 'ios') {
    spawnSync('xcrun', ['simctl', 'uninstall', iosSimUdid, bundleIdentifier]);
    run('xcrun', ['simctl', 'install', iosSimUdid, app], { logFile: join(outDir, 'install.log') });
    run('xcrun', ['simctl', 'addmedia', iosSimUdid, galleryPhoto]);
  } else if (platform === 'android') {
    const photo = galleryPhotoOnDevice(runId);
    spawnSync('adb', ['-s', androidSerial, 'uninstall', bundleIdentifier]);
    run('adb', ['-s', androidSerial, 'install', app], { logFile: join(outDir, 'install.log') });
    if (!directAndroid) run('adb', ['-s', androidSerial, 'reverse', `tcp:${bakedPort}`, `tcp:${hostPort}`]);
    run('adb', ['-s', androidSerial, 'push', galleryPhoto, photo]);
    // adb push keeps the checkout's mtime, which the picker sorts by; touch makes the photo newest.
    run('adb', ['-s', androidSerial, 'shell', 'touch', photo]);
    run('adb', ['-s', androidSerial, 'shell', 'content', 'call', '--method', 'scan_volume', '--uri', 'content://media', '--arg', 'external_primary']);
  }
}

/** Removes what `installFresh` put on the device besides the app: the reverse and the run's files. */
function cleanDevice(platform, { runId, bakedPort }) {
  if (platform !== 'android') return;
  if (mounted) spawnSync('adb', ['-s', androidSerial, 'reverse', '--remove', 'tcp:48271']);
  if (!directAndroid) spawnSync('adb', ['-s', androidSerial, 'reverse', '--remove', `tcp:${bakedPort}`]);
  spawnSync('adb', ['-s', androidSerial, 'shell', 'rm', '-f', galleryPhotoOnDevice(runId), deviceFile(runId, 'window.xml')]);
}

/** Starts the platform driver process; it pulls commands from `driverUrl` until `done`. */
function startDriver(platform, driverUrl, outDir, { runId, bridgeUrl, token }) {
  const logPath = join(outDir, 'driver.log');
  let child;
  if (platform === 'ios') {
    const xcodegenDir = join(outDir, 'xcodegen');
    mkdirSync(xcodegenDir, { recursive: true });
    run('xcodegen', ['generate', '--spec', join(appRoot, 'e2e/ios/project.yml'), '--project', xcodegenDir, '--quiet']);
    child = spawnGroup('xcodebuild', [
      'test',
      '-project', join(xcodegenDir, 'ExampleShellE2E.xcodeproj'),
      '-scheme', 'ExampleShellE2E',
      '-destination', `platform=iOS Simulator,id=${iosSimUdid}`,
      '-derivedDataPath', join(outDir, 'UITestDerivedData'),
      '-resultBundlePath', join(outDir, 'results.xcresult'),
      '-only-testing:ExampleShellUITests/ActionMatrixUITests/testActionMatrix',
      'CODE_SIGNING_ALLOWED=NO',
    ], { env: { ...process.env, TEST_RUNNER_MATRIX_DRIVER_URL: driverUrl } });
  } else if (platform === 'android') {
    child = spawnGroup('python3', [
      join(appRoot, 'e2e/android/matrix_driver.py'),
      '--driver-url', driverUrl,
      '--serial', androidSerial,
      '--evidence-dir', join(outDir, 'device'),
    ], { env: { ...process.env, MATRIX_RUN_ID: runId } });
  } else {
    child = spawnGroup('pnpm', ['exec', 'vitest', 'run', 'tests/matrix/node-driver.test.tsx'], {
      cwd: appRoot,
      env: {
        ...process.env,
        MATRIX_DRIVER_URL: driverUrl,
        MATRIX_BRIDGE_URL: bridgeUrl,
        MATRIX_BRIDGE_TOKEN: token,
      },
    });
  }
  // A group of its own, so a terminal's Ctrl-C reaches only the host, which then stops the driver.
  const stopper = groupStopper(child);
  process.once('exit', () => {
    stopper.signal();
    stopper.killHelpers();
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const exited = new Promise((resolveExit) => {
    const end = (code) => {
      writeFileSync(logPath, output);
      resolveExit(code);
    };
    child.once('exit', end);
    child.once('error', (error) => {
      output += error.message;
      end(error.code);
    });
  });
  return { stopper, exited, logPath };
}

/** The lens picture next to a row: it has to be what the firmware drew, not the status text the
 * emulator shows before the first frame. */
function saveLens(outDir, name, emulator, restarted) {
  const { g2 } = emulator.snapshot();
  if (!(g2?.frame_seq > 0) && !restarted) throw new Error('the lens shows no firmware frame');
  const lit = lensLit(g2);
  writeFileSync(join(outDir, `${name}-lens.png`), emulator.screenshotPng(), { mode: 0o600 });
  return { frame: g2.frame_seq, displayOn: g2.display_on === true, lit };
}

function captureAndroidFailure(outDir, name, outcome, evidence, emulator) {
  const errors = {};
  const capture = (suffix, read) => {
    try {
      writeFileSync(join(outDir, `${name}.${suffix}`), read());
    } catch (error) {
      errors[suffix] = error.message;
    }
  };
  const adb = (...args) => {
    const result = spawnSync('adb', ['-s', androidSerial, ...args], {
      timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      throw result.error ?? new Error(result.stderr.toString().trim() || `adb exited ${result.status}`);
    }
    return result.stdout;
  };
  capture('png', () => adb('exec-out', 'screencap', '-p'));
  capture('logcat.txt', () => adb('logcat', '-d', '-t', '1000', '-v', 'threadtime'));
  capture('last-ui.xml', () => readFileSync(join(outDir, 'device', 'window.xml')));
  capture('packets.json', () => JSON.stringify(evidence.eventsSince(outcome.markerSeq ?? 0)));
  capture('state.json', () => JSON.stringify({ status: emulator.status(), snapshot: emulator.snapshot() }, null, 2));
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify({ outcome, captureErrors: errors }, null, 2));
}

export async function filterActions(pattern, entries, timeoutMs = 2_000) {
  const worker = new Worker(new URL('./matrix-filter-worker.mjs', import.meta.url), {
    workerData: { pattern, actions: entries.map((entry) => entry.action) },
  });
  try {
    const matches = await new Promise((resolveMatches, rejectMatches) => {
      const timer = setTimeout(() => rejectMatches(new Error(`--only regex exceeded ${timeoutMs} ms`)), timeoutMs);
      worker.once('message', (value) => {
        clearTimeout(timer);
        resolveMatches(value);
      });
      worker.once('error', (error) => {
        clearTimeout(timer);
        rejectMatches(error);
      });
      worker.once('exit', (code) => {
        clearTimeout(timer);
        rejectMatches(new Error(`--only regex worker exited before responding (code ${code})`));
      });
    });
    return entries.filter((_, index) => matches[index]);
  } finally {
    await worker.terminate();
  }
}

/**
 * SIGINT and SIGTERM end the run through its report and cleanup; a second one exits at once.
 * `check` throws once signalled, and `settle` lets a signal that arrived during a blocking call land.
 */
function watchSignals() {
  let signal = null;
  let stop;
  const stopped = new Promise((_, reject) => {
    stop = reject;
  });
  stopped.catch(() => undefined);
  for (const name of ['SIGINT', 'SIGTERM']) {
    process.on(name, () => {
      if (signal !== null) process.exit(128 + signal);
      signal = constants.signals[name];
      log(`${name}: stopping`);
      stop(new Error(`interrupted by ${name}`));
    });
  }
  return {
    get signal() {
      return signal;
    },
    stopped,
    check() {
      if (signal !== null) throw new Error('interrupted');
    },
    async settle() {
      for (let turn = 0; turn < 2; turn += 1) await new Promise(setImmediate);
    },
  };
}

function evenEmu(...args) {
  return JSON.parse(execFileSync('cargo', ['run', '-q', '-p', 'even-emulator-cli', '--', ...args], {
    cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024,
  }));
}

/** The `firmware` field for the files the emulator resolved. */
const describeFirmware = (paths) => firmwareOf(paths, (file) => evenEmu('firmware', 'inspect', file));

/** The command that repeats this run on the files and settings it used. */
function repro(platform, flags, paths, renode) {
  const carried = ['EVEN_G2_DELAY_PATCH', 'EVEN_G2_START_UI', 'EVEN_EMULATOR_MIPS', 'EVEN_EMULATOR_STORAGE',
    'EXPO_PUBLIC_EVEN_INFERENCE', 'IOS_SIM_UDID', 'ANDROID_SERIAL', 'MATRIX_ANDROID_REVERSE',
    'MATRIX_MOUNTED', 'MATRIX_TOUCH', 'MATRIX_UIA', 'MATRIX_APK', 'ADB_SERVER_SOCKET'];
  return reproCommand({
    ...Object.fromEntries(carried.map((name) => [name, process.env[name]])),
    EVEN_G2_BUNDLE: paths.g2_bundle,
    EVEN_G2_BOOT: paths.g2_boot,
    EVEN_G2_MAIN: paths.g2_main,
    EVEN_R1_APP: paths.r1_app,
    EVEN_R1_DAT: paths.r1_dat,
    RENODE: renode,
  }, [platform, ...flags]);
}

/** Boots the devices and the driver, then runs the entries. Fills `session` with what it started. */
async function drive(context, session) {
  const { platform, flags, record, only, runId, faults, outDir, root, entries, matrix, report, interrupt, planted } = context;
  const doctor = evenEmu('doctor');
  report.describe({ firmware: describeFirmware(doctor.firmware), repro: repro(platform, flags, doctor.firmware, doctor.renode) });
  if (!doctor.renode_available) throw new Error('the renode executable was not found (RENODE)');
  for (const device of ['g2', 'r1']) {
    if (!doctor.firmware[`${device}_available`]) throw new Error(`no ${device} firmware was found (EVEN_FIRMWARE_CACHE)`);
  }
  await interrupt.settle();
  interrupt.check();
  const buildDir = join(resolve(process.env.MATRIX_BUILD_DIR ?? root), `build-${platform}`);
  const { record: build, app } = mounted
    ? { record: { port: BAKED_BRIDGE_PORT, token: randomBytes(24).toString('base64url') }, app: resolve(process.env.MATRIX_APK) }
    : await prepareApp(platform, buildDir, outDir, flags.includes('--reuse-build'), interrupt);
  await interrupt.settle();
  interrupt.check();

  const direct = platform === 'android' && directAndroid;
  const useRelay = ['drop-every', 'delay-ms', 'disconnect-after'].some((key) => faults[key] !== undefined);
  const port = direct ? (useRelay ? 0 : build.port) : requestedBridgePort;
  let bridge;
  if (platform === 'node' || mounted) {
    const { openEmulator, startGattBridge } = await importEmulator(interrupt);
    await interrupt.settle();
    interrupt.check();
    const emulator = openEmulator({ seed: 7, g2DualFirmware: true, g2OtaReboot: true });
    bridge = await startGattBridge({ emulator, port, token: build.token });
  } else {
    bridge = await startWorkbench({ repoRoot, outDir, port, token: build.token });
  }
  session.bridge = bridge;
  interrupt.check();
  const emulator = bridge.emulator;
  const { devices } = emulator.capabilities();
  if (!devices?.includes('g2') || !devices?.includes('r1')) throw new Error('The action matrix requires both G2 and R1 firmware');
  // What the devices booted, which the cache may have changed since the check above.
  report.describe({ firmware: describeFirmware(emulator.status().config.firmware_resolved) });
  const recordFault = (fault) => appendFileSync(join(outDir, 'faults.jsonl'), `${JSON.stringify({
    at: new Date().toISOString(), ...fault,
  })}\n`);
  if (Object.keys(faults).length > 0) recordFault({ kind: 'configuration', options: faults });
  if (useRelay) session.relay = await startFaultRelay(`ws://127.0.0.1:${bridge.port}/`, faults, recordFault, direct ? build.port : 0);
  if (faults.battery !== undefined) {
    const soc = faults.battery;
    emulator.inject('g2', 'battery', { soc, left: soc, right: soc, charging: false });
    recordFault({ kind: 'battery', soc });
  }
  const hostPort = session.relay?.port ?? bridge.port;
  const bridgeUrl = `ws://127.0.0.1:${hostPort}/`;
  const evidence = new EvidenceSource(bridge);
  session.evidence = evidence;
  const time = new DeviceTime((untilMs) => bridge.driveClock(untilMs));
  const driver = new DriverChannel(time);
  session.driver = driver;
  if (mounted) {
    if (platform !== 'android' || directAndroid || !process.env.ANDROID_SERIAL) throw Error('Mounted driver requires an explicit Android serial and reverse ports');
    const route = driver.route.bind(driver);
    driver.route = (req, res) => {
      if (req.url === '/config') return driver.reply(res, { url: 'ws://127.0.0.1:47811/', token: build.token });
      return route(req, res);
    };
    const device = (...args) => run('adb', ['-s', androidSerial, ...args]);
    const dir = join(outDir, 'device');
    mkdirSync(dir, { recursive: true });
    driver.screenshot = async name => {
      const shot = spawnSync('adb', ['-s', androidSerial, 'exec-out', 'screencap', '-p'], { maxBuffer: 16 * 1024 * 1024 });
      if (shot.status !== 0) throw Error('Android screenshot failed');
      writeFileSync(join(dir, name + '.png'), shot.stdout);
    };
    driver.pickPhoto = async () => run('python3', ['e2e/mounted/photo.py', androidSerial, dir]);
    driver.launch = url => {
      device('reverse', 'tcp:48271', 'tcp:' + new URL(url).port);
      if (mounted === 'rn') device('shell', 'pm', 'grant', bundleIdentifier, 'android.permission.ACCESS_LOCAL_NETWORK');
      device('shell', 'am', 'start', '-W', '-n', bundleIdentifier + '/com.oddrealities.example.MainActivity');
    };
    const send = driver.send.bind(driver);
    if (process.env.MATRIX_TOUCH === '1') {
      const size = device('shell', 'wm', 'size').stdout.trim();
      const density = device('shell', 'wm', 'density').stdout.trim();
      if (!size.endsWith(': 720x3200') || !density.endsWith(': 240')) {
        throw Error('Touch matrix requires a 720x3200 portrait display with 240 dpi');
      }
      const record = data => appendFileSync(join(outDir, 'interactions.jsonl'), JSON.stringify(data) + '\n');
      driver.touch = async target => {
        const deadline = Date.now() + 20000;
        let previous;
        let last;
        while (Date.now() < deadline) {
          const result = await send({op:'bounds', target});
          last = result;
          if (!result.ok || !result.rect?.[2]) { await sleep(100); continue; }
          const [left, top, width, height] = result.rect.map(v => Math.round(v * 1.5));
          let x = Math.round(left + width / 2);
          let y = Math.round(top + height / 2);
          if (mounted === 'rn' && process.env.MATRIX_UIA === '1') {
            const xml = join(dir, target + '.xml');
            [x, y] = JSON.parse(run('python3', ['e2e/mounted/locate.py', androidSerial, xml, target]).stdout);
            previous = y;
          }
          if (previous == null || Math.abs(previous - y) > 3) { previous = y; await sleep(100); continue; }
          if (y < 90 || y > (mounted === 'rn' && process.env.MATRIX_UIA !== '1' ? 2990 : 3100)) {
            const delta = Math.max(-1800, Math.min(1800, (y - 1600) * 0.68));
            device('shell','input','swipe','355',String(1600 + Math.round(delta/2)),'355',String(1600 - Math.round(delta/2)),'720');
            previous = null;
            continue;
          }
          if (!(x > 0 && x < 720)) throw Error('Invalid touch x ' + x);
          await driver.screenshot('before-' + target);
          if (mounted === 'lynx') {
            const final = await send({op:'bounds',target});
            if (!final.ok || !final.rect?.[2]) continue;
            const [l,t,w,h] = final.rect;
            if (Math.abs((l + w/2)*1.5 - x) > 3 || Math.abs((t + h/2)*1.5 - y) > 3) continue;
          }
          device('shell','input','tap',String(x),String(y));
          const end = Date.now() + 3500;
          let receipt;
          do {
            receipt = (await send({op:'receipt', target})).text;
            if (receipt) break;
            await sleep(80);
          } while (Date.now() < end);
          record({op:'touch',target,x,y,receipt,ok:receipt === target});
          if (receipt !== target) throw Error('Touch ' + target + ' at ' + x + ',' + y + ' received by ' + receipt);
          return;
        }
        throw Error('Cannot locate ' + target + ' ' + JSON.stringify(last));
      };
    }
    driver.send = async command => {
      const result = await send(command);
      appendFileSync(join(outDir, 'interactions.jsonl'), JSON.stringify({op:command.op,target:command.target,ok:result.ok,error:result.error}) + '\n');
      return result;
    };
  }
  const driverUrl = await driver.listen();
  const ports = { runId, bakedPort: build.port, hostPort };
  // Also on a second signal, which exits at once. Ahead of the device lock's own exit hook, so the
  // device is clean before another run can claim it.
  let cleaned = false;
  session.cleanDevice = () => {
    if (!cleaned) cleanDevice(platform, ports);
    cleaned = true;
  };
  process.prependListener('exit', session.cleanDevice);
  log(`${platform}: bridge ${bridge.startup().url}${direct ? ` (emulator 10.0.2.2:${hostPort})` : platform === 'android' ? ` (device tcp:${build.port} -> host tcp:${hostPort})` : ''}, driver channel ${driverUrl}`);
  const heyEven = bridge.heyEven ?? (() => emulator.inject('g2', 'hey_even', {}));

  if (platform === 'ios') pointAppAtBridge(app, bridgeUrl);
  installFresh(platform, app, outDir, ports);
  await interrupt.settle();
  interrupt.check();
  if (mounted) driver.launch(driverUrl);
  const driverProcess = mounted ? null : startDriver(platform, driverUrl, outDir, { runId, bridgeUrl, token: build.token });
  if (driverProcess) session.driverProcess = driverProcess;
  let driverDied = false;
  const driverExit = !driverProcess ? new Promise(() => {}) : driverProcess.exited.then((code) => {
    driverDied = true;
    throw new Error(`driver exited early with code ${code}; see ${driverProcess.logPath}`);
  });
  driverExit.catch(() => undefined);
  let stalled;
  await Promise.race([driver.connected, driverExit, new Promise((_, reject) => {
    stalled = setTimeout(() => reject(new Error(`the driver did not connect within ${HOST_STALL_MS} ms; see ${driverProcess.logPath}`)), HOST_STALL_MS);
  })]).finally(() => clearTimeout(stalled));

  let seenDrops = 0;
  // Glasses that restarted show nothing until something draws again.
  let lensRestarted = false;
  for (const entry of entries) {
    interrupt.check();
    const plan = planFor(entry, platform, only !== null);
    if (mounted) appendFileSync(join(outDir, 'interactions.jsonl'), JSON.stringify({action:entry.action, tap:plan.tap}) + '\n');
    let outcome;
    try {
      outcome = await Promise.race([runEntry(entry, platform, driver, evidence, { record, filtered: only !== null, heartbeats: matrix.heartbeats, heyEven }), driverExit]);
    } catch (error) {
      outcome = { error: error.message, evidence: [] };
    }
    const driverGone = driverDied && outcome.error !== undefined;
    lensRestarted ||= outcome.evidence.some((pointer) => pointer.startsWith('g2 firmware restart'));
    const name = outcome.error === undefined ? entry.action : `fail-${entry.action}`;
    try {
      if (platform === 'node') {
        outcome.lens = saveLens(outDir, entry.action, emulator, lensRestarted);
      } else if (!driverGone) {
        const data = await Promise.race([driver.screenshot(name), driverExit]);
        const png = platform === 'android'
          ? readFileSync(join(outDir, 'device', `${name}.png`))
          : Buffer.from(data, 'base64');
        if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Missing PNG');
        outcome.attachment = platform === 'android' ? `device/${name}.png` : `${name}.png`;
        if (platform === 'ios') writeFileSync(join(outDir, outcome.attachment), png, { mode: 0o600 });
        writeFileSync(join(outDir, `${name}-state.json`), JSON.stringify(emulator.snapshot()), { mode: 0o600 });
        outcome.lens = saveLens(outDir, name, emulator, lensRestarted);
        if (!mounted) outcome.workbench = await bridge.capture(name);
      }
    } catch (error) {
      if (platform !== 'node') outcome.captureError = error.message;
      outcome.error ??= `${platform === 'node' ? 'lens' : 'screenshot'}: ${error.message}`;
    }
    // The bridge logs a reason only for a connection it lost, never for one the app closed.
    const drops = bridge.drops?.() ?? [];
    if (drops.length > seenDrops && faults['disconnect-after'] === undefined) {
      outcome.error ??= `the bridge lost the app: ${drops.slice(seenDrops).join('; ')}`;
    }
    seenDrops = drops.length;
    if (planted && entry.action === PLANTED_ACTION) {
      if (outcome.error === undefined) outcome.error = 'planted failure was not detected: the brightness control passed';
      else log(`${platform}: planted failure detected: ${outcome.error}`);
    }
    // A signal can break the entry before its handler has run; an interrupted entry stays not run.
    await interrupt.settle();
    interrupt.check();
    const { error, ...seen } = outcome;
    const detail = error ?? (plan.outcome === 'pass' ? null : `${plan.outcome}: ${plan.reason}`);
    report.record(entry.action, error === undefined ? 'passed' : 'failed', detail, {
      plan: plan.outcome, ...(plan.outcome === 'pass' ? {} : { reason: plan.reason }), ...seen,
    });
    log(`${platform}: ${entry.action} -> ${error === undefined ? 'passed' : `failed ${error}`}`);
    if (error !== undefined) {
      try {
        if (platform === 'android') captureAndroidFailure(outDir, `fail-${entry.action}`, { error, ...seen }, evidence, emulator);
        else if (platform === 'node' && !driverGone) await Promise.race([driver.screenshot(`fail-${entry.action}`), driverExit]);
      } catch (captureError) {
        log(`${platform}: could not capture the failure: ${captureError.message}`);
      }
    }
    if (driverGone) break;
  }
}

/** Saves the run's evidence, then stops what `drive` started. Never throws. */
async function teardown(platform, outDir, session, interrupted) {
  const { bridge, relay, driver, driverProcess, evidence } = session;
  const quietly = async (what, work) => {
    try {
      await work();
    } catch (error) {
      log(`${platform}: could not ${what}: ${error.message}`);
    }
  };
  if (mounted && driver && !interrupted && driver.nextSeq > 1) await quietly('end mounted driver', () => driver.done());
  if (driverProcess !== undefined && !interrupted) await quietly('end the driver', () => Promise.race([driver.done(), driverProcess.exited]));
  if (evidence !== undefined) {
    for (const [name, read] of [
      ['events', () => evidence.eventsSince(0)],
      ['bridge-commands', () => bridge.commands()],
      ['snapshot', () => bridge.emulator.snapshot()],
    ]) {
      await quietly(`save ${name}.json`, () => writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(read(), null, name === 'events' ? 0 : 2)}\n`));
    }
  }
  // Close the bridge first: the Node driver keeps a websocket to it, so waiting for that
  // process before closing the bridge burned the full exit timeout on every run.
  await quietly('close the fault relay', () => relay?.close());
  await quietly('close the bridge', () => bridge?.close());
  driver?.close();
  if (driverProcess !== undefined) {
    const { stopper } = driverProcess;
    if (interrupted) stopper.signal();
    let timer;
    const exited = await Promise.race([
      driverProcess.exited.then(() => true),
      new Promise((resolveStall) => {
        timer = setTimeout(() => resolveStall(false), 60_000);
      }),
    ]);
    clearTimeout(timer);
    if (!exited) stopper.signal('SIGKILL');
    await quietly('stop what the driver started', () => stopper.killHelpers());
  }
  if (session.cleanDevice !== undefined) {
    session.cleanDevice();
    process.off('exit', session.cleanDevice);
  }
}

/** Runs the matrix once and returns its exit code. */
async function runMatrix({ platform, flags, planted, record, only, runId, device, faults, soakPath, interrupt }) {
  const matrix = await loadMatrix();
  const selected = only === null ? matrix.entries : await filterActions(only, matrix.entries);
  if (selected.length === 0) throw new Error(`no actions match /${only}/`);
  if (planted && !selected.some((entry) => entry.action === PLANTED_ACTION)) {
    throw new Error(`--plant-failure needs ${PLANTED_ACTION} to be selected`);
  }

  const root = resolve(process.env.MATRIX_OUT ?? join(appRoot, 'artifacts/action-matrix'));
  const outDir = join(root, soakPath ?? '', outDirName(platform, device, planted));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  log(`${platform}: run ${runId}${device === null ? '' : ` on ${device}`}, output ${outDir}`);
  if (flags.includes('--build-only')) {
    await prepareApp(platform, join(resolve(process.env.MATRIX_BUILD_DIR ?? root), `build-${platform}`), outDir, flags.includes('--reuse-build'), interrupt);
    return 0;
  }

  const entries = planted ? plantFailure(selected) : selected;
  const reportPath = join(outDir, 'report.json');
  const report = createReport(reportPath, {
    scenario: { id: 'action-matrix', name: `Native action matrix (${mounted || platform})`, source: join(appRoot, 'e2e/action-matrix.mjs') },
    steps: entries.map((entry) => ({ id: entry.action, op: planFor(entry, platform, only !== null).tap ? 'tap' : 'expect' })),
    repro: reproCommand({}, [platform, ...flags]),
    matrix: { platform, run_id: runId, device, only, planted, record, faults },
  });

  const context = { platform, flags, record, only, runId, faults, outDir, root, entries, matrix, report, interrupt, planted };
  const session = {};
  let stop = null;
  try {
    await Promise.race([drive(context, session), interrupt.stopped]);
  } catch (error) {
    await interrupt.settle();
    if (interrupt.signal === null) {
      stop = { couldNotRun: error.message };
      log(`${platform}: could not run: ${error.stack}`);
      if (platform === 'android' && session.evidence !== undefined) {
        try {
          captureAndroidFailure(outDir, 'fail-run', { error: error.message }, session.evidence, session.bridge.emulator);
        } catch (captureError) {
          log(`${platform}: could not capture the failure: ${captureError.message}`);
        }
      }
    }
  }
  await interrupt.settle();
  if (interrupt.signal !== null) stop = { interrupted: interrupt.signal };
  const result = report.finish(stop);
  await teardown(platform, outDir, session, interrupt.signal !== null);

  const counts = {};
  for (const step of result.steps) counts[step.outcome] = (counts[step.outcome] ?? 0) + 1;
  log(`${platform}: ${result.verdict.toUpperCase()}${result.reason === null ? '' : ` (${result.reason})`} ${JSON.stringify(counts)} of ${result.steps.length} actions`);
  log(`${platform}: report ${reportPath}`);
  log(`${platform}: repro: ${result.repro}`);
  return result.exit_code;
}

async function main() {
  const platform = process.argv[2];
  const flags = process.argv.slice(3);
  if (!PLATFORMS.includes(platform)) {
    throw new Error('usage: action-matrix.mjs <ios|android|node> [--reuse-build] [--plant-failure] [--only <regex>] [--record] [--capture-all] [--build-only] [--soak N] [--drop-every N] [--delay-ms N] [--disconnect-after N] [--battery N]');
  }
  if (flags.includes('--capture-all') && platform === 'node') throw new Error('--capture-all requires a native device');
  const planted = flags.includes('--plant-failure');
  const record = flags.includes('--record');
  const onlyIndex = flags.indexOf('--only');
  if (onlyIndex !== -1 && flags[onlyIndex + 1] === undefined) throw new Error('--only needs a regex');
  const only = onlyIndex === -1 ? null : flags[onlyIndex + 1];
  const faults = parseMatrixFaults(flags);
  if (Object.keys(faults).length > 0 && platform !== 'android') {
    throw new Error('fault and soak options require Android');
  }
  if (Object.keys(faults).length > 0 && (planted || flags.includes('--build-only'))) {
    throw new Error('fault and soak options require a normal matrix run');
  }
  const interrupt = watchSignals();
  const device = deviceFor(platform);
  // The device lock fails fast naming the holder, before this run clears or writes anything.
  const deviceLock = device === null || flags.includes('--build-only') ? null : claimDevice(platform, device);
  const codes = [];
  const planned = faults.soak ?? 1;
  try {
    const soakId = faults.soak === undefined ? null : newRunId({});
    for (let iteration = 1; iteration <= planned; iteration++) {
      codes.push(await runMatrix({
        platform, flags: iteration === 1 ? flags : [...flags, '--reuse-build'],
        planted, record, only, runId: soakId === null ? newRunId() : newRunId({}), device, faults,
        soakPath: soakId === null ? null : join(`soak-${soakId}`, String(iteration)), interrupt,
      }));
      if (codes.at(-1) === 2 || interrupt.signal !== null) break;
    }
  } catch (error) {
    await interrupt.settle();
    if (interrupt.signal === null) throw error;
  } finally {
    deviceLock?.release();
  }
  await interrupt.settle();
  process.exit(processExitCode(codes, planned, interrupt.signal));
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[action-matrix] FAIL: ${error instanceof LockHeldError ? error.message : error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(2);
  });
}
