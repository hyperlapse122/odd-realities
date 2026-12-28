#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimDevice, deviceFor, deviceTag, lockBuildTree } from '../../../apps/example-react-native/scripts/run-context.mjs';

const moduleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(moduleRoot, '../..');
const appRoot = join(repoRoot, 'apps/example-react-native');
const androidModule = 'hyperlapse122-odd-realities-lc3';
const cppRoot = join(moduleRoot, 'cpp');
const lc3Root = join(cppRoot, 'liblc3');
const fixturesDir = join(moduleRoot, 'fixtures');
const androidProject = join(appRoot, 'android');
const iosDeploymentFallback = '16.4';
const iosSimUdid = deviceFor('ios');
const androidSerial = deviceFor('android');
const plantFailure =
  process.env.PLANT_FAILURE === '1' || process.argv.includes('--plant-failure');
const requested = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'all';
if (!['host', 'ios', 'android', 'all'].includes(requested)) {
  throw new Error('usage: verify-lc3.mjs <host|ios|android|all> [--plant-failure]');
}
const evidenceDir = resolve(
  process.env.EVIDENCE_DIR ??
    join(
      appRoot,
      'artifacts',
      ['lc3', deviceTag('ios', iosSimUdid), deviceTag('android', androidSerial), plantFailure ? 'planted' : '']
        .filter(Boolean)
        .join('-'),
    ),
);
const failures = [];

function log(message) {
  process.stdout.write(`[lc3-verify] ${message}\n`);
}

function expect(condition, message) {
  if (!condition) failures.push(message);
}

function run(command, args, options = {}) {
  const {
    cwd = moduleRoot,
    env = {},
    logFile,
    allowFailure = false,
    maxBuffer = 128 * 1024 * 1024,
  } = options;
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer,
  });
  if (result.error) throw result.error;
  const body = `$ ${command} ${args.map(arg => arg === speechHex ? '[speech]' : arg).join(' ')}\n${result.stdout ?? ''}${result.stderr ?? ''}\n[exit ${result.status}]\n`;
  if (logFile) writeFileSync(logFile, body);
  if (result.status !== 0 && !allowFailure) {
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-60).join('\n');
    throw new Error(`${command} failed with exit ${result.status}\n${output}`);
  }
  return result;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function decodeFixtureBase64(value, expectedLength, label) {
  const bytes = Buffer.from(value, 'base64');
  expect(bytes.length === expectedLength, `${label} length ${bytes.length} != ${expectedLength}`);
  return bytes;
}

function loadFixtures() {
  const packet204 = JSON.parse(readFileSync(join(fixturesDir, 'valid-packet-204.json'), 'utf8'));
  const packet205 = JSON.parse(readFileSync(join(fixturesDir, 'valid-packet-205.json'), 'utf8'));
  const expected = JSON.parse(readFileSync(join(fixturesDir, 'expected-decode.json'), 'utf8'));
  const bytes204 = decodeFixtureBase64(packet204.packetBase64, 204, 'valid-packet-204');
  const bytes205 = decodeFixtureBase64(packet205.packetBase64, 205, 'valid-packet-205');
  const stream = decodeFixtureBase64(packet204.streamBase64, 200, 'stream');
  const metadata204 = decodeFixtureBase64(packet204.metadataBase64, 4, 'metadata-4');
  const metadata205 = decodeFixtureBase64(packet205.metadataBase64, 5, 'metadata-5');
  const plcPacket = decodeFixtureBase64(expected.plc.packetBase64, 204, 'plc-packet');
  const plcStream = decodeFixtureBase64(expected.plc.streamBase64, 200, 'plc-stream');
  expect(bytes204.equals(Buffer.concat([stream, metadata204])), '204 packet boundary mismatch');
  expect(bytes205.equals(Buffer.concat([stream, metadata205])), '205 packet boundary mismatch');
  expect(plcPacket.equals(Buffer.concat([plcStream, metadata204])), 'PLC packet boundary mismatch');
  expect(packet204.streamBase64 === packet205.streamBase64, '204/205 stream boundary mismatch');
  expect(packet204.packetSha256 === sha256(bytes204), '204 packet sha256 mismatch');
  expect(packet205.packetSha256 === sha256(bytes205), '205 packet sha256 mismatch');
  expect(packet204.streamSha256 === sha256(stream), 'stream sha256 mismatch');
  expect(packet204.metadataSha256 === sha256(metadata204), 'metadata-4 sha256 mismatch');
  expect(packet205.metadataSha256 === sha256(metadata205), 'metadata-5 sha256 mismatch');
  expect(expected.plc.packetSha256 === sha256(plcPacket), 'plc packet sha256 mismatch');
  expect(expected.config.dtUs === 10000 && expected.config.srHz === 16000, 'fixture config mismatch');
  expect(expected.config.channels === 1 && expected.config.frameBytes === 40, 'fixture frame config mismatch');
  expect(expected.frameCount === 5 && expected.pcmBytes === 1600, 'fixture decode dimensions mismatch');
  expect(expected.encodeStatus.every((status) => status === 0), 'fixture encoder status not valid');
  expect(expected.decodeStatus.every((status) => status === 0), 'fixture decode status not valid');
  expect(expected.plc.decodeStatus.every((status) => status === 1), 'fixture PLC status not valid');
  expect(typeof expected.note === 'string' && /lossy/i.test(expected.note), 'fixture lossy note missing');
  return {
    packet204,
    packet205,
    expected,
    hex204: bytes204.toString('hex'),
    hex205: bytes205.toString('hex'),
    hexPlc: plcPacket.toString('hex'),
  };
}

