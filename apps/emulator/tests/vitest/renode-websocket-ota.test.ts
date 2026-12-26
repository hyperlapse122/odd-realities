import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DeviceKind, DevCfgCmd, DevCfgProto } from '../../../../packages/protocol/src/g2/g2-proto.ts';
import { G2FrameCodec } from '../../../../packages/protocol/src/g2/frame.ts';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';
import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import { EmulatorGattTransport } from '../../../example-react-native/src/transport/emulator-gatt-transport.ts';
import { deviceClock } from '@hyperlapse122/odd-realities-react-native/session';
import { EvenOta } from '@hyperlapse122/odd-realities-protocol';
import { DEFAULT_FIRMWARE_PINS } from '../../../example-react-native/src/features/health/firmware/verify.ts';
import { G2OtaTransfer } from '../../../example-react-native/src/features/health/firmware/g2-ota.ts';
import { FirmwareProvisioner } from '../../../example-react-native/src/features/health/firmware/cache.ts';
import { startEmulatorBridgeFixture } from '../../../example-react-native/scripts/emulator-bridge-fixture.mjs';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const lenses = [
  { side: 'RIGHT', role: 'g2_r', folder: 'g2' },
  { side: 'LEFT', role: 'g2_l', folder: 'g2/left' },
] as const;

const targetVersion = process.env.EVEN_TEST_G2_TARGET ?? EvenOta.PREVIOUS.VERSION;
if (targetVersion !== EvenOta.VERSION && targetVersion !== EvenOta.PREVIOUS.VERSION) {
  throw new Error('Unsupported EVEN_TEST_G2_TARGET');
}
const latest = targetVersion === EvenOta.VERSION;
const pin = latest ? EvenOta : EvenOta.PREVIOUS;
const selected = lenses.filter(({ side }) => !process.env.EVEN_TEST_LENS || process.env.EVEN_TEST_LENS === side);
if (!selected.length) throw new Error('EVEN_TEST_LENS must be LEFT or RIGHT');

it.skipIf(process.env.EVEN_REQUIRE_RENODE !== '1').each(selected)(
  'installs the official G2 update on $side over WebSocket',
  async ({ side, role, folder }) => {
    const cache = process.env.EVEN_FIRMWARE_CACHE ?? join(homedir(), '.cache/odd-realities/firmware');
    const source = join(cache, latest ? 'g2/2.5.0.14/bundle.bin' : 'g2/2.4.1.4/bundle.bin');
    expect(createHash('sha256').update(await readFile(source)).digest('hex'))
      .toBe(latest ? EvenOta.PREVIOUS.BUNDLE_SHA256 : '1706cf2fecf787a101a97e0abeb7646b55a5964cbcf1cb1c2015564d48bbe306');
    const bundle = join(cache, 'g2', targetVersion, 'bundle.bin');
    const target = new Uint8Array(await readFile(bundle));
    const dir = await mkdtemp(join(tmpdir(), 'even-ws-ota-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const bridge = await startEmulatorBridgeFixture({
      evidenceEndpointsOnly: true,
      startupTimeoutMs: 1_800_000,
      env: {
        EVEN_G2_BUNDLE: source,
        EVEN_G2_DUAL_FIRMWARE: '1',
        EVEN_G2_OTA_REBOOT: '1',
        EVEN_G2_CAPTURE_INSTALL: '1',
        EVEN_G2_START_UI: '0',
        EVEN_EMULATOR_STORAGE: dir,
      },
    });
    cleanups.push(() => bridge.stop());
    expect(bridge.executesFirmware).toBe(true);
    const transport = new EmulatorGattTransport({ url: bridge.url, token: bridge.token, clock: deviceClock });
    cleanups.push(() => transport.close());
    const devices = new Map<string, ScannedDevice>();
    const scan = new AbortController();
    for await (const found of transport.scan(scan.signal)) {
      devices.set(found.role, found);
      if (devices.has('g2_l') && devices.has('g2_r')) scan.abort();
    }
    const pins = {
      ...DEFAULT_FIRMWARE_PINS,
      g2: {
        version: pin.VERSION,
        bundleSha256: pin.BUNDLE_SHA256,
        mainSha256: pin.MAIN_SHA256,
        mainSize: pin.MAIN_SIZE,
        requireSixComponents: true,
      },
    };
    const provisioner = new FirmwareProvisioner({ pins, cache: {
      async readG2Bundle() { return { status: 'hit', value: target }; },
      async readR1Package() { return { status: 'miss' }; },
    } });
    const right = devices.get('g2_r');
    const device = devices.get(role);
    if (!right || !device) throw new Error('Missing G2 scan result');
    const phone = await transport.connect(right, new AbortController().signal);
    if (!phone.ok) throw new Error(phone.error.message);
    const auth = DevCfgProto.packageWith(DevCfgCmd.AUTH, 101, DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID));
    expect((await phone.value.requestMtu(247)).ok).toBe(true);
    expect((await phone.value.subscribe(GATT_UUIDS.G2_CONTROL_NOTIFY)).ok).toBe(true);
    for (const frame of G2FrameCodec.encode(0x80, auth, 0, true, 1, 2, 247)) {
      expect((await phone.value.write(GATT_UUIDS.G2_CONTROL_WRITE, frame, false)).ok).toBe(true);
    }
    await phone.value.disconnect();
    const transfer = new G2OtaTransfer({
      transport,
      provisioner,
      onLog: event => console.log(side, event.label, event.summary),
      onState: state => {
        if (state.blockIndex % 100 === 0) console.log(side, state.label);
      },
      timing: {
        settleMs: 0, heartbeatIntervalMs: 10_000, beginTimeoutMs: 30_000,
        controlTimeoutMs: 30_000, blockTimeoutMs: 30_000, ackTimeoutMs: 30_000,
        rebootWaitMs: 1_000, nakRetryDelayMs: 100,
      },
    });
    const capture = join(dir, folder);
    const uart = join(capture, 'uart1.txt');
    const offset = (await stat(uart)).size;
    await transfer.start(side, device);
    if (transfer.currentState.status !== 'completed') throw new Error(JSON.stringify(transfer.currentState));
    await expect.poll(async () => (await readFile(uart)).subarray(offset).toString(), { timeout: 180_000 })
      .toContain('software version: V' + targetVersion);
    await expect.poll(async () => (await stat(join(capture, 'ota-mram.bin')).catch(() => null))?.size,
      { timeout: 60_000 }).toBe(0x400000);
    execFileSync('uv', ['run', 'scripts/verify-g2-storage.py', bundle, capture, '--installed'], { stdio: 'inherit' });
    const reconnect = await transport.connectFirmware(device, 'g2_ota', new AbortController().signal);
    expect(reconnect.ok).toBe(true);
    if (reconnect.ok) await reconnect.value.disconnect();
  },
  7_200_000,
);
