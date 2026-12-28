#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cppRoot = join(moduleRoot, 'cpp');
const lc3Root = join(cppRoot, 'liblc3');
const fixturesDir = join(moduleRoot, 'fixtures');
const checkMode = process.argv.includes('--check');

const metadata4 = Uint8Array.from([0x00, 0x01, 0x02, 0x03]);
const metadata5 = Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x04]);

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function base64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

function concat(...parts) {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function writeFixture(name, value) {
  const path = join(fixturesDir, name);
  const body = `${JSON.stringify(value, null, 2)}\n`;
  if (checkMode) {
    if (!existsSync(path)) throw new Error(`missing fixture: ${name}`);
    const existing = readFileSync(path, 'utf8');
    if (existing !== body) throw new Error(`fixture drift: ${name}`);
    return;
  }
  writeFileSync(path, body);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed (${result.status}): ${result.stderr || result.stdout}`);
  }
  return result;
}

function main() {
  const workDir = mkdtempSync(join(tmpdir(), 'even-lc3-fixture-'));
  try {
    const cSources = readdirSync(lc3Root)
      .filter((name) => name.endsWith('.c'))
      .sort()
      .map((name) => join(lc3Root, name));
    const generator = join(workDir, 'lc3_fixture_gen');
    run('clang', [
      '-O2', '-ffp-contract=off', '-U__ARM_NEON',
      '-I',
      lc3Root,
      join(moduleRoot, 'tools/lc3_fixture_gen.c'),
      ...cSources,
      '-lm',
      '-o',
      generator,
    ]);
    run(generator, [workDir]);

    const stream = readFileSync(join(workDir, 'stream.bin'));
    const decodedPcm = readFileSync(join(workDir, 'decoded.pcm'));
    const inputPcm = readFileSync(join(workDir, 'input.pcm'));
    const plcPcm = readFileSync(join(workDir, 'plc.pcm'));
    if (stream.length !== 200) throw new Error(`stream length ${stream.length} != 200`);
    if (decodedPcm.length !== 1600) throw new Error(`decoded PCM length ${decodedPcm.length} != 1600`);
    if (inputPcm.length !== 1600) throw new Error(`input PCM length ${inputPcm.length} != 1600`);
    if (plcPcm.length !== 1600) throw new Error(`PLC PCM length ${plcPcm.length} != 1600`);

    const packet204 = concat(stream, metadata4);
    const packet205 = concat(stream, metadata5);
    const plcStream = new Uint8Array(200).fill(0xff);
    const plcPacket = concat(plcStream, metadata4);

    writeFixture('valid-packet-204.json', {
      name: 'even-lc3-valid-204',
      config: { dtUs: 10000, srHz: 16000, channels: 1, frameBytes: 40 },
      packetLength: packet204.length,
      streamLength: 200,
      metadataLength: metadata4.length,
      packetBase64: base64(packet204),
      streamBase64: base64(stream),
      metadataBase64: base64(metadata4),
      packetSha256: sha256(packet204),
      streamSha256: sha256(stream),
      metadataSha256: sha256(metadata4),
    });

    writeFixture('valid-packet-205.json', {
      name: 'even-lc3-valid-205',
      config: { dtUs: 10000, srHz: 16000, channels: 1, frameBytes: 40 },
      packetLength: packet205.length,
      streamLength: 200,
      metadataLength: metadata5.length,
      packetBase64: base64(packet205),
      streamBase64: base64(stream),
      metadataBase64: base64(metadata5),
      packetSha256: sha256(packet205),
      streamSha256: sha256(stream),
      metadataSha256: sha256(metadata5),
    });

    const perFrameSha256 = [];
    for (let index = 0; index < 5; index += 1) {
      perFrameSha256.push(sha256(decodedPcm.subarray(index * 320, (index + 1) * 320)));
    }
    const plcPerFrameSha256 = [];
    for (let index = 0; index < 5; index += 1) {
      plcPerFrameSha256.push(sha256(plcPcm.subarray(index * 320, (index + 1) * 320)));
    }

    writeFixture('expected-decode.json', {
      generator: 'packages/lc3/scripts/generate-fixture.mjs',
      encoder: 'google/liblc3 f9c127fd35975a0494b9e187589501ee984dc4b6 lc3_encode LC3_PCM_FORMAT_S16',
      config: { dtUs: 10000, srHz: 16000, channels: 1, frameBytes: 40 },
      packetLength: 204,
      streamLength: 200,
      metadataLength: 4,
      frameCount: 5,
      pcmBytes: 1600,
      sampleCount: 800,
      pcmSha256: sha256(decodedPcm),
      perFrameSha256,
      firstSamples: Array.from(
        new Int16Array(decodedPcm.buffer, decodedPcm.byteOffset, 8),
      ),
      lastSamples: Array.from(
        new Int16Array(decodedPcm.buffer, decodedPcm.byteOffset + 1584, 8),
      ),
      encodeStatus: [0, 0, 0, 0, 0],
      decodeStatus: [0, 0, 0, 0, 0],
      inputPcmSha256: sha256(inputPcm),
      inputPcmBase64: base64(inputPcm),
      plc: {
        streamBase64: base64(plcStream),
        packetBase64: base64(plcPacket),
        packetSha256: sha256(plcPacket),
        decodeStatus: [1, 1, 1, 1, 1],
        pcmBytes: 1600,
        pcmSha256: sha256(plcPcm),
        perFrameSha256: plcPerFrameSha256,
      },
      note: 'LC3 is lossy. This pins deterministic host decoder output for the generated packet, not near-lossless audio.',
    });
    process.stdout.write(`fixtures ${checkMode ? 'verified' : 'generated'}\n`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`[generate-fixture] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