const speechPath = process.env.EVEN_G2_SPEECH_PACKETS;
const speechHash = process.env.EVEN_G2_DECODED_SHA256;
const speechHex = speechPath ? readFileSync(speechPath).toString('hex') : '';
if (speechPath || speechHash) {
  if (!speechHex || speechHex.length % 410 || !/^[a-f0-9]{64}$/.test(speechHash ?? '')) {
    throw new Error('Supply 205-byte EVEN_G2_SPEECH_PACKETS and the host EVEN_G2_DECODED_SHA256');
  }
}

function verifySpeech(output) {
  if (!speechHex) return;
  expect(output.speechSha256 === speechHash, 'Firmware speech PCM differs from the host decode');
  log(`Firmware speech: ${speechHex.length / 410} packets, PCM SHA-256 ${output.speechSha256}`);
}

function checkStaticConfiguration() {
  const runtimeSources = ['src/even-lc3.ts', 'src/index.ts', 'src/g2-mic-stream.ts'];
  for (const relative of runtimeSources) {
    const source = readFileSync(join(moduleRoot, relative), 'utf8');
    expect(!/\bBuffer\b/.test(source), `${relative} uses Node Buffer in app runtime`);
  }
  const podspec = readFileSync(join(moduleRoot, 'EvenLc3.podspec'), 'utf8');
  expect(
    !/-mios-simulator-version-min|-miphoneos-version-min|IPHONEOS_DEPLOYMENT_TARGET|EXCLUDED_ARCHS|VALID_ARCHS|ONLY_ACTIVE_ARCH|\bARCHS\s*=/.test(podspec),
    'EvenLc3.podspec hardcodes iOS deployment or architecture flags',
  );
  const fixtureCheck = run('node', [join(moduleRoot, 'scripts/generate-fixture.mjs'), '--check'], {
    logFile: join(evidenceDir, 'fixture-check.log'),
  });
  expect(
    `${fixtureCheck.stdout}${fixtureCheck.stderr}`.includes('fixtures verified'),
    'fixture regeneration check failed',
  );
  log('static config and fixture regeneration check: PASS');
}

