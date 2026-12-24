#!/usr/bin/env node
// Compare two compiled protocol package directories. Samples contain no device data.
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const samplesPerRun = 1000;
const warmups = 500;
const rounds = 5;

if (process.argv[2] === '--worker') {
  const sdk = await import(pathToFileURL(`${process.argv[3]}/index.js`).href);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const mixed = '\uc548\ub155\ud558\uc138\uc694 English 日本語 中文 👩🏽‍💻 🇰🇷 e\u0301\n';
  const message = mixed.repeat(12);
  const captions = [mixed.slice(0, 12), mixed, mixed.repeat(2)];
  const fixedRing = sdk.RingProtocol.encodeV2Raw(5, 1, 0, 6, Uint8Array.of(1));
  const crcPayload = encoder.encode(message);
  let expectedCrc = 0xffff;
  for (const byte of crcPayload) {
    expectedCrc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) expectedCrc = ((expectedCrc & 0x8000) ? (expectedCrc << 1) ^ 0x1021 : expectedCrc << 1) & 0xffff;
  }
  const cases = {
    crc16() {
      if (sdk.Crc16.compute(crcPayload) !== expectedCrc) throw Error('checksum mismatch');
      return crcPayload.length;
    },
    notification() {
      const input = { msgId: 1n, appIdentifier: 'org.example', title: mixed,
        subtitle: mixed, message, timeSec: 1n, dateText: '19700101T000001', displayName: 'Example' };
      const json = sdk.NotificationFileJson.notificationJson(input);
      const payload = encoder.encode(json);
      const frames = sdk.G2FrameCodec.encode(4, payload, 2, true, 1, 2, 247);
      const reassembler = new sdk.G2Reassembler();
      let result = null;
      for (const frame of frames) result = reassembler.feed(frame) ?? result;
      if (!result?.crcOk || JSON.parse(decoder.decode(result.payload)).android_notification.message !== message) throw Error('notification mismatch');
      return payload.length;
    },
    gesturePacket() {
      const decoded = sdk.RingProtocol.decode(fixedRing);
      if (!decoded?.crc32Ok || !decoded.crc16Ok || decoded.sub !== 6 || decoded.payload[0] !== 1) throw Error('ring frame mismatch');
      return fixedRing.length;
    },
    transcribe() {
      let bytes = 0;
      for (let i = 0; i < captions.length; i++) {
        const payload = sdk.TranscribeProto.result(i, captions[i], i === captions.length - 1);
        const parsed = sdk.TranscribeProto.parse(payload);
        if (parsed.resultText !== captions[i] || parsed.endFlag !== Number(i === captions.length - 1)) throw Error('transcribe mismatch');
        bytes += payload.length;
      }
      return bytes;
    },
    conversate() {
      let bytes = 0;
      for (let i = 0; i < captions.length; i++) {
        const payload = sdk.ConversateProto.transcribeData(i, captions[i], i === captions.length - 1);
        const parsed = sdk.ConversateProto.parse(payload);
        if (parsed.transcribeData?.text !== captions[i] || parsed.transcribeData.endFlag !== Number(i === captions.length - 1)) throw Error('conversate mismatch');
        bytes += payload.length;
      }
      return bytes;
    },
  };
  const output = {};
  for (const [name, operation] of Object.entries(cases)) {
    for (let i = 0; i < warmups; i++) operation();
    const durationsMs = [];
    let bytes = 0;
    let errors = 0;
    for (let i = 0; i < samplesPerRun; i++) {
      const start = performance.now();
      try { bytes += operation(); } catch { errors++; }
      durationsMs.push(Number((performance.now() - start).toFixed(6)));
    }
    output[name] = { durationsMs, bytes, errors };
  }
  console.log(JSON.stringify(output));
} else {
  const [before, after] = process.argv.slice(2);
  if (!before || !after) throw Error('usage: node scripts/benchmark-sdk.mjs <baseline-dist> <current-dist>');
  const runs = [];
  for (let round = 0; round < rounds; round++) {
    for (const [side, path] of round % 2 === 0 ? [['baseline', before], ['current', after]] : [['current', after], ['baseline', before]]) {
      const child = spawnSync(process.execPath, [process.argv[1], '--worker', path], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
      if (child.status !== 0) throw Error(`benchmark ${side} failed: ${child.stderr}`);
      const results = JSON.parse(child.stdout);
      if (Object.values(results).some((result) => result.errors !== 0 || result.bytes === 0)) throw Error(`benchmark ${side} had failed or empty operations`);
      runs.push({ round, side, results });
    }
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, samplesPerRun, warmups, runs }));
}
