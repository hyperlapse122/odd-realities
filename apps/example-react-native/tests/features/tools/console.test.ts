import { describe, expect, it } from 'vitest';
import {
  DevCfgCmd,
  DevCfgProto,
  EvenHubCmd,
  EvenHubImage,
  EvenHubProto,
  G2Sid,
  RingProtocol,
  type PageImage,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import { IOS_CAPABILITIES, EMULATOR_CAPABILITIES } from '../../session/fake-transport';
import {
  bytesEqual,
  createHarness,
  encodedG2Payloads,
  FIXED_EPOCH_MS,
} from './harness';
import { holdEveryMagic } from '../../session/magic-fixtures';

function pageImagesFor(tiles: ReturnType<typeof EvenHubImage.argbToPageTiles>): PageImage[] {
  return tiles.map((tile, index) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.height,
    id: 10 + index,
    name: `img${index}`,
  }));
}

describe('console raw frame sending', () => {
  it('validates strict even-length hex and sends real bytes to G2 or R1', async () => {
    const harness = createHarness();
    try {
      const { actions } = harness.feature;
      for (const invalid of ['', 'abc', 'zz', '0x12', '12 3']) {
        await actions.g2SendRaw(invalid);
        expect(harness.state().rawConsole.lastInputError).toBeTruthy();
        expect(harness.state().rawConsole.status).toBeNull();
        expect(harness.state().feedback).toMatchObject({ area: 'console', ok: false });
      }
      expect(harness.g2Connection.writes).toHaveLength(0);
      expect(harness.r1Connection.writes).toHaveLength(0);

      await actions.g2SendRaw(' AA 21\n01 80 ');
      expect(harness.g2Connection.writes).toHaveLength(1);
      const g2Write = harness.g2Connection.writes[0];
      expect(g2Write?.characteristic.toLowerCase()).toBe(GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase());
      expect(Array.from(g2Write?.data ?? [])).toEqual([0xaa, 0x21, 0x01, 0x80]);
      expect(harness.state().rawConsole).toEqual({
        lastInputError: null,
        lastTxKind: 'g2',
        lastTxBytes: 4,
        status: 'Sent 4B raw to G2',
      });
      expect(harness.state().feedback).toMatchObject({ area: 'console', ok: true });

      await actions.ringSendRaw('00 11 22 33 44');
      expect(harness.r1Connection.writes).toHaveLength(1);
      const r1Write = harness.r1Connection.writes[0];
      expect(r1Write?.characteristic.toLowerCase()).toBe(GATT_UUIDS.R1_MAIN_WRITE.toLowerCase());
      expect(Array.from(r1Write?.data ?? [])).toEqual([0x00, 0x11, 0x22, 0x33, 0x44]);
      expect(harness.state().rawConsole).toEqual({
        lastInputError: null,
        lastTxKind: 'r1',
        lastTxBytes: 5,
        status: 'Sent 5B raw to R1',
      });

      await actions.ringSendRaw('123');
      expect(harness.state().rawConsole.lastInputError).toBeTruthy();
      expect(harness.state().rawConsole.status).toBeNull();
      expect(harness.r1Connection.writes).toHaveLength(1);
    } finally {
      await harness.dispose();
    }
  });

  it('reports unavailable G2/R1 instead of substituting mock output', async () => {
    const harness = createHarness();
    try {
      harness.host.apply((current) => ({
        ...current,
        g2: {
          ...current.g2,
          right: { ...current.g2.right, ready: false },
          auth: { status: 'failed', result: 1, error: 'rejected' },
        },
        r1: {
          ...current.r1,
          link: { ...current.r1.link, ready: false },
        },
      }));
      await harness.feature.actions.g2SendRaw('0102');
      expect(harness.g2Connection.writes).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'console', ok: false });
      expect(harness.snapshot().errorState?.code).toBe('g2_not_ready');

      await harness.feature.actions.ringSendRaw('0102');
      expect(harness.r1Connection.writes).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'console', ok: false });
      expect(harness.snapshot().errorState?.code).toBe('r1_not_ready');
    } finally {
      await harness.dispose();
    }
  });
});