function validateDecodeCase(platform, name, actual, expectation) {
  const expectedHash = plantFailure ? 'f'.repeat(64) : expectation.pcmSha256;
  if (!actual || actual.ok !== true) {
    expect(false, `${platform} ${name}: decode failed with ${JSON.stringify(actual)}`);
    return;
  }
  if (actual.pcmSha256 !== expectedHash) {
    failures.push(
      plantFailure
        ? `PLANT_FAILURE control: ${platform} ${name} PCM hash ${actual.pcmSha256} does not match expected ${expectedHash}`
        : `${platform} ${name} PCM hash ${actual.pcmSha256} != ${expectedHash}`,
    );
  }
  expect(actual.pcmBytes === 1600, `${platform} ${name} pcmBytes ${actual.pcmBytes} != 1600`);
  expect(actual.frames === 5, `${platform} ${name} frames ${actual.frames} != 5`);
  expect(actual.okFrames === expectation.okFrames, `${platform} ${name} okFrames mismatch`);
  expect(actual.plcFrames === expectation.plcFrames, `${platform} ${name} plcFrames mismatch`);
  expect(actual.errorFrames === 0, `${platform} ${name} errorFrames ${actual.errorFrames} != 0`);
  expect(
    JSON.stringify(actual.frameStatus) === JSON.stringify(expectation.frameStatus),
    `${platform} ${name} frameStatus mismatch`,
  );
  expect(actual.rawBytes === expectation.rawBytes, `${platform} ${name} rawBytes mismatch`);
  expect(actual.streamBytes === 200, `${platform} ${name} streamBytes mismatch`);
  expect(actual.metadataBytes === expectation.metadataBytes, `${platform} ${name} metadataBytes mismatch`);
  expect(actual.boundariesExact === true, `${platform} ${name} boundaries not exact`);
}

function validatePlatform(platform, output, fixtures) {
  expect(output.platform === platform, `${platform} platform label ${output.platform}`);
  validateDecodeCase(platform, 'valid204', output.valid204, {
    pcmSha256: fixtures.expected.pcmSha256,
    okFrames: 5,
    plcFrames: 0,
    frameStatus: ['ok', 'ok', 'ok', 'ok', 'ok'],
    rawBytes: 204,
    metadataBytes: 4,
  });
  validateDecodeCase(platform, 'valid205', output.valid205, {
    pcmSha256: fixtures.expected.pcmSha256,
    okFrames: 5,
    plcFrames: 0,
    frameStatus: ['ok', 'ok', 'ok', 'ok', 'ok'],
    rawBytes: 205,
    metadataBytes: 5,
  });
  validateDecodeCase(platform, 'plc', output.plc, {
    pcmSha256: fixtures.expected.plc.pcmSha256,
    okFrames: 0,
    plcFrames: 5,
    frameStatus: ['plc', 'plc', 'plc', 'plc', 'plc'],
    rawBytes: 204,
    metadataBytes: 4,
  });
  const checks = output.checks ?? {};
  for (const key of [
    'resetSameHandle',
    'resetSamePcm',
    'resetSameMetrics',
    'decodeAfterInvalidLengthSamePcm',
    'validAfterPlcOk',
    'resetAfterPlcSamePcm',
    'reopenNewHandle',
    'concurrentSameHandleSamePcm',
    'concurrentDistinctHandlesSamePcm',
  ]) {
    expect(checks[key] === true, `${platform} checks.${key} is ${checks[key]}`);
  }
  expect(checks.closedDecode === 'closed_handle', `${platform} closedDecode ${checks.closedDecode}`);
  expect(checks.closedReset === 'closed_handle', `${platform} closedReset ${checks.closedReset}`);
  expect(checks.closedClose === 'closed_handle', `${platform} closedClose ${checks.closedClose}`);
  expect(checks.malformedHandleZero === 'invalid_handle', `${platform} malformedHandleZero ${checks.malformedHandleZero}`);
  expect(checks.malformedHandleLarge === 'invalid_handle', `${platform} malformedHandleLarge ${checks.malformedHandleLarge}`);
  expect(checks.oldHandleAfterReopen === 'closed_handle', `${platform} oldHandleAfterReopen ${checks.oldHandleAfterReopen}`);
  for (const key of ['dt', 'sr', 'channels', 'frameBytes']) {
    expect(
      checks.invalidConfig?.[key] === 'invalid_config',
      `${platform} invalidConfig.${key} is ${checks.invalidConfig?.[key]}`,
    );
  }
  for (const key of ['zero', '199', '203', '206', '1000']) {
    expect(
      checks.invalidLength?.[key] === 'invalid_length',
      `${platform} invalidLength.${key} is ${checks.invalidLength?.[key]}`,
    );
  }
  expect(checks.handleLimit?.opened === 16, `${platform} handleLimit.opened ${checks.handleLimit?.opened}`);
  expect(checks.handleLimit?.error === 'handle_limit', `${platform} handleLimit.error ${checks.handleLimit?.error}`);
}

