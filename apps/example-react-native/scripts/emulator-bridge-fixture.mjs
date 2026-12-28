import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const repoRoot = resolve(appRoot, '../..');
const bridgeBinary = join(repoRoot, 'apps/emulator/native', process.platform === 'win32' ? 'even-emu.exe' : 'even-emu');
const emulatorRoot = join(repoRoot, 'apps/emulator');

function resolveAdb() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (sdk) {
    const candidate = join(sdk, 'platform-tools', 'adb');
    if (existsSync(candidate)) return candidate;
  }
  return 'adb';
}

function readEvidenceJson(path) {
  const raw = readFileSync(path, 'utf8');
  const parsed = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('bridge evidence file is not a JSON object');
  }
  return parsed;
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolveExit) => {
    let done = false;
    const finish = (exited) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolveExit(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref();
    child.once('exit', onExit);
  });
}

export async function startEmulatorBridgeFixture(options = {}) {
  const isTemporaryEvidence = typeof options.evidenceFile !== 'string' || options.evidenceFile.length === 0;
  const evidenceFile = isTemporaryEvidence
    ? join(tmpdir(), `even-bridge-evidence-${process.pid}-${Date.now()}.json`)
    : resolve(options.evidenceFile);
  mkdirSync(dirname(evidenceFile), { recursive: true });

  if (!existsSync(bridgeBinary)) {
    throw new Error(`even-emu binary missing at ${bridgeBinary}. Run \`pnpm --filter @hyperlapse122/odd-realities-emulator build:native\` first.`);
  }
  const args = ['bridge', '--port', '0', '--evidence-file', evidenceFile];
  if (options.evidenceEndpointsOnly === true) args.push('--evidence-endpoints-only');
  if (typeof options.firmwareDir === 'string' && options.firmwareDir.length > 0) {
    args.push('--firmware-dir', options.firmwareDir);
  }
  if (typeof options.seed === 'number' && Number.isFinite(options.seed)) {
    args.push('--seed', String(options.seed));
  }

  const child = spawn(bridgeBinary, args, {
    cwd: emulatorRoot,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const adbSerial = typeof options.adbReverseSerial === 'string' && options.adbReverseSerial.length > 0
    ? options.adbReverseSerial
    : null;
  const adb = options.adbPath ?? resolveAdb();
  let reversedPort = null;
  let stopped = false;
  let stopPromise = null;

  const teardownServer = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const exited = await waitForExit(child, 3000);
      if (!exited) {
        child.kill('SIGKILL');
        await waitForExit(child, 1000);
      }
    }
    if (reversedPort !== null) {
      const port = reversedPort;
      reversedPort = null;
      spawnSync(adb, ['-s', adbSerial ?? '', 'reverse', '--remove', `tcp:${port}`], {
        encoding: 'utf8',
      });
    }
  };

  const stop = async () => {
    if (stopPromise === null) {
      stopped = true;
      stopPromise = teardownServer().finally(() => {
        process.off('exit', onProcessExit);
      });
    }
    return stopPromise;
  };

  const onProcessExit = () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already gone.
      }
    }
    if (reversedPort !== null) {
      spawnSync(adb, ['-s', adbSerial ?? '', 'reverse', '--remove', `tcp:${reversedPort}`], {
        encoding: 'utf8',
      });
    }
  };
  process.once('exit', onProcessExit);

  // Renode boots the original firmware before the bridge prints its startup line.
  const startupTimeoutMs = options.startupTimeoutMs ?? 120_000;
  try {
    const startup = await new Promise((resolveStartup, rejectStartup) => {
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        child.stdout.off('data', onStdout);
        child.off('exit', onExit);
      };
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      };
      const tryParse = () => {
        const newlineAt = stdout.indexOf('\n');
        if (newlineAt === -1) return false;
        const line = stdout.slice(0, newlineAt).trim();
        stdout = stdout.slice(newlineAt + 1);
        if (line.length === 0) return false;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch (error) {
          finish(rejectStartup, new Error(`invalid bridge startup JSON: ${error instanceof Error ? error.message : String(error)}`));
          return true;
        }
        if (
          typeof parsed !== 'object'
          || parsed === null
          || Array.isArray(parsed)
          || typeof parsed.url !== 'string'
          || typeof parsed.token !== 'string'
          || parsed.url.length === 0
          || parsed.token.length === 0
        ) {
          finish(rejectStartup, new Error('bridge startup line must contain url and token'));
          return true;
        }
        finish(resolveStartup, { url: parsed.url, token: parsed.token });
        return true;
      };
      const onStdout = () => {
        while (!settled && tryParse()) {
          // Keep parsing only if the line was empty; a valid line settles the promise.
        }
      };
      const onExit = (code, signal) => {
        finish(
          rejectStartup,
          new Error(
            `bridge exited before startup JSON (code=${String(code)} signal=${String(signal)}): ${stderr.trim()}`,
          ),
        );
      };
      timer = setTimeout(() => {
        finish(rejectStartup, new Error(`emulator bridge startup timeout: ${stderr.trim()}`));
      }, startupTimeoutMs);
      timer.unref();
      child.stdout.on('data', onStdout);
      child.once('exit', onExit);
      onStdout();
    });

    let parsedUrl;
    try {
      parsedUrl = new URL(startup.url);
    } catch {
      throw new Error(`bridge startup URL is invalid: ${startup.url}`);
    }
    if (parsedUrl.protocol !== 'ws:' || parsedUrl.hostname !== '127.0.0.1') {
      throw new Error(`bridge URL must be loopback ws://127.0.0.1:..., got ${startup.url}`);
    }
    const port = Number.parseInt(parsedUrl.port, 10);
    if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`bridge URL has an invalid port: ${startup.url}`);
    }

    const status = readEvidenceJson(evidenceFile).status;
    if (
      typeof status !== 'object'
      || status === null
      || typeof status.backend !== 'string'
      || typeof status.executes_firmware !== 'boolean'
    ) {
      throw new Error('bridge did not report its backend status');
    }

    if (adbSerial !== null && options.adbReverse !== false) {
      const reverse = spawnSync(adb, ['-s', adbSerial, 'reverse', `tcp:${port}`, `tcp:${port}`], {
        encoding: 'utf8',
      });
      if (reverse.status !== 0) {
        throw new Error(
          `adb reverse tcp:${port} failed: ${`${reverse.stdout ?? ''}${reverse.stderr ?? ''}`.trim()}`,
        );
      }
      reversedPort = port;
    }

    return {
      url: startup.url,
      token: startup.token,
      port,
      backend: status.backend,
      executesFirmware: status.executes_firmware,
      evidenceFile,
      bridgeBinary,
      readEvidence: () => readEvidenceJson(evidenceFile),
      stop,
      get stopped() {
        return stopped;
      },
    };
  } catch (error) {
    await stop();
    if (isTemporaryEvidence) {
      try {
        unlinkSync(evidenceFile);
      } catch {
        // Evidence file may not have been created yet.
      }
    }
    throw error;
  }
}

async function runAsScript() {
  const fixture = await startEmulatorBridgeFixture();
  process.stdout.write(
    `${JSON.stringify({
      url: fixture.url,
      token: fixture.token,
      port: fixture.port,
      backend: fixture.backend,
      executesFirmware: fixture.executesFirmware,
      evidenceFile: fixture.evidenceFile,
    })}\n`,
  );
  const shutdown = () => {
    fixture.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runAsScript().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
