import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { EvenLc3NativeModule } from '../../../modules/even-lc3/src/even-lc3';

const moduleRoot = resolve(__dirname, '../../../modules/even-lc3');
let compiledBinary: string | null = null;

function compileHostBridge(): string {
  if (compiledBinary !== null) return compiledBinary;
  const cppRoot = join(moduleRoot, 'cpp');
  const lc3Root = join(cppRoot, 'liblc3');
  const workDir = mkdtempSync(join(tmpdir(), 'even-ai-lc3-'));
  const binary = join(workDir, 'host_lc3_bridge');
  const lc3Sources = readdirSync(lc3Root)
    .filter((name) => name.endsWith('.c'))
    .sort()
    .map((name) => join(lc3Root, name));
  const result = spawnSync(
    process.env.CC ?? 'clang',
    [
      '-O2',
      '-Wall',
      '-Wextra',
      '-I',
      cppRoot,
      '-I',
      lc3Root,
      resolve(__dirname, 'host_lc3_bridge.c'),
      join(cppRoot, 'even_lc3.c'),
      ...lc3Sources,
      '-lm',
      '-lpthread',
      '-o',
      binary,
    ],
    { encoding: 'utf8', timeout: 60_000 },
  );
  if (result.error !== undefined) {
    rmSync(workDir, { recursive: true, force: true });
    throw new Error(`clang is required to compile the host LC3 bridge: ${result.error.message}`);
  }
  if (result.status !== 0) {
    rmSync(workDir, { recursive: true, force: true });
    throw new Error(`host LC3 bridge build failed: ${result.stderr}`);
  }
  compiledBinary = binary;
  process.once('exit', () => {
    rmSync(workDir, { recursive: true, force: true });
  });
  return binary;
}

export class HostLc3Native implements EvenLc3NativeModule {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending: Array<{
    readonly resolve: (value: unknown) => void;
    readonly reject: (error: Error) => void;
  }> = [];
  private stdoutBuffer = '';
  private stderrText = '';
  private disposed = false;

  constructor(binary = compileHostBridge()) {
    this.child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.stdoutBuffer += chunk;
      let newline = this.stdoutBuffer.indexOf('\n');
      while (newline >= 0) {
        const line = this.stdoutBuffer.slice(0, newline).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
        if (line.length > 0) {
          const waiter = this.pending.shift();
          if (waiter !== undefined) {
            try {
              waiter.resolve(JSON.parse(line));
            } catch (error) {
              waiter.reject(error instanceof Error ? error : new Error(String(error)));
            }
          }
        }
        newline = this.stdoutBuffer.indexOf('\n');
      }
    });
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrText += chunk;
    });
    this.child.on('exit', (code) => {
      for (const waiter of this.pending.splice(0)) {
        waiter.reject(new Error(`host LC3 bridge exited (${code ?? 'signal'}): ${this.stderrText}`));
      }
    });
    this.child.on('error', (error) => {
      for (const waiter of this.pending.splice(0)) waiter.reject(error);
    });
  }

  private request(command: string): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error('host LC3 bridge disposed'));
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      this.pending.push({ resolve: resolvePromise, reject: rejectPromise });
      this.child.stdin.write(`${command}\n`);
    });
  }

  open(_dtUs: number, _srHz: number, _channels: number, _frameBytes: number): Promise<unknown> {
    return this.request('OPEN');
  }

  reset(handle: number): Promise<unknown> {
    return this.request(`RESET ${handle}`);
  }

  decodePacket(handle: number, packetBase64: string): Promise<unknown> {
    const hex = Buffer.from(packetBase64, 'base64').toString('hex');
    return this.request(`DECODE ${handle} ${hex}`);
  }

  close(handle: number): Promise<unknown> {
    return this.request(`CLOSE ${handle}`);
  }

  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.disposed = true;
    this.child.stdin.write('QUIT\n');
    this.child.stdin.end();
    return new Promise<void>((resolvePromise) => {
      const timer = setTimeout(() => {
        this.child.kill();
        resolvePromise();
      }, 500);
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolvePromise();
      });
    });
  }
}

export function createHostLc3Native(): HostLc3Native {
  return new HostLc3Native();
}