function runHostProbe(fixtures) {
  const workDir = mkdtempSync(join(tmpdir(), 'even-lc3-host-'));
  try {
    const cSources = readdirSync(lc3Root)
      .filter((name) => name.endsWith('.c'))
      .sort()
      .map((name) => join(lc3Root, name));
    const probe = join(workDir, 'host_probe');
    run(
      process.env.CC ?? 'clang',
      [
        '-O2', '-ffp-contract=off', '-U__ARM_NEON',
        '-Wall',
        '-Wextra',
        '-I',
        cppRoot,
        '-I',
        lc3Root,
        join(moduleRoot, 'probes/host_probe.c'),
        join(cppRoot, 'even_lc3.c'),
        ...cSources,
        '-lm',
        '-lpthread',
        '-o',
        probe,
      ],
      { logFile: join(evidenceDir, 'host-build.log') },
    );
    const result = run(probe, [fixtures.hex204, fixtures.hex205, fixtures.hexPlc], {
      logFile: join(evidenceDir, 'host-run.log'),
    });
    expect((result.stderr ?? '').trim() === '', `host probe wrote stderr: ${result.stderr}`);
    const output = JSON.parse(result.stdout);
    for (const name of ['valid204', 'valid205', 'plc']) {
      const decoded = output[name];
      if (decoded?.ok) {
        decoded.pcmSha256 = sha256(Buffer.from(decoded.pcmHex, 'hex'));
        delete decoded.pcmHex;
      }
    }
    writeFileSync(join(evidenceDir, 'host.json'), `${JSON.stringify(output, null, 2)}\n`);
    validatePlatform('host', output, fixtures);
    log(`host: valid PCM ${output.valid204.pcmSha256}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function iosDeploymentTarget() {
  const propertiesPath = join(appRoot, 'ios/Podfile.properties.json');
  if (existsSync(propertiesPath)) {
    const properties = JSON.parse(readFileSync(propertiesPath, 'utf8'));
    if (typeof properties['ios.deploymentTarget'] === 'string') {
      return properties['ios.deploymentTarget'];
    }
  }
  const podfilePath = join(appRoot, 'ios/Podfile');
  if (existsSync(podfilePath)) {
    const podfile = readFileSync(podfilePath, 'utf8');
    const explicit = /platform\s+:ios,\s*['"](\d+(?:\.\d+)?)['"]/.exec(podfile);
    if (explicit) return explicit[1];
    const fallback = /platform\s+:ios,[^\n]*\|\|\s*['"](\d+(?:\.\d+)?)['"]/.exec(podfile);
    if (fallback) return fallback[1];
  }
  return iosDeploymentFallback;
}

function compileIosProbe(sdk, targetTriple, outputPath, logFile, link = true) {
  const workDir = mkdtempSync(join(tmpdir(), 'even-lc3-ios-'));
  const sdkPath = run('xcrun', ['--sdk', sdk, '--show-sdk-path']).stdout.trim();
  const clang = ['xcrun', '--sdk', sdk, 'clang'];
  const objects = [];
  try {
    const cSources = [
      join(cppRoot, 'even_lc3.c'),
      ...readdirSync(lc3Root)
        .filter((name) => name.endsWith('.c'))
        .sort()
        .map((name) => join(lc3Root, name)),
    ];
    cSources.forEach((source, index) => {
      const object = join(workDir, `c${index}.o`);
      run(
        clang[0],
        [
          clang[1],
          clang[2],
          clang[3],
          '-O2', '-ffp-contract=off', '-U__ARM_NEON',
          '-target',
          targetTriple,
          '-isysroot',
          sdkPath,
          '-I',
          cppRoot,
          '-I',
          lc3Root,
          '-c',
          source,
          '-o',
          object,
        ],
        { allowFailure: !link, logFile: index === 0 ? logFile : undefined },
      );
      objects.push(object);
    });
    const swiftArgs = [
      '--sdk',
      sdk,
      'swiftc',
      '-O',
      '-sdk',
      sdkPath,
      '-target',
      targetTriple,
      '-Xcc',
      '-I',
      '-Xcc',
      cppRoot,
      '-Xcc',
      '-I',
      '-Xcc',
      lc3Root,
      '-import-objc-header',
      join(moduleRoot, 'probes/ios/BridgingHeader.h'),
      join(moduleRoot, 'ios/EvenLc3Core.swift'),
      join(moduleRoot, 'probes/ios/main.swift'),
      ...objects,
      '-lm',
    ];
    if (link) swiftArgs.push('-o', outputPath);
    else swiftArgs.push('-emit-object', '-o', outputPath);
    const result = run('xcrun', swiftArgs, { allowFailure: true, logFile });
    return result.status === 0;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function runIosProbe(fixtures) {
  const deviceLock = claimDevice('ios', iosSimUdid);
  try {
    runIosProbeOn(fixtures);
  } finally {
    deviceLock.release();
  }
}

function runIosProbeOn(fixtures) {
  const booted = run('xcrun', ['simctl', 'list', 'devices', 'booted', '-j']).stdout;
  expect(booted.includes(iosSimUdid), `iOS Simulator ${iosSimUdid} is not booted`);
  const deploymentTarget = iosDeploymentTarget();
  const workDir = mkdtempSync(join(tmpdir(), 'even-lc3-ios-run-'));
  try {
    const simulatorProbe = join(workDir, 'ios_probe');
    const compiled = compileIosProbe(
      'iphonesimulator',
      `arm64-apple-ios${deploymentTarget}-simulator`,
      simulatorProbe,
      join(evidenceDir, 'ios-build-arm64.log'),
    );
    if (!compiled) throw new Error('iOS arm64 simulator probe failed to build');
    const result = run(
      'xcrun',
      ['simctl', 'spawn', iosSimUdid, simulatorProbe, fixtures.hex204, fixtures.hex205, fixtures.hexPlc, ...(speechHex ? [speechHex] : [])],
      { logFile: join(evidenceDir, 'ios-run.log') },
    );
    expect((result.stderr ?? '').trim() === '', `iOS probe wrote stderr: ${result.stderr}`);
    const output = JSON.parse(result.stdout);
    writeFileSync(join(evidenceDir, 'ios-simulator.json'), `${JSON.stringify(output, null, 2)}\n`);
    verifySpeech(output);
    validatePlatform('ios-simulator', output, fixtures);

    const x86Compile = compileIosProbe(
      'iphonesimulator',
      `x86_64-apple-ios${deploymentTarget}-simulator`,
      join(workDir, 'ios_probe_x86_64'),
      join(evidenceDir, 'ios-build-x86_64.log'),
    );
    expect(x86Compile, `iOS x86_64 simulator probe build failed (deployment ${deploymentTarget})`);
    const deviceCompile = compileIosProbe(
      'iphoneos',
      `arm64-apple-ios${deploymentTarget}`,
      join(workDir, 'ios_probe_device'),
      join(evidenceDir, 'ios-build-device.log'),
    );
    expect(deviceCompile, `iOS arm64 device probe build failed (deployment ${deploymentTarget})`);
    writeFileSync(
      join(evidenceDir, 'ios-builds.json'),
      `${JSON.stringify(
        {
          deploymentTarget,
          simulatorArm64: true,
          simulatorX86_64Compiled: x86Compile,
          deviceArm64Compiled: deviceCompile,
        },
        null,
        2,
      )}\n`,
    );
    log(`ios-simulator: valid PCM ${output.valid204.pcmSha256}`);
    log(`ios builds: deployment ${deploymentTarget} arm64-sim run, x86_64-sim compile=${x86Compile}, arm64-device compile=${deviceCompile}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function runAndroidProbe(fixtures) {
  const deviceLock = claimDevice('android', androidSerial);
  try {
    runAndroidProbeOn(fixtures);
  } finally {
    deviceLock.release();
  }
}

/** Builds the test APK in the shared generated android/ tree, under its lock, and copies it out. */
function buildAndroidTestApk() {
  const lock = lockBuildTree('android', appRoot);
  try {
    if (!existsSync(join(androidProject, 'gradlew'))) {
      log('android: generated project missing, running expo prebuild --platform android');
      run('pnpm', ['exec', 'expo', 'prebuild', '--platform', 'android'], {
        cwd: appRoot,
        env: { CI: '1', EXPO_NO_TELEMETRY: '1' },
        logFile: join(evidenceDir, 'android-prebuild.log'),
      });
    }
    const gradleArgs = [`:${androidModule}:assembleDebugAndroidTest`, '--console=plain'];
    if (process.env.ANDROID_NDK_VERSION) {
      gradleArgs.push(`-PndkVersion=${process.env.ANDROID_NDK_VERSION}`);
    }
    run('./gradlew', gradleArgs, {
      cwd: androidProject,
      logFile: join(evidenceDir, 'android-build.log'),
    });
    const built = join(
      moduleRoot,
      `android/build/outputs/apk/androidTest/debug/${androidModule}-debug-androidTest.apk`,
    );
    if (!existsSync(built)) throw new Error(`missing Android test APK: ${built}`);
    const apkPath = join(evidenceDir, 'even-lc3-debug-androidTest.apk');
    copyFileSync(built, apkPath);
    return apkPath;
  } finally {
    lock.release();
  }
}

function runAndroidProbeOn(fixtures) {
  const apkPath = buildAndroidTestApk();
  const install = run('adb', ['-s', androidSerial, 'install', '-r', apkPath], {
    logFile: join(evidenceDir, 'android-install.log'),
  });
  expect(`${install.stdout}${install.stderr}`.includes('Success'), `Android test APK install failed on ${androidSerial}`);
  const instrument = run(
    'adb',
    [
      '-s',
      androidSerial,
      'shell',
      'am',
      'instrument',
      '-w',
      '-r',
      '-e',
      'packet204Hex',
      fixtures.hex204,
      '-e',
      'packet205Hex',
      fixtures.hex205,
      '-e',
      'plcHex',
      fixtures.hexPlc,
      ...(speechHex ? ['-e', 'speechHex', speechHex] : []),
      'expo.modules.evenlc3.test/expo.modules.evenlc3.EvenLc3Instrumentation',
    ],
    { logFile: join(evidenceDir, 'android-instrument.log') },
  );
  const stdout = instrument.stdout ?? '';
  expect(!stdout.includes('lc3Error'), `Android instrumentation error: ${stdout}`);
  const marker = 'INSTRUMENTATION_RESULT: lc3Json=';
  const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith(marker));
  if (!line) throw new Error(`Android instrumentation did not return lc3Json:\n${stdout}`);
  const output = JSON.parse(line.slice(marker.length));
  writeFileSync(join(evidenceDir, 'android-emulator.json'), `${JSON.stringify(output, null, 2)}\n`);
  verifySpeech(output);
  validatePlatform('android-emulator', output, fixtures);
  const model = run('adb', ['-s', androidSerial, 'shell', 'getprop', 'ro.product.model'], {
    allowFailure: true,
  }).stdout.trim();
  const abi = run('adb', ['-s', androidSerial, 'shell', 'getprop', 'ro.product.cpu.abi'], {
    allowFailure: true,
  }).stdout.trim();
  log(`android-emulator: valid PCM ${output.valid204.pcmSha256} (${androidSerial} ${model} ${abi})`);
}

function main() {
  mkdirSync(evidenceDir, { recursive: true });
  log(`evidence: ${evidenceDir}`);
  if (plantFailure) log('PLANT_FAILURE=1 control active');
  const fixtures = loadFixtures();
  checkStaticConfiguration();
  const targets = requested === 'all' ? ['host', 'ios', 'android'] : [requested];
  if (targets.includes('host')) runHostProbe(fixtures);
  if (targets.includes('ios')) runIosProbe(fixtures);
  if (targets.includes('android')) runAndroidProbe(fixtures);

  if (plantFailure) {
    const planted = failures.filter((failure) => failure.startsWith('PLANT_FAILURE control:'));
    if (planted.length === 0) {
      throw new Error('PLANT_FAILURE=1 control did not trigger a hash mismatch');
    }
    log(`PLANT_FAILURE control failed as expected (${planted.length} hash gate failures)`);
    for (const failure of failures) log(failure);
    process.exit(1);
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
  writeFileSync(
    join(evidenceDir, 'summary.json'),
    `${JSON.stringify(
      {
        result: 'PASS',
        platform: requested,
        validPacket204Sha256: fixtures.packet204.packetSha256,
        validPacket205Sha256: fixtures.packet205.packetSha256,
        expectedPcmSha256: fixtures.expected.pcmSha256,
        plcPcmSha256: fixtures.expected.plc.pcmSha256,
        iosSimulator: iosSimUdid,
        androidSerial,
      },
      null,
      2,
    )}\n`,
  );
  log(`PASS: ${targets.join(', ')}`);
}

try {
  main();
} catch (error) {
  console.error(`[lc3-verify] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
