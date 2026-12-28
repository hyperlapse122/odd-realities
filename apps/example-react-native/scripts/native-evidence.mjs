#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmulatorBridgeFixture } from './emulator-bridge-fixture.mjs';
import { verifyEmulatorEvidenceFile } from './emulator-evidence.mjs';
import { claimDevice, deviceFor, lockBuildTree, newRunId, outDirName } from './run-context.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lc3Version = JSON.parse(readFileSync(join(appRoot, 'node_modules/@hyperlapse122/odd-realities-lc3/package.json'), 'utf8')).version;
const evidenceRoot = resolve(process.env.EVIDENCE_DIR ?? join(appRoot, 'artifacts'));
const iosSimUdid = deviceFor('ios');
const androidSerial = deviceFor('android');
const runId = newRunId();
const bundleIdentifier = 'com.oddrealities.example';
const tabs = [
  { id: 'devices', title: 'Devices' },
  { id: 'status', title: 'Status' },
  { id: 'ai', title: 'Even AI' },
  { id: 'apps', title: 'Library' },
  { id: 'tools', title: 'Tools' },
  { id: 'settings', title: 'Settings' },
  { id: 'console', title: 'Console' },
  { id: 'info', title: 'Info' },
];
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function log(message) {
  process.stdout.write(`[native-evidence] ${message}\n`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function combinedOutput(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function run(command, args, options = {}) {
  const {
    cwd = appRoot,
    env = {},
    logFile,
    allowFailure = false,
    encoding = 'utf8',
    maxBuffer = 128 * 1024 * 1024,
  } = options;
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding,
    maxBuffer,
  });
  if (result.error) throw result.error;
  if (logFile) {
    const body =
      encoding === 'utf8'
        ? combinedOutput(result)
        : `[binary output ${Buffer.isBuffer(result.stdout) ? result.stdout.length : 0} bytes]\n`;
    writeFileSync(logFile, `$ ${command} ${args.join(' ')}\n${body}\n[exit ${result.status}]\n`);
  }
  if (result.status !== 0 && !allowFailure) {
    const output = encoding === 'utf8' ? combinedOutput(result) : '';
    const tail = output.split('\n').filter(Boolean).slice(-80).join('\n');
    throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}\n${tail}`);
  }
  return result;
}

function prepareOutDir(platform, plantFailure) {
  const outDir = join(evidenceRoot, outDirName(platform, deviceFor(platform), plantFailure));
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  return outDir;
}

function prebuild(platform, outDir, emulatorEnv) {
  log(`${platform}: expo prebuild --clean`);
  run('pnpm', ['exec', 'expo', 'prebuild', '--clean', '--platform', platform], {
    logFile: join(outDir, 'prebuild.log'),
    env: { CI: '1', EXPO_NO_TELEMETRY: '1', ...emulatorEnv },
  });
}

async function startFixture(outDir, adbReverseSerial) {
  const fixture = await startEmulatorBridgeFixture({
    evidenceFile: join(outDir, 'emulator-evidence.json'),
    adbReverseSerial,
  });
  const emulatorEnv = {
    EVEN_EMULATOR_WS_URL: fixture.url,
    EVEN_EMULATOR_TOKEN: fixture.token,
  };
  writeFileSync(
    join(outDir, 'emulator-fixture.json'),
    `${JSON.stringify(
      {
        url: fixture.url,
        port: fixture.port,
        backend: fixture.backend,
        executesFirmware: fixture.executesFirmware,
        evidenceFile: fixture.evidenceFile,
      },
      null,
      2,
    )}\n`,
  );
  return { fixture, emulatorEnv };
}

function stopFixtureAndVerify(fixture, outDir) {
  return fixture.stop().then(() => {
    const summary = verifyEmulatorEvidenceFile(join(outDir, 'emulator-evidence.json'), {
      expectedBrightness: 80,
      expectedSilentMode: true,
      expectedWearDetection: false,
    });
    writeFileSync(
      join(outDir, 'emulator-evidence-summary.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    return summary;
  });
}

export function findFileRecursive(rootDir, fileName) {
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const next = join(current, entry.name);
      if (entry.isDirectory()) stack.push(next);
      else if (entry.name === fileName) return next;
    }
  }
  return null;
}

function assertEmbeddedEmulatorConfig(configJson, fixture, label) {
  const embedded = configJson?.extra?.evenEmulator;
  assert(embedded !== null && typeof embedded === 'object', `${label}: embedded expo config missing extra.evenEmulator`);
  assert(embedded.url === fixture.url, `${label}: embedded emulator URL mismatch`);
  assert(embedded.token === fixture.token, `${label}: embedded emulator token mismatch`);
}

const flowSteps = [
  {
    id: 'scan',
    ios: ['device-card-g2_r', 'Backend: renode'],
    android: ['device-card-g2_r', 'Backend: renode'],
  },
  {
    id: 'g2-auth',
    // The raw AUTH and pairAuth writes are checked on the wire; the screen's newest-first log
    // scrolls them away, so these steps check state only, as on Android.
    ios: ['state-g2-auth', 'G2 auth: authenticated'],
    android: ['state-g2-auth', 'G2 auth: authenticated'],
  },
  {
    id: 'g2-left',
    ios: ['state-g2-l', 'G2 left: ready'],
    android: ['state-g2-l', 'G2 left: ready'],
  },
  {
    id: 'r1-paired',
    ios: ['state-r1-pair', 'R1 pair: paired', 'R1 time sync: synced'],
    android: ['state-r1-pair', 'R1 pair: paired', 'R1 time sync: synced'],
  },
  {
    id: 'g2-time',
    ios: ['state-g2-time', 'G2 time sync: synced', 'G2_TIME_SYNC_RX'],
    android: ['state-g2-time', 'G2 time sync: synced', 'G2_TIME_SYNC_RX'],
  },
  {
    id: 'g2-settings',
    ios: ['state-g2-settings', 'Brightness: 80', 'Silent: on', 'Wear: off', 'G2_SETTING_INFO_RX'],
    android: ['state-g2-settings', 'Brightness: 80', 'Silent: on', 'Wear: off', 'G2_SETTING_INFO_RX'],
  },
  {
    id: 'r1-sync',
    ios: ['state-r1-time', 'R1 time sync: synced', 'R1_TIME_SYNC_RX'],
    android: ['state-r1-time', 'R1 time sync: synced', 'Last log: R1_'],
  },
];

function validateEmulatorSummaryFile(outDir) {
  const summaryPath = join(outDir, 'emulator-evidence-summary.json');
  assertFile(summaryPath, 'emulator evidence summary');
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  assert(
    summary.backend === 'renode' && summary.executesFirmware === true,
    `emulator summary must be renode/true (got ${summary.backend}/${String(summary.executesFirmware)})`,
  );
  assert(summary.g2AuthWrites >= 1, 'emulator evidence missing G2 AUTH writes');
  assert(summary.g2PipeRoleWrites >= 1, 'emulator evidence missing G2 pipe role writes');
  assert(summary.g2TimeSyncWrites >= 1, 'emulator evidence missing G2 time sync writes');
  assert(summary.g2BrightnessWrites >= 1, 'emulator evidence missing G2 brightness write');
  assert(summary.g2SilentModeWrites >= 1, 'emulator evidence missing G2 silent mode write');
  assert(summary.g2WearDetectionWrites >= 1, 'emulator evidence missing G2 wear detection write');
  assert(summary.r1PairAuthWrites >= 1, 'emulator evidence missing R1 pairAuth write');
  assert(summary.r1TimeSyncWrites >= 1, 'emulator evidence missing R1 time sync write');
  assert(summary.g2AuthReplies >= 1, 'emulator evidence missing the firmware AUTH reply');
  assert(summary.g2SettingReplies >= 1, 'emulator evidence missing the firmware G2 setting reply');
  assert(summary.r1Replies >= 1, 'emulator evidence missing the firmware R1 replies');
  return summary;
}

function assertFile(path, label) {
  assert(existsSync(path), `missing ${label}: ${path}`);
  assert(statSync(path).size > 0, `empty ${label}: ${path}`);
}

function validatePng(path, label) {
  assertFile(path, label);
  const bytes = readFileSync(path);
  assert(bytes.subarray(0, 8).equals(pngSignature), `${label} is not a PNG: ${path}`);
  assert(bytes.length > 1000, `${label} is unexpectedly small: ${path}`);
}

function validateTabEvidence(manifest, attachmentsDir, platformLabel, requireTree) {
  const attachments = manifest.flatMap((entry) =>
    Array.isArray(entry.attachments) ? entry.attachments : [],
  );
  for (const tab of tabs) {
    const screenshot = attachments.find((attachment) =>
      String(attachment.suggestedHumanReadableName ?? '').startsWith(
        `${platformLabel}-${tab.id}-screenshot`,
      ),
    );
    assert(screenshot?.exportedFileName, `${platformLabel}: missing ${tab.id} screenshot attachment`);
    validatePng(
      join(attachmentsDir, screenshot.exportedFileName),
      `${platformLabel} ${tab.id} screenshot`,
    );
    if (requireTree) {
      const tree = attachments.find((attachment) =>
        String(attachment.suggestedHumanReadableName ?? '').startsWith(
          `${platformLabel}-${tab.id}-tree`,
        ),
      );
      assert(tree?.exportedFileName, `${platformLabel}: missing ${tab.id} tree attachment`);
      const treePath = join(attachmentsDir, tree.exportedFileName);
      assertFile(treePath, `${platformLabel} ${tab.id} tree`);
      const treeText = readFileSync(treePath, 'utf8');
      assert(
        treeText.includes(`screen-title-${tab.id}`) || treeText.includes(tab.title),
        `${platformLabel} ${tab.id} tree does not mention ${tab.title}`,
      );
    }
  }
}

function validateIosEvidence(outDir) {
  const summaryPath = join(outDir, 'xcresult-summary.json');
  assertFile(summaryPath, 'xcresult summary');
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  const attachmentsDir = join(outDir, 'attachments');
  const manifestPath = join(attachmentsDir, 'manifest.json');
  assertFile(manifestPath, 'xcresult attachment manifest');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  validateTabEvidence(manifest, attachmentsDir, 'ios', true);
  const infoTree = manifest
    .flatMap((entry) => (Array.isArray(entry.attachments) ? entry.attachments : []))
    .find((attachment) =>
      String(attachment.suggestedHumanReadableName ?? '').startsWith('ios-info-tree'),
    );
  assert(infoTree?.exportedFileName, 'ios: missing Info tree attachment');
  const infoTreeText = readFileSync(join(attachmentsDir, infoTree.exportedFileName), 'utf8');
  assert(infoTreeText.includes('info-firmware-note'), 'iOS Info tree missing firmware note identifier');

  const allAttachments = manifest.flatMap((entry) =>
    Array.isArray(entry.attachments) ? entry.attachments : [],
  );
  for (const step of flowSteps) {
    const screenshot = allAttachments.find((attachment) =>
      String(attachment.suggestedHumanReadableName ?? '').startsWith(`ios-step-${step.id}-screenshot`),
    );
    assert(screenshot?.exportedFileName, `ios: missing ${step.id} screenshot attachment`);
    validatePng(
      join(attachmentsDir, screenshot.exportedFileName),
      `ios ${step.id} screenshot`,
    );
    const tree = allAttachments.find((attachment) =>
      String(attachment.suggestedHumanReadableName ?? '').startsWith(`ios-step-${step.id}-tree`),
    );
    assert(tree?.exportedFileName, `ios: missing ${step.id} tree attachment`);
    const treePath = join(attachmentsDir, tree.exportedFileName);
    assertFile(treePath, `ios ${step.id} tree`);
    const treeText = readFileSync(treePath, 'utf8');
    for (const fragment of step.ios) {
      assert(
        treeText.includes(fragment),
        `ios ${step.id} tree missing "${fragment}"`,
      );
    }
  }
  const uiLogText = readFileSync(join(outDir, 'xcodebuild-ui.log'), 'utf8');
  for (const step of flowSteps) {
    assert(uiLogText.includes(`[flow] step-${step.id}`), `ios UI log missing flow step ${step.id}`);
  }
  assertFile(join(outDir, 'device.log'), 'iOS device log');
  validateEmulatorSummaryFile(outDir);
  return summary;
}

/**
 * Prebuilds and builds the Release simulator app with the emulator config embedded. The caller
 * holds the build lock (`lockBuildTree`): the prebuild rewrites the shared `ios/` tree.
 */
export function buildIosRelease(outDir, emulatorEnv) {
  prebuild('ios', outDir, emulatorEnv);

  const iosDir = join(appRoot, 'ios');
  const workspaceName = readdirSync(iosDir).find((name) => name.endsWith('.xcworkspace'));
  const projectName = readdirSync(iosDir).find((name) => name.endsWith('.xcodeproj'));
  assert(workspaceName, 'iOS workspace was not generated by expo prebuild');
  assert(projectName, 'iOS project was not generated by expo prebuild');
  const scheme = projectName.replace(/\.xcodeproj$/, '');

  const derivedData = join(outDir, 'DerivedData');
  log(`ios: xcodebuild Release (${scheme})`);
  run(
    'xcodebuild',
    [
      '-workspace',
      join(iosDir, workspaceName),
      '-scheme',
      scheme,
      '-configuration',
      'Release',
      '-sdk',
      'iphonesimulator',
      '-destination',
      `platform=iOS Simulator,id=${iosSimUdid}`,
      '-derivedDataPath',
      derivedData,
      'CODE_SIGNING_ALLOWED=NO',
      'build',
    ],
    { logFile: join(outDir, 'xcodebuild-release.log'), env: emulatorEnv },
  );

  const productsDir = join(derivedData, 'Build/Products/Release-iphonesimulator');
  const appName = readdirSync(productsDir).find((name) => name.endsWith('.app'));
  assert(appName, 'Release app bundle was not produced');
  const appPath = join(productsDir, appName);
  return { iosDir, appPath };
}

async function runIos(plantFailure) {
  const deviceLock = claimDevice('ios', iosSimUdid);
  try {
    await runIosOn(plantFailure);
  } finally {
    deviceLock.release();
  }
}

async function runIosOn(plantFailure) {
  const outDir = prepareOutDir('ios', plantFailure);
  log(`ios: evidence directory ${outDir}`);
  const { fixture, emulatorEnv } = await startFixture(outDir, null);
  log(`ios: emulator bridge ${fixture.url} backend=${fixture.backend} executesFirmware=${fixture.executesFirmware}`);
  let fixtureStopped = false;
  try {
    // Everything read from the shared ios/ tree is read under the lock; the app is in this run's DerivedData.
    const lock = lockBuildTree('ios', appRoot);
    let appPath;
    let podfileLock;
    try {
      const built = buildIosRelease(outDir, emulatorEnv);
      appPath = built.appPath;
      podfileLock = readFileSync(join(built.iosDir, 'Podfile.lock'), 'utf8');
    } finally {
      lock.release();
    }
    const infoPlistPath = join(appPath, 'Info.plist');
    assertFile(infoPlistPath, 'built Info.plist');
    const plistResult = run('plutil', ['-convert', 'json', '-o', '-', infoPlistPath]);
    writeFileSync(join(outDir, 'info-plist.json'), `${plistResult.stdout}\n`);
    const info = JSON.parse(plistResult.stdout);
    assert(
      info.CFBundleIdentifier === bundleIdentifier,
      `unexpected iOS bundle id: ${info.CFBundleIdentifier}`,
    );
    assert(
      typeof info.NSBluetoothAlwaysUsageDescription === 'string' &&
        info.NSBluetoothAlwaysUsageDescription.length > 0,
      'iOS build missing react-native-ble-plx Bluetooth usage description',
    );
    assert(
      typeof info.NSAppTransportSecurity?.NSAllowsLocalNetworking === 'boolean' &&
        info.NSAppTransportSecurity.NSAllowsLocalNetworking === true,
      'iOS build missing config-driven ATS local networking exception',
    );
    assert(
      info.UIUserInterfaceStyle === 'Dark',
      `iOS build UIUserInterfaceStyle must be Dark (got ${info.UIUserInterfaceStyle})`,
    );

    const jsBundles = readdirSync(appPath).filter((name) => name.endsWith('.jsbundle'));
    assert(jsBundles.length > 0, 'iOS Release app is missing an embedded JS bundle');
    const jsBundlePath = join(appPath, jsBundles[0]);
    assert(
      statSync(jsBundlePath).size > 1000,
      `iOS embedded JS bundle is unexpectedly small: ${jsBundlePath}`,
    );
    const embeddedConfigPath = findFileRecursive(appPath, 'app.config');
    assert(embeddedConfigPath, 'iOS app bundle is missing embedded expo app.config');
    const embeddedConfig = JSON.parse(readFileSync(embeddedConfigPath, 'utf8'));
    assertEmbeddedEmulatorConfig(embeddedConfig, fixture, 'iOS');
    writeFileSync(
      join(outDir, 'artifact.json'),
      `${JSON.stringify(
        {
          app: appPath,
          bundleId: info.CFBundleIdentifier,
          executable: info.CFBundleExecutable,
          embeddedJsBundle: jsBundlePath,
          embeddedJsBundleBytes: statSync(jsBundlePath).size,
          embeddedExpoConfig: embeddedConfigPath,
          emulatorConfigEmbedded: true,
        },
        null,
        2,
      )}\n`,
    );

    assert(
      podfileLock.includes('react-native-ble-plx (3.5.1)'),
      'iOS Podfile.lock missing react-native-ble-plx 3.5.1',
    );
    assert(
      podfileLock.includes(`EvenLc3 (${lc3Version})`),
      'iOS Podfile.lock missing the workspace EvenLc3 version',
    );
    const appExecutable = join(appPath, info.CFBundleExecutable);
    assertFile(appExecutable, 'iOS app executable');
    const appSymbols = run('strings', [appExecutable], { allowFailure: true }).stdout;
    assert(
      appSymbols.includes('EvenLc3Module'),
      'iOS Release app missing EvenLc3Module (module not linked)',
    );
    assert(
      appSymbols.includes('even_lc3_decode_packet'),
      'iOS Release app missing liblc3 decode symbols',
    );

    log(`ios: install and launch ${bundleIdentifier}`);
    run('xcrun', ['simctl', 'install', iosSimUdid, appPath], {
      logFile: join(outDir, 'simctl-install.log'),
    });
    run('xcrun', ['simctl', 'launch', iosSimUdid, bundleIdentifier], {
      logFile: join(outDir, 'simctl-launch.log'),
    });

    const xcodegenDir = join(outDir, 'xcodegen');
    mkdirSync(xcodegenDir, { recursive: true });
    log('ios: xcodegen UI test project');
    run(
      'xcodegen',
      [
        'generate',
        '--spec',
        join(appRoot, 'e2e/ios/project.yml'),
        '--project',
        xcodegenDir,
        '--quiet',
      ],
      { logFile: join(outDir, 'xcodegen.log') },
    );

    const resultBundle = join(outDir, 'results.xcresult');
    const uiArgs = [
      'test',
      '-project',
      join(xcodegenDir, 'ExampleShellE2E.xcodeproj'),
      '-scheme',
      'ExampleShellE2E',
      '-destination',
      `platform=iOS Simulator,id=${iosSimUdid}`,
      '-derivedDataPath',
      join(outDir, 'UITestDerivedData'),
      '-resultBundlePath',
      resultBundle,
      '-only-testing:ExampleShellUITests/ExampleShellUITests/testVisitsAllEightTabs',
      'CODE_SIGNING_ALLOWED=NO',
    ];
    if (plantFailure) {
      uiArgs.push('SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) PLANT_FAILURE');
    }
    log(`ios: xcodebuild UI test${plantFailure ? ' (PLANT_FAILURE=1)' : ''}`);
    const testResult = run('xcodebuild', uiArgs, {
      logFile: join(outDir, 'xcodebuild-ui.log'),
      allowFailure: true,
    });
    assert(existsSync(resultBundle), 'xcodebuild test did not produce results.xcresult');

    const summaryResult = run('xcrun', [
      'xcresulttool',
      'get',
      'test-results',
      'summary',
      '--path',
      resultBundle,
    ]);
    writeFileSync(join(outDir, 'xcresult-summary.json'), `${summaryResult.stdout}\n`);

    const attachmentsDir = join(outDir, 'attachments');
    mkdirSync(attachmentsDir, { recursive: true });
    run(
      'xcrun',
      [
        'xcresulttool',
        'export',
        'attachments',
        '--path',
        resultBundle,
        '--output-path',
        attachmentsDir,
      ],
      { logFile: join(outDir, 'xcresult-export.log') },
    );

    const deviceLog = run(
      'xcrun',
      [
        'simctl',
        'spawn',
        iosSimUdid,
        'log',
        'show',
        '--style',
        'compact',
        '--last',
        '5m',
        '--predicate',
        `process == "${info.CFBundleExecutable}"`,
      ],
      { allowFailure: true },
    );
    writeFileSync(join(outDir, 'device.log'), combinedOutput(deviceLog));

    await stopFixtureAndVerify(fixture, outDir);
    fixtureStopped = true;

    const summary = validateIosEvidence(outDir);
    const uiLog = readFileSync(join(outDir, 'xcodebuild-ui.log'), 'utf8');

    if (plantFailure) {
      assert(testResult.status !== 0, 'PLANT_FAILURE=1 control unexpectedly passed on iOS');
      assert(
        summary.failedTests >= 1 || summary.result !== 'Passed',
        'iOS planted failure did not fail xcresult',
      );
      assert(
        uiLog.includes('PLANT_FAILURE control'),
        'iOS planted failure was not the PLANT_FAILURE control assertion',
      );
      log(`ios: PLANT_FAILURE control failed as expected (xcodebuild exit ${testResult.status})`);
      return;
    }

    assert(testResult.status === 0, 'iOS UI test failed');
    assert(summary.result === 'Passed', `iOS xcresult result is ${summary.result}`);
    assert(summary.passedTests === 1, `iOS passed test count is ${summary.passedTests}`);
    assert(summary.failedTests === 0, `iOS failed test count is ${summary.failedTests}`);
    log('ios: PASS');
  } finally {
    if (!fixtureStopped) await fixture.stop();
  }
}

function validateAndroidEvidence(deviceDir) {
  const summaryPath = join(deviceDir, 'summary.json');
  assertFile(summaryPath, 'Android smoke summary');
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
  assert(summary.package === bundleIdentifier, `unexpected Android package: ${summary.package}`);
  assert(summary.firmwareNoteFound === true, 'Android smoke did not confirm firmware note');
  assert(Array.isArray(summary.tabs), 'Android smoke tab list is missing');
  assert(summary.tabs.length === tabs.length, `Android visited ${summary.tabs.length} tabs`);
  tabs.forEach((tab, index) => {
    assert(summary.tabs[index]?.id === tab.id, `Android tab order mismatch at ${tab.id}`);
    const xmlPath = join(deviceDir, `${tab.id}.xml`);
    const pngPath = join(deviceDir, `${tab.id}.png`);
    assertFile(xmlPath, `Android ${tab.id} UI tree`);
    const xml = readFileSync(xmlPath, 'utf8');
    assert(xml.includes('<hierarchy'), `Android ${tab.id} XML is not a uiautomator hierarchy`);
    const hasHeader =
      xml.includes(`resource-id="screen-title-${tab.id}"`) ||
      xml.includes(`content-desc="${tab.title}"`);
    assert(hasHeader, `Android ${tab.id} XML missing screen title ${tab.title}`);
    validatePng(pngPath, `Android ${tab.id} screenshot`);
  });
  const infoXml = readFileSync(join(deviceDir, 'info.xml'), 'utf8');
  assert(infoXml.includes('Firmware is not bundled in this app.'), 'Android Info XML missing firmware text');
  assert(Array.isArray(summary.steps), 'Android smoke step list is missing');
  for (const step of flowSteps) {
    const recorded = summary.steps.find((entry) => entry.id === step.id);
    assert(recorded !== undefined, `Android smoke missing flow step ${step.id}`);
    const stepXmlPath = join(deviceDir, `step-${step.id}.xml`);
    const stepPngPath = join(deviceDir, `step-${step.id}.png`);
    assertFile(stepXmlPath, `Android step ${step.id} XML`);
    const stepXml = readFileSync(stepXmlPath, 'utf8');
    assert(stepXml.includes('<hierarchy'), `Android step ${step.id} XML is not a uiautomator hierarchy`);
    for (const fragment of step.android) {
      assert(stepXml.includes(fragment), `Android step ${step.id} XML missing "${fragment}"`);
    }
    validatePng(stepPngPath, `Android step ${step.id} screenshot`);
  }
  const flowLogPath = join(deviceDir, 'flow.log');
  assertFile(flowLogPath, 'Android flow log');
  const flowLog = readFileSync(flowLogPath, 'utf8');
  for (const step of flowSteps) {
    assert(flowLog.includes(`[flow] step-${step.id}`), `Android flow log missing step ${step.id}`);
  }
  assertFile(join(deviceDir, 'device.log'), 'Android device log');
  validateEmulatorSummaryFile(join(deviceDir, '..'));
  return summary;
}

/**
 * Prebuilds and assembles the Release APK with the emulator config embedded. The caller holds the
 * build lock (`lockBuildTree`): the prebuild rewrites the shared `android/` tree.
 */
export function buildAndroidRelease(outDir, emulatorEnv) {
  prebuild('android', outDir, emulatorEnv);

  const androidDir = join(appRoot, 'android');
  const gradleArgs = ['assembleRelease', '--console=plain'];
  if (process.env.ANDROID_NDK_VERSION) {
    gradleArgs.push(`-PndkVersion=${process.env.ANDROID_NDK_VERSION}`);
    log(`android: gradle NDK override ${process.env.ANDROID_NDK_VERSION}`);
  } else {
    log('android: gradle using stock React Native NDK');
  }
  log('android: gradle assembleRelease');
  run('./gradlew', gradleArgs, {
    cwd: androidDir,
    logFile: join(outDir, 'gradle.log'),
    env: emulatorEnv,
  });
  const apkPath = join(androidDir, 'app/build/outputs/apk/release/app-release.apk');
  assertFile(apkPath, 'Android release APK');
  return { androidDir, apkPath };
}

async function runAndroid(plantFailure) {
  const deviceLock = claimDevice('android', androidSerial);
  try {
    await runAndroidOn(plantFailure);
  } finally {
    deviceLock.release();
  }
}

async function runAndroidOn(plantFailure) {
  const outDir = prepareOutDir('android', plantFailure);
  log(`android: evidence directory ${outDir}`);
  const { fixture, emulatorEnv } = await startFixture(outDir, androidSerial);
  log(`android: emulator bridge ${fixture.url} backend=${fixture.backend} executesFirmware=${fixture.executesFirmware} (adb reverse tcp:${fixture.port})`);
  let fixtureStopped = false;
  try {
    // Everything read from the shared android/ tree is read under the lock; the APK is copied out of it.
    const lock = lockBuildTree('android', appRoot);
    let apkPath;
    let manifest;
    let appGradle;
    try {
      const built = buildAndroidRelease(outDir, emulatorEnv);
      apkPath = join(outDir, 'app-release.apk');
      copyFileSync(built.apkPath, apkPath);
      manifest = readFileSync(join(built.androidDir, 'app/src/main/AndroidManifest.xml'), 'utf8');
      appGradle = readFileSync(join(built.androidDir, 'app/build.gradle'), 'utf8');
    } finally {
      lock.release();
    }
    assert(
      manifest.includes('android.permission.BLUETOOTH_SCAN'),
      'Android manifest missing BLUETOOTH_SCAN from ble-plx plugin',
    );
    assert(
      manifest.includes('android.permission.BLUETOOTH_CONNECT'),
      'Android manifest missing BLUETOOTH_CONNECT from ble-plx plugin',
    );
    assert(
      manifest.includes('android:usesCleartextTraffic="true"'),
      'Android manifest missing config-driven cleartext exception',
    );
    assert(
      appGradle.includes(bundleIdentifier),
      'Android applicationId does not match com.oddrealities.example',
    );

    const list = run('unzip', ['-Z1', apkPath]).stdout.split(/\r?\n/).filter(Boolean);
    assert(list.includes('assets/index.android.bundle'), 'APK missing embedded JS bundle');
    assert(
      list.some((entry) => /^lib\/[^/]+\/libreactnative\.so$/.test(entry)),
      'APK missing React Native native library',
    );
    const embeddedBundle = spawnSync('unzip', ['-p', apkPath, 'assets/index.android.bundle'], {
      maxBuffer: 128 * 1024 * 1024,
    }).stdout;
    assert(
      Buffer.isBuffer(embeddedBundle) && embeddedBundle.length > 1000,
      'APK embedded JS bundle is unexpectedly small',
    );
    const configEntry = list.find((entry) => /^(?:.*\/)?app\.config$/.test(entry));
    assert(configEntry, 'APK missing embedded expo app.config asset');
    const embeddedConfigResult = spawnSync('unzip', ['-p', apkPath, configEntry], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    assert(embeddedConfigResult.status === 0, `could not extract ${configEntry} from APK`);
    const embeddedConfig = JSON.parse(embeddedConfigResult.stdout);
    assertEmbeddedEmulatorConfig(embeddedConfig, fixture, 'Android');
    const dexEntries = list.filter((entry) => /^classes\d*\.dex$/.test(entry));
    const hasBleClasses = dexEntries.some((entry) => {
      const dex = spawnSync('unzip', ['-p', apkPath, entry], { maxBuffer: 128 * 1024 * 1024 }).stdout;
      return Buffer.isBuffer(dex) && dex.includes(Buffer.from('Lcom/bleplx/BlePlxModule;'));
    });
    assert(hasBleClasses, 'APK dex missing react-native-ble-plx native classes');
    const hasLc3Library = list.some((entry) => /^lib\/[^/]+\/libeven_lc3\.so$/.test(entry));
    assert(hasLc3Library, 'APK missing libeven_lc3.so from EvenLc3 module');
    const hasLc3Classes = dexEntries.some((entry) => {
      const dex = spawnSync('unzip', ['-p', apkPath, entry], { maxBuffer: 128 * 1024 * 1024 }).stdout;
      return Buffer.isBuffer(dex) && dex.includes(Buffer.from('Lexpo/modules/evenlc3/EvenLc3Native;'));
    });
    assert(hasLc3Classes, 'APK dex missing EvenLc3 JNI bridge class');
    writeFileSync(
      join(outDir, 'artifact.json'),
      `${JSON.stringify(
        {
          apk: apkPath,
          applicationId: bundleIdentifier,
          embeddedJsBundleBytes: embeddedBundle.length,
          embeddedExpoConfig: configEntry,
          emulatorConfigEmbedded: true,
          blePlxClasses: true,
          evenLc3Library: true,
          evenLc3BridgeClass: true,
        },
        null,
        2,
      )}\n`,
    );

    const deviceDir = join(outDir, 'device');
    log('android: adb release smoke');
    const smoke = run(
      'python3',
      [
        join(appRoot, 'e2e/android/smoke.py'),
        '--apk',
        apkPath,
        '--evidence-dir',
        deviceDir,
        '--serial',
        androidSerial,
      ],
      {
        logFile: join(outDir, 'smoke.log'),
        allowFailure: true,
        env: { PLANT_FAILURE: plantFailure ? '1' : '0', MATRIX_RUN_ID: runId },
      },
    );
    const smokeOutput = combinedOutput(smoke);
    await stopFixtureAndVerify(fixture, outDir);
    fixtureStopped = true;
    const summary = validateAndroidEvidence(deviceDir);

    if (plantFailure) {
      assert(smoke.status !== 0, 'PLANT_FAILURE=1 control unexpectedly passed on Android');
      assert(
        smokeOutput.includes('PLANT_FAILURE') || summary.plantFailure === true,
        'Android planted failure was not the PLANT_FAILURE control assertion',
      );
      assert(
        readFileSync(join(outDir, 'smoke.log'), 'utf8').includes('PLANT_FAILURE control'),
        'Android smoke log does not show the PLANT_FAILURE control assertion',
      );
      log(`android: PLANT_FAILURE control failed as expected (smoke exit ${smoke.status})`);
      return;
    }

    assert(smoke.status === 0, 'Android UI smoke failed');
    assert(smokeOutput.includes('PASS: visited 8 tabs'), 'Android smoke did not report PASS');
    log('android: PASS');
  } finally {
    if (!fixtureStopped) await fixture.stop();
  }
}

async function main() {
  const platform = process.argv[2] ?? 'all';
  const extraFlags = process.argv.slice(3);
  const plantFailure =
    process.env.PLANT_FAILURE === '1' || extraFlags.includes('--plant-failure');
  if (!['ios', 'android', 'all'].includes(platform)) {
    throw new Error('usage: native-evidence.mjs <ios|android|all> [--plant-failure]');
  }
  const platforms = platform === 'all' ? ['ios', 'android'] : [platform];
  if (plantFailure) {
    log(`PLANT_FAILURE=1 control active for: ${platforms.join(', ')}`);
  }
  for (const target of platforms) {
    if (target === 'ios') await runIos(plantFailure);
    else await runAndroid(plantFailure);
  }
  if (plantFailure) {
    log(
      `PLANT_FAILURE control observed on ${platforms.join(' and ')}; returning nonzero as required`,
    );
    process.exit(1);
  }
  log(`PASS: native evidence complete for ${platforms.join(' and ')}`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[native-evidence] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
