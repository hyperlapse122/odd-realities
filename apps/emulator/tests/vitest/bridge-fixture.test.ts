import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startEmulatorBridgeFixture } from '../../../example-react-native/scripts/emulator-bridge-fixture.mjs';

describe('emulator bridge fixture launcher', () => {
  it('starts a firmware raw-GATT bridge, returns startup config and writes token-free evidence, then stops cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'even-fixture-test-'));
    const evidenceFile = join(dir, 'emulator-evidence.json');
    try {
      const fixture = await startEmulatorBridgeFixture({ evidenceFile });
      expect(fixture.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/$/);
      expect(fixture.token.length).toBeGreaterThan(0);
      expect(fixture.port).toBeGreaterThan(0);
      expect(fixture.backend).toBe('renode');
      expect(fixture.executesFirmware).toBe(true);
      expect(fixture.stopped).toBe(false);

      const evidence = fixture.readEvidence();
      expect(evidence.status).toMatchObject({ backend: 'renode', executes_firmware: true });
      expect(evidence.snapshot).toBeTypeOf('object');
      expect(Array.isArray(evidence.events)).toBe(true);
      const raw = readFileSync(evidenceFile, 'utf8');
      expect(raw).not.toContain(fixture.token);

      await fixture.stop();
      expect(fixture.stopped).toBe(true);
      const finalEvidence: unknown = JSON.parse(readFileSync(evidenceFile, 'utf8'));
      expect(finalEvidence).toMatchObject({
        status: { backend: 'renode', executes_firmware: true },
      });
      const secondStop = fixture.stop();
      await expect(secondStop).resolves.toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
