import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawnGroup, signalGroup } from './child-group.mjs';

/**
 * How long a process may leave a request unanswered before it counts as hung. Nothing but a hang
 * takes this long, also on a busy computer, so it never decides whether an action passes.
 */
export const HOST_STALL_MS = 300_000;

let requestId = 0;

/** Each answer carries its request's id, so one that lands after a timeout is never read as the next. */
export function readSession(dir, request, timeout = HOST_STALL_MS) {
  const id = ++requestId;
  const pending = join(dir, 'outgoing');
  const response = join(dir, `response-${id}`);
  writeFileSync(pending, JSON.stringify({ ...request, id }));
  renameSync(pending, join(dir, 'request'));
  const until = Date.now() + timeout;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(response)) {
    if (Date.now() > until) throw new Error(`GPUI failed to answer ${request.op}`);
    Atomics.wait(wait, 0, 0, 5);
  }
  const bytes = readFileSync(response);
  rmSync(response);
  if (request.op === 'lens' && bytes[0] === 137) return bytes;
  const data = JSON.parse(bytes);
  if (data?.matrixError) throw new Error(data.matrixError);
  return data;
}

export async function startWorkbench({ repoRoot, outDir, token, port }) {
  const binary = join(repoRoot, 'target/debug/even-emu-gpui');
  execFileSync('bash', ['apps/emulator/scripts/with-linux-deps.sh', 'cargo', 'build', '-p', 'even-emulator-gpui', '--features', 'driver'],
    { cwd: repoRoot, stdio: 'inherit' });
  const dir = mkdtempSync(join(tmpdir(), 'matrix-gpui-'));
  const log = openSync(join(outDir, 'gpui.log'), 'w', 0o600);
  const child = spawnGroup('bash', ['apps/example-react-native/scripts/matrix-gpui.sh', binary, '--seed', '7',
    '--bridge', 'loopback', '--bridge-port', String(port)], {
    cwd: repoRoot, stdio: ['pipe', 'pipe', log],
    env: { ...process.env, EVEN_G2_DUAL_FIRMWARE: '1', EVEN_G2_OTA_REBOOT: '1', GPUI_MATRIX_DIR: dir, GPUI_MATRIX_TOKEN: token },
  });
  closeSync(log);
  const drops = () => readFileSync(join(outDir, 'gpui.log'), 'utf8').split('\n')
    .filter((line) => line.startsWith('even-bridge websocket ') && line.includes(' reason='));
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const close = () => {
    process.off('exit', close);
    signalGroup(child);
    rmSync(dir, { recursive: true, force: true });
  };
  process.once('exit', close);
  async function driver(command) {
    let timer;
    try {
      child.stdin.write(command + '\n');
      const answer = await Promise.race([replies.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('GPUI driver timed out')), HOST_STALL_MS);
      })]);
      if (answer.done) throw new Error('GPUI exited. See gpui.log');
      const reply = JSON.parse(answer.value);
      if (!reply.ok) throw new Error(answer.value);
      return reply;
    } finally {
      clearTimeout(timer);
    }
  }
  const read = (op, params) => readSession(dir, { op, ...params });
  try {
    await driver('wait 1500');
    const deadline = Date.now() + HOST_STALL_MS;
    for (;;) {
      const controls = await driver('find id:touch-double');
      if (controls.count === 1 && !controls.elements[0].disabled) break;
      if (Date.now() > deadline) throw new Error('GPUI controls not ready');
      await driver('wait 500');
    }
    const info = read('startup');
    if (port && info.port !== port) throw new Error(`GPUI could not bind requested port ${port}`);
    const emulator = {
      lastEventSeq: () => read('seq'), events: (since) => read('events', { since }),
      snapshot: () => read('snapshot'), screenshotPng: () => read('lens'),
      capabilities: () => read('capabilities'), status: () => read('status'),
      inject: (device, kind, payload) => {
        if (device !== 'g2' || kind !== 'battery') throw new Error('Unsupported GPUI injection');
        return read('battery', { payload });
      },
      close,
    };
    async function capture(name) {
      const path = join(outDir, name + '-gpui.png');
      await driver('wait 1100');
      const readings = await driver('find id:ring-readings');
      if (!readings.elements?.[0]?.visible) throw new Error('GPUI R1 readings are not visible');
      if (process.platform === 'linux') {
        const env = { ...process.env, DISPLAY: ':' + readFileSync(join(dir, 'display'), 'utf8').trim(),
          PATH: readFileSync(join(dir, 'path'), 'utf8').trim() };
        const run = (cmd, args) => execFileSync(cmd, args, { env, timeout: HOST_STALL_MS, encoding: 'utf8' });
        const id = run('xdotool', ['search', '--onlyvisible', '--limit', '1', '--name', '^Even G2$']).trim();
        if (!id) throw new Error('GPUI device window missing');
        run('import', ['-window', id, path]);
      } else {
        await driver('screenshot ' + path);
      }
      const png = readFileSync(path);
      if (png.length < 1000 || png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
        throw new Error('GPUI screenshot missing or invalid');
      }
      return name + '-gpui.png';
    }
    return { emulator, port: info.port, driveClock: (untilMs) => read('clock', { untilMs }), startup: () => info, commands: () => read('commands'), drops, capture, close,
      heyEven: () => driver('click id:hey-even') };
  } catch (error) {
    close();
    throw error;
  }
}
