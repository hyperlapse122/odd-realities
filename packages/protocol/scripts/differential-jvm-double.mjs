#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const EXPONENT_MASK = 0x7ff0000000000000n;
const DEFAULT_COUNT = 2000;
const JAVA_SOURCE = `
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;

public final class DoubleDifferential {
    public static void main(String[] args) throws Exception {
        BufferedReader input = new BufferedReader(
            new InputStreamReader(System.in, StandardCharsets.US_ASCII)
        );
        StringBuilder output = new StringBuilder();
        String bits;
        while ((bits = input.readLine()) != null) {
            double value = Double.longBitsToDouble(Long.parseUnsignedLong(bits, 16));
            output.append(bits).append('\\t').append(Double.toString(value)).append('\\n');
        }
        System.out.print(output);
    }
}
`;

function doubleBits(value) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0);
}

function bitsDouble(bits) {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

function sampleBits(count) {
  const bits = [
    0n,
    1n << 63n,
    0x7ff0000000000000n,
    0xfff0000000000000n,
    0x7ff8000000000000n,
    0x0000000000000001n,
    0x8000000000000001n,
    0x000fffffffffffffn,
    0x0010000000000000n,
    0x7fefffffffffffffn,
    0x3fefffffffffffffn,
    0x3ff0000000000000n,
    0x3ff0000000000001n,
    0x3f50624dd2f1a9fbn,
    0x3f50624dd2f1a9fcn,
    0x3f50624dd2f1a9fdn,
    0x416312cfffffffffn,
    0x416312d000000000n,
    0x416312d000000001n,
    0x44b52d02c7e14af5n,
    0x44b52d02c7e14af6n,
    0x44b52d02c7e14af7n,
    ...[0.1, 2.675, 36.15, 1e-3, 1e7, 1e21, 1e22, 1e23].map(doubleBits),
  ];
  const seen = new Set(bits.map((value) => value.toString()));
  const add = (value) => {
    if ((value & EXPONENT_MASK) === EXPONENT_MASK) return;
    const text = value.toString();
    if (seen.has(text)) return;
    seen.add(text);
    bits.push(value);
  };
  for (let value = 2n; value <= 64n && bits.length < count; value += 1n) add(value);
  for (let bit = 0n; bit < 52n && bits.length < count; bit += 1n) {
    for (const offset of [-1n, 0n, 1n]) {
      const fraction = (1n << bit) + offset;
      if (fraction > 0n && fraction <= 0xfffffffffffffn) add(fraction);
    }
  }
  const exponents = [
    1, 2, 3, 511, 512, 513, 1021, 1022, 1023, 1024, 1025, 1074, 1075, 1076,
    1534, 1535, 1536, 2044, 2045, 2046,
  ];
  const fractions = [
    0n, 1n, 2n, 3n, 0x7ffffffffffffn, 0x8000000000000n, 0x8000000000001n,
    0xaaaaaaaaaaaaan, 0x5555555555555n, 0xffffffffffffen, 0xfffffffffffffn,
  ];
  for (const exponent of exponents) {
    for (const fraction of fractions) {
      if (bits.length >= count) break;
      add((BigInt(exponent) << 52n) | fraction);
    }
  }
  let state = 0xd1b54a32d192ed03n;
  while (bits.length < count) {
    state ^= (state << 13n) & 0xffffffffffffffffn;
    state ^= state >> 7n;
    state ^= (state << 17n) & 0xffffffffffffffffn;
    state &= 0xffffffffffffffffn;
    add(state);
  }
  return bits.slice(0, count).map((value) => value.toString(16).padStart(16, '0'));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} exited with status ${result.status}\n${[result.stdout, result.stderr]
        .filter(Boolean)
        .join('\n')}`,
    );
  }
  return result;
}

function differences(rows) {
  return rows.filter((row) => row.actual !== row.expected);
}

function parseCount(args) {
  if (args.length === 0) return DEFAULT_COUNT;
  if (args.length !== 2 || args[0] !== '--count') {
    throw new Error('Usage: node --experimental-strip-types packages/protocol/scripts/differential-jvm-double.mjs [--count N]');
  }
  const count = Number(args[1]);
  if (!Number.isSafeInteger(count) || count < 1 || count > 1_000_000) {
    throw new Error('--count must be an integer from 1 through 1000000');
  }
  return count;
}

async function main() {
  const count = parseCount(process.argv.slice(2));
  const bits = sampleBits(count);
  const tempDir = mkdtempSync(join(tmpdir(), 'jvm-double-differential-'));
  try {
    const source = join(tempDir, 'DoubleDifferential.java');
    writeFileSync(source, JAVA_SOURCE);
    run('javac', ['-encoding', 'UTF-8', '-d', tempDir, source]);
    const java = run('java', ['-cp', tempDir, 'DoubleDifferential'], {
      input: `${bits.join('\n')}\n`,
    });
    const expected = java.stdout.split('\n').filter(Boolean).map((line) => {
      const separator = line.indexOf('\t');
      if (separator !== 16) throw new Error(`Unexpected JVM output: ${line}`);
      return { bits: line.slice(0, separator), text: line.slice(separator + 1) };
    });
    if (expected.length !== bits.length || expected.some((row, index) => row.bits !== bits[index])) {
      throw new Error(`JVM returned ${expected.length} of ${bits.length} ordered comparisons`);
    }
    const { formatJavaDouble } = await import('../src/num/jvm-number.ts');
    const started = performance.now();
    const rows = expected.map((row) => ({
      bits: row.bits,
      expected: row.text,
      actual: formatJavaDouble(bitsDouble(BigInt(`0x${row.bits}`))),
    }));
    const elapsed = performance.now() - started;
    if (differences([{ expected: '4.9E-324', actual: '5.0E-324' }]).length !== 1) {
      throw new Error('Mismatch control did not detect a known-bad value');
    }
    const failed = differences(rows);
    if (failed.length > 0) {
      throw new Error(
        `${failed.length} of ${rows.length} JVM comparisons differ\n${failed
          .slice(0, 20)
          .map((row) => `${row.bits}: JVM ${row.expected}; TypeScript ${row.actual}`)
          .join('\n')}`,
      );
    }
    const version = run('java', ['-version']).stderr.split('\n')[0];
    process.stdout.write(`Matched ${rows.length} values with ${version} in ${elapsed.toFixed(1)} ms\n`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
