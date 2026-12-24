import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';
import { RawGattClient } from '../../src/gatt-client.ts';
import { awaitingFirmware } from './renode.ts';

const scriptPath = fileURLToPath(new URL('../../scripts/gatt-bridge.mjs', import.meta.url));
const appRoot = resolve(dirname(scriptPath), '..');
/** The bridge prints its address once both firmware images have booted. */
const STARTUP_TIMEOUT_MS = 240_000;
const EXIT_TIMEOUT_MS = 60_000;

describe('raw GATT WebSocket bridge CLI', () => {
  it('prints one startup JSON line, serves raw clients, and exits cleanly on SIGTERM', async () => {
    const child = spawn(process.execPath, [scriptPath, '--port', '0', '--seed', '7', '--pump-ms', '10'], {
      cwd: appRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    try {
      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      while (!stdout.includes('\n')) {
        if (child.exitCode !== null) throw new Error(`CLI exited early: ${stderr}`);
        if (Date.now() > deadline) throw new Error(`CLI startup timeout: ${stderr}`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
      const lines = stdout.trim().split('\n');
      expect(lines).toHaveLength(1);
      const parsed: unknown = JSON.parse(lines[0] ?? '');
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('CLI startup line is not a JSON object');
      }
      if (!('url' in parsed) || !('token' in parsed)) {
        throw new Error('CLI did not print url/token');
      }
      const startup: { readonly url: unknown; readonly token: unknown } = parsed;
      expect(typeof startup.url).toBe('string');
      expect(typeof startup.token).toBe('string');
      if (typeof startup.url !== 'string' || typeof startup.token !== 'string') {
        throw new Error('CLI did not print url/token');
      }
      expect(startup.url.startsWith('ws://127.0.0.1:')).toBe(true);
      expect(stderr).toBe('');

      const client = awaitingFirmware(await RawGattClient.connect(startup.url, startup.token));
      const scan = await client.request({ type: 'scan_start' });
      if (scan.type !== 'response' || scan.command !== 'scan_start') throw new Error('scan failed');
      expect(scan.result.advertisements).toHaveLength(3);
      const connect = await client.request({ type: 'connect', peer: 'g2_r' });
      if (connect.type !== 'response' || connect.command !== 'connect') throw new Error('connect failed');
      await client.request({
        type: 'subscribe',
        connectionId: connect.result.connectionId,
        characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY,
        enable: true,
      });
      await client.close();

      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
        child.once('exit', (code, signal) => resolveExit({ code, signal }));
      });
      child.kill('SIGTERM');
      const exit = await Promise.race([
        exited,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('CLI did not exit after SIGTERM')), EXIT_TIMEOUT_MS)),
      ]);
      expect(exit.code).toBe(0);
      expect(exit.signal).toBeNull();
      expect(stderr).toBe('');
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
  });

  it('shuts down cleanly when one Ctrl-C reaches both the wrapper and the bridge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'even-bridge-sigint-test-'));
    const evidenceFile = join(dir, 'evidence.json');
    // Its own process group, so one signal to the group reaches the wrapper and the bridge, as a
    // terminal's Ctrl-C does. The wrapper also forwards it, so the bridge sees SIGINT twice.
    const child = spawn(process.execPath, [scriptPath, '--port', '0', '--evidence-file', evidenceFile], {
      cwd: appRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const group = child.pid;
    if (group === undefined) throw new Error('CLI did not start');
    try {
      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      while (!stdout.includes('\n')) {
        if (child.exitCode !== null) throw new Error(`CLI exited early: ${stderr}`);
        if (Date.now() > deadline) throw new Error(`CLI startup timeout: ${stderr}`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
      const startup = JSON.parse(stdout.trim().split('\n')[0] ?? '') as { url: string; token: string };
      const client = awaitingFirmware(await RawGattClient.connect(startup.url, startup.token));
      const connect = await client.request({ type: 'connect', peer: 'g2_r' });
      if (connect.type !== 'response' || connect.command !== 'connect') throw new Error('connect failed');
      const closeCode = new Promise<number>((resolveClose) => {
        client.socket.once('close', (code) => resolveClose(code));
      });
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
        child.once('exit', (code, signal) => resolveExit({ code, signal }));
      });

      process.kill(-group, 'SIGINT');
      const exit = await Promise.race([
        exited,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('CLI did not exit after SIGINT')), EXIT_TIMEOUT_MS)),
      ]);
      expect(exit).toEqual({ code: 0, signal: null });
      expect(await closeCode).toBe(1001);
      expect(client.received).toContainEqual(expect.objectContaining({
        type: 'disconnected',
        connectionId: connect.result.connectionId,
        reason: 'bridge_closed',
      }));
      expect(JSON.parse(readFileSync(evidenceFile, 'utf8'))).toHaveProperty('commands');
      expect(stderr).toBe('');
    } finally {
      if (child.exitCode === null) process.kill(-group, 'SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes read-only emulator evidence without the auth token on --evidence-file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'even-bridge-evidence-test-'));
    const evidenceFile = join(dir, 'evidence.json');
    const child = spawn(process.execPath, [
      scriptPath,
      '--port',
      '0',
      '--evidence-file',
      evidenceFile,
    ], {
      cwd: appRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    try {
      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      while (!stdout.includes('\n')) {
        if (child.exitCode !== null) throw new Error(`CLI exited early: ${stderr}`);
        if (Date.now() > deadline) throw new Error(`CLI startup timeout: ${stderr}`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      }
      const startup = JSON.parse(stdout.trim().split('\n')[0] ?? '') as { token?: unknown };
      expect(typeof startup.token).toBe('string');
      const exited = new Promise<void>((resolveExit) => {
        child.once('exit', () => resolveExit());
      });
      child.kill('SIGTERM');
      await exited;
      const evidenceText = readFileSync(evidenceFile, 'utf8');
      expect(evidenceText).not.toContain(String(startup.token));
      const evidence = JSON.parse(evidenceText) as {
        status?: { backend?: string; executes_firmware?: boolean };
        snapshot?: unknown;
        events?: unknown[];
      };
      expect(evidence.status?.backend).toBe('renode');
      expect(evidence.status?.executes_firmware).toBe(true);
      expect(evidence.snapshot).toBeTypeOf('object');
      expect(Array.isArray(evidence.events)).toBe(true);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