describe('EvenHub display and image sample flows', () => {
  it('writes exact create/update/close payloads and tracks page state and errors', async () => {
    const harness = createHarness();
    try {
      const { actions } = harness.feature;
      await actions.g2EvenHubShow('Title', 'Hello\nWorld');
      let payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(1);
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          EvenHubProto.createPage('Title', 'Hello\nWorld', 1),
        ),
      ).toBe(true);
      expect(harness.state().evenHub.pageOpen).toBe(true);
      expect(harness.state().evenHub.lastError).toBeNull();
      expect(harness.state().feedback).toMatchObject({
        area: 'console',
        ok: true,
        message: 'Display shown on G2',
      });

      await actions.g2EvenHubUpdate('Updated body');
      payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(2);
      expect(
        bytesEqual(
          payloads[1] ?? new Uint8Array(),
          EvenHubProto.textUpdate('Updated body', 2),
        ),
      ).toBe(true);

      await actions.g2EvenHubClose();
      payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(3);
      expect(
        bytesEqual(payloads[2] ?? new Uint8Array(), EvenHubProto.shutdown(3, 0)),
      ).toBe(true);
      expect(harness.state().evenHub.pageOpen).toBe(false);

      await actions.g2EvenHubUpdate('Fallback body');
      payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(payloads).toHaveLength(4);
      expect(
        bytesEqual(
          payloads[3] ?? new Uint8Array(),
          EvenHubProto.createPage('Odd Realities', 'Fallback body', 4),
        ),
      ).toBe(true);
      expect(harness.state().evenHub.pageOpen).toBe(true);
      const logs = harness.snapshot().logs.map((entry) => entry.label);
      expect(logs).toContain('G2_EVENHUB_CREATE_TX');
      expect(logs).toContain('G2_EVENHUB_TEXT_TX');
      expect(logs).toContain('G2_EVENHUB_CLOSE_TX');
      expect(logs).toContain('G2_EVENHUB_RX');
    } finally {
      await harness.dispose();
    }
  });

  it('records an EvenHub acknowledgement error from the glasses', async () => {
    const harness = createHarness({ firmware: { evenHubFailField: 4 } });
    try {
      await harness.feature.actions.g2EvenHubShow('Bad', 'Body');
      expect(harness.state().evenHub.lastError).toContain('EvenHub error code 1');
      expect(harness.state().evenHub.lastAckField).toBe(4);
      expect(harness.state().evenHub.lastAckCode).toBe(1);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'G2_EVENHUB_ERROR')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('creates a sample image page with exact containers, streams fragments, and rebuilds it', async () => {
    const harness = createHarness();
    try {
      const { actions } = harness.feature;
      await actions.showSampleImage();
      const state = harness.state().evenHub;
      expect(state.pageOpen).toBe(true);
      expect(state.imageStatus).toBe('Image displayed (4 tiles)');
      expect(state.imageTitle).toBe('Test image');
      expect(state.imageTiles).toBe(4);
      expect(state.imageFragments).toBeGreaterThan(0);
      expect(state.imageBytes).toBeGreaterThan(0);
      expect(state.lastAckField).toBe(6);
      expect(state.lastAckCode).toBe(4);
      const payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      const tiles = EvenHubImage.argbToPageTiles(
        EvenHubImage.samplePixels(576, 256),
        576,
        256,
      );
      expect(
        bytesEqual(
          payloads[0] ?? new Uint8Array(),
          EvenHubProto.createImagePage(
            'Test image',
            pageImagesFor(tiles),
            EvenHubProto.PAGE_WIDGET_ID,
            2,
            1,
          ),
        ),
      ).toBe(true);
      const firstTile = tiles[0];
      if (firstTile === undefined) throw new Error('missing first tile');
      const firstFragment = EvenHubImage.planFragments(
        firstTile.id,
        firstTile.bmp,
        EvenHubImage.MAX_FRAGMENT_SIZE,
      )[0];
      if (firstFragment === undefined) throw new Error('missing first fragment');
      expect(
        bytesEqual(
          payloads[1] ?? new Uint8Array(),
          EvenHubProto.imageRawData(
            2,
            10,
            'img0',
            101,
            firstTile.bmp.length,
            0,
            firstFragment.index,
            firstFragment.data.length,
            firstFragment.data,
          ),
        ),
      ).toBe(true);
      expect(payloads).toHaveLength(1 + state.imageFragments);
      const logs = harness.snapshot().logs.map((entry) => entry.label);
      expect(logs).toContain('EVENHUB_IMAGE_TILE');
      expect(logs).toContain('EVENHUB_IMAGE_DISPLAYED');
      expect(harness.state().feedback).toMatchObject({ area: 'console', ok: true });

      const beforeRebuild = payloads.length;
      await actions.rebuildImage();
      const after = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      const rebuildPayload = after[beforeRebuild];
      const parsedRebuild = EvenHubProto.parse(rebuildPayload ?? new Uint8Array());
      expect(parsedRebuild.cmd).toBe(EvenHubCmd.REBUILD_PAGE);
      expect(harness.state().evenHub.imageStatus).toBe('Rebuild complete');
      expect(harness.snapshot().logs.some((entry) => entry.label === 'EVENHUB_IMAGE_REBUILT')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('reports image rebuild without a page and fragment/timeout failures honestly', async () => {
    const empty = createHarness();
    try {
      await empty.feature.actions.rebuildImage();
      expect(empty.state().feedback).toMatchObject({
        area: 'console',
        ok: false,
        message: 'No image page to rebuild',
      });
      expect(empty.snapshot().logs.some((entry) => entry.label === 'EVENHUB_REBUILD_SKIPPED')).toBe(true);
      expect(encodedG2Payloads(empty.g2Connection, G2Sid.UI_EVENHUB)).toHaveLength(0);
    } finally {
      await empty.dispose();
    }

    const fragmentFail = createHarness({ firmware: { evenHubFailField: 6 } });
    try {
      await fragmentFail.feature.actions.showSampleImage();
      expect(fragmentFail.state().evenHub.imageStatus).toBe(
        'Image send failed (container=10 frag=0)',
      );
      expect(fragmentFail.state().feedback).toMatchObject({
        area: 'console',
        ok: false,
        message: 'Image send failed',
      });
      expect(
        fragmentFail.snapshot().logs.some((entry) => entry.label === 'EVENHUB_IMAGE_FRAGMENT_FAILED'),
      ).toBe(true);
    } finally {
      await fragmentFail.dispose();
    }

    const timeout = createHarness({
      firmware: { suppressEvenHubAcks: true },
      featureOptions: { evenHubTimeoutMs: 10 },
    });
    try {
      await timeout.feature.actions.showSampleImage();
      expect(timeout.state().evenHub.imageStatus).toBe('Page creation failed');
      const labels = timeout.snapshot().logs.map((entry) => entry.label);
      expect(labels.filter((label) => label === 'EVENHUB_ACK_TIMEOUT')).toHaveLength(2);
      expect(labels).toContain('EVENHUB_IMAGE_PAGE_FAILED');
    } finally {
      await timeout.dispose();
    }
  });
});

describe('EvenHub page state follows the G2 link', () => {
  it('forgets the open page when the G2 link dies, so the next update creates a page', async () => {
    const harness = createHarness();
    try {
      const { actions } = harness.feature;
      await actions.g2EvenHubShow('Title', 'Body');
      expect(harness.state().evenHub.pageOpen).toBe(true);

      harness.feature.cancelWaitersForRole('g2_r', 'disconnected', 'g2_r disconnected');
      expect(harness.feature.presentConsole().pageOpen).toBe(false);

      await actions.g2EvenHubUpdate('After reconnect');
      const payloads = encodedG2Payloads(harness.g2Connection, G2Sid.UI_EVENHUB);
      expect(EvenHubProto.parse(payloads.at(-1) ?? new Uint8Array()).cmd).toBe(EvenHubCmd.CREATE_PAGE);
    } finally {
      await harness.dispose();
    }
  });

  it('fails an EvenHub ack wait at once when the reply carries a nonzero outer result code', async () => {
    const harness = createHarness({ featureOptions: { evenHubTimeoutMs: 60_000 } });
    try {
      harness.g2Connection.g2ResultCode = 9;
      await harness.feature.actions.showSampleImage();
      expect(harness.state().evenHub.imageStatus).toBe('Page creation failed');
      const rejected = harness.snapshot().logs.find((entry) => entry.label === 'EVENHUB_REJECTED');
      expect(rejected?.summary).toContain('result code 9');
    } finally {
      await harness.dispose();
    }
  });
});

describe('ring console commands, heartbeat, binding, and log clearing', () => {
  it('writes exact R1 time sync, config, HRV, and Android binding frames', async () => {
    const harness = createHarness();
    try {
      const { actions } = harness.feature;
      const unixSec = Math.floor(FIXED_EPOCH_MS / 1000);
      await actions.ringTimeSync();
      expect(harness.r1Connection.writes).toHaveLength(1);
      expect(
        bytesEqual(
          harness.r1Connection.writes[0]?.data ?? new Uint8Array(),
          RingProtocol.toFirmwareVariant(RingProtocol.timeSync(1, unixSec, 9)),
        ),
      ).toBe(true);
      expect(harness.snapshot().logs.some((entry) => entry.label === 'R1_TIME_SYNC_SENT')).toBe(true);

      await actions.ringReadConfig();
      expect(harness.r1Connection.writes).toHaveLength(3);
      expect(
        bytesEqual(
          harness.r1Connection.writes[1]?.data ?? new Uint8Array(),
          RingProtocol.toFirmwareVariant(RingProtocol.config1Get(2)),
        ),
      ).toBe(true);
      expect(
        bytesEqual(
          harness.r1Connection.writes[2]?.data ?? new Uint8Array(),
          RingProtocol.toFirmwareVariant(RingProtocol.config2Get(3)),
        ),
      ).toBe(true);

      await actions.ringStartHrv();
      expect(harness.r1Connection.writes).toHaveLength(4);
      expect(
        bytesEqual(
          harness.r1Connection.writes[3]?.data ?? new Uint8Array(),
          RingProtocol.toFirmwareVariant(RingProtocol.hrvInit(4)),
        ),
      ).toBe(true);

      await actions.ringBindToGlasses();
      expect(harness.r1Connection.writes).toHaveLength(6);
      expect(
        bytesEqual(
          harness.r1Connection.writes[4]?.data ?? new Uint8Array(),
          RingProtocol.toFirmwareVariant(RingProtocol.linkToGlasses('02:45:76:00:02:01', '02:45:76:00:02:02', 5)),
        ),
      ).toBe(true);
      expect(
        bytesEqual(
          harness.r1Connection.writes[5]?.data ?? new Uint8Array(),
          RingProtocol.toFirmwareVariant(RingProtocol.linkToGlasses('02:45:76:00:02:01', '02:45:76:00:02:02', 6)),
        ),
      ).toBe(true);
      expect(harness.state().ownership).toMatchObject({
        linkedToGlasses: true,
        pairedRingAddress: '02:45:76:00:01:01',
        pairedRingName: 'EVEN R1_000101',
      });
      expect(harness.snapshot().logs.some((entry) => entry.label === 'R1_BIND_REQUESTED')).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it.each([3, 7])('records Renode binding only after a successful firmware ACK (status %i)', async (status) => {
    const harness = createHarness({
      capabilities: EMULATOR_CAPABILITIES,
    });
    try {
      const binding = harness.feature.actions.ringBindToGlasses();
      await expect.poll(() => harness.r1Connection.writes.length).toBe(1);
      expect(harness.state().ownership.linkedToGlasses).toBe(false);
      const write = RingProtocol.decode(harness.r1Connection.writes[0]!.data)!;
      expect([...write.payload]).toEqual([1, 2, 0, 118, 69, 2, 2, 2, 0, 118, 69, 2]);
      const { epoch, generation } = harness.r1LinkRecord;
      harness.feature.handleR1Message({
        epoch, generation, link: harness.r1LinkRecord,
        packet: { ...write, status },
      });
      await binding;
      expect(harness.state().ownership.linkedToGlasses).toBe(status === 3);
      expect(harness.state().offlinePairing.r1Bonded).toBe(false);
    } finally {
      await harness.dispose();
    }
  });

  it('rejects ring binding on iOS and Renode without a modeled binding capability, writing no R1 frames', async () => {
    for (const [capabilities, expected] of [
      [IOS_CAPABILITIES, 'UUID'],
      [{ ...EMULATOR_CAPABILITIES, modeledRingBinding: false }, 'renode'],
    ] as const) {
      const harness = createHarness({ capabilities });
      try {
        await harness.feature.actions.ringBindToGlasses();
        expect(harness.r1Connection.writes).toHaveLength(0);
        expect(harness.state().feedback).toMatchObject({
          area: 'console',
          ok: false,
          message: expect.stringContaining(expected),
        });
        expect(harness.snapshot().errorState?.code).toBe('bind_unavailable');
      } finally {
        await harness.dispose();
      }
    }
  });

  it('handles invalid clock time sync explicitly and clears logs', async () => {
    const harness = createHarness();
    try {
      const originalNow = harness.host.clock.date.now;
      Object.defineProperty(harness.host.clock.date, 'now', {
        value: () => new Date(Number.NaN),
        configurable: true,
      });
      try {
        await harness.feature.actions.ringTimeSync();
      } finally {
        Object.defineProperty(harness.host.clock.date, 'now', {
          value: originalNow,
          configurable: true,
        });
      }
      expect(harness.r1Connection.writes).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'console', ok: false });

      await harness.feature.actions.g2SendHeartbeatNow();
      expect(harness.responder.seenDevCfg).toHaveLength(1);
      const heartbeat = harness.responder.seenDevCfg[0];
      expect(heartbeat?.commandId).toBe(DevCfgCmd.BASE_HEARTBEAT);
      expect(
        bytesEqual(
          heartbeat?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.BASE_HEARTBEAT,
            heartbeat?.magic ?? 0,
            DevCfgCmd.FIELD_BASE_HEARTBEAT,
            new Uint8Array(0),
          ),
        ),
      ).toBe(true);
      expect(harness.state().feedback).toMatchObject({
        area: 'console',
        ok: true,
        message: 'Heartbeat sent',
      });
      expect(harness.snapshot().logs.length).toBeGreaterThan(0);
      harness.feature.actions.clearLogs();
      expect(harness.snapshot().logs).toHaveLength(0);
      expect(harness.feature.presentConsole().totalLogs).toBe(0);
    } finally {
      await harness.dispose();
    }
  });
});

describe('console writes when every request magic is in flight', () => {
  it('reports the fire-and-forget display write as failed without sending it', async () => {
    const harness = createHarness();
    try {
      const release = holdEveryMagic(harness.g2Link);
      await harness.feature.actions.g2EvenHubShow('Title', 'Body');
      await release();

      expect(harness.g2Connection.writes).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'console', ok: false });
      expect(harness.state().feedback?.message).toContain('in flight');
    } finally {
      await harness.dispose();
    }
  });
});
