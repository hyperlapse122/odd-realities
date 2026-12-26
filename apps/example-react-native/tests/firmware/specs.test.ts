import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  FirmwareError,
  redactFirmwareText,
  redactUrlForDisplay,
  requireFirmwareUrl,
} from '../../src/firmware/errors';
import {
  FIRMWARE_G2_SPEC,
  FIRMWARE_R1_SPEC,
  FIRMWARE_R1_PREVIOUS_SPEC,
  FIRMWARE_SPECS,
  parseFirmwareSpec,
} from '../../src/firmware/specs';

const firmwareSpecRoot = resolve(__dirname, '../../../../knowledge/specs/firmware');

function expectFirmwareError(run: () => unknown): FirmwareError {
  try {
    run();
  } catch (error) {
    if (error instanceof FirmwareError) return error;
    throw error;
  }
  throw new Error('expected a FirmwareError');
}

describe('official firmware metadata', () => {
  it('matches the pinned knowledge metadata for G2 and R1', () => {
    const g2 = JSON.parse(readFileSync(resolve(firmwareSpecRoot, 'versions/g2-2.5.1.12.metadata.json'), 'utf8'));
    expect(FIRMWARE_G2_SPEC.version).toBe(g2.version);
    expect(FIRMWARE_G2_SPEC.sourceUrl).toBe(g2.sourceUrl);
    expect(FIRMWARE_G2_SPEC.sourceSize).toBe(g2.sourceSize);
    expect(FIRMWARE_G2_SPEC.sourceSha256).toBe(g2.sourceSha256);
    expect(FIRMWARE_G2_SPEC.artifacts).toEqual([
      { name: 'bundle.bin', size: g2.sourceSize, sha256: g2.sourceSha256 },
    ]);

    const r1 = JSON.parse(readFileSync(resolve(firmwareSpecRoot, 'versions/r1-2.5.1.0007.metadata.json'), 'utf8'));
    expect(FIRMWARE_R1_SPEC.version).toBe(r1.version);
    expect(FIRMWARE_R1_SPEC.sourceUrl).toBe(r1.sourceUrl);
    expect(FIRMWARE_R1_SPEC.sourceSize).toBe(r1.sourceSize);
    expect(FIRMWARE_R1_SPEC.sourceSha256).toBe(r1.sourceSha256);
    expect(FIRMWARE_R1_SPEC.artifacts).toEqual([
      {
        name: r1.application.binFile,
        member: r1.application.binFile,
        size: r1.application.binSize,
        sha256: r1.application.binSha256,
      },
      {
        name: r1.application.datFile,
        member: r1.application.datFile,
        size: r1.application.datSize,
        sha256: r1.application.datSha256,
      },
    ]);
    const prior = JSON.parse(readFileSync(resolve(firmwareSpecRoot, 'r1-2.5.0.0005.metadata.json'), 'utf8'));
    expect(FIRMWARE_R1_PREVIOUS_SPEC.version).toBe(prior.version);
    expect(FIRMWARE_R1_PREVIOUS_SPEC.sourceSha256).toBe(prior.sourceSha256);
    expect(FIRMWARE_SPECS.g2).toBe(FIRMWARE_G2_SPEC);
    expect(FIRMWARE_SPECS.r1).toBe(FIRMWARE_R1_SPEC);
  });

  it('keeps only HTTPS pinned metadata and rejects unsafe spec fields', () => {
    expect(FIRMWARE_G2_SPEC.sourceUrl.startsWith('https://')).toBe(true);
    expect(FIRMWARE_R1_SPEC.sourceUrl.startsWith('https://')).toBe(true);
    const httpError = expectFirmwareError(() => parseFirmwareSpec({
      kind: 'direct',
      device: 'g2',
      version: '1.0.0',
      sourceUrl: 'http://cdn.evenreal.co/firmware/a.bin?token=secret-token',
      sourceSize: 1,
      sourceSha256: 'a'.repeat(64),
      artifactName: 'bundle.bin',
    }));
    expect(httpError.code).toBe('invalid_url');
    expect(httpError.message).toContain('non-HTTPS URL rejected');
    expect(httpError.message).not.toContain('secret-token');

    const traversal = expectFirmwareError(() => parseFirmwareSpec({
      kind: 'zip',
      device: 'r1',
      version: '1.0.0',
      sourceUrl: 'https://firmware.invalid/a.zip',
      sourceSize: 1,
      sourceSha256: 'a'.repeat(64),
      artifacts: [
        { name: '../application.bin', member: 'application.bin', size: 1, sha256: 'a'.repeat(64) },
      ],
    }));
    expect(traversal.code).toBe('invalid_spec');

    const badHash = expectFirmwareError(() => parseFirmwareSpec({
      kind: 'direct',
      device: 'g2',
      version: '1.0.0',
      sourceUrl: 'https://firmware.invalid/a.bin',
      sourceSize: 1,
      sourceSha256: 'xyz',
      artifactName: 'bundle.bin',
    }));
    expect(badHash.code).toBe('invalid_spec');

    const badSize = expectFirmwareError(() => parseFirmwareSpec({
      kind: 'direct',
      device: 'g2',
      version: '1.0.0',
      sourceUrl: 'https://firmware.invalid/a.bin',
      sourceSize: 0,
      sourceSha256: 'a'.repeat(64),
      artifactName: 'bundle.bin',
    }));
    expect(badSize.code).toBe('invalid_spec');
  });
});

describe('URL and token redaction', () => {
  it('rejects non-HTTPS URLs before any network work', () => {
    for (const url of ['http://firmware.invalid/a.bin', 'file:///tmp/a.bin', '', 'not a url']) {
      const error = expectFirmwareError(() => requireFirmwareUrl(url));
      expect(error.code).toBe('invalid_url');
    }
    expect(requireFirmwareUrl('https://cdn.evenreal.co/firmware/a.bin?token=abc')).toBe(
      'https://cdn.evenreal.co/firmware/a.bin?token=abc',
    );
  });

  it('redacts URL credentials, query tokens, and bearer headers from displays and errors', () => {
    const url = 'https://user:pa55word@firmware.invalid/file.bin?token=topsecret&x=1';
    expect(redactUrlForDisplay(url)).toBe('https://firmware.invalid/file.bin');
    const message = redactFirmwareText(
      `failed ${url} Authorization: Bearer abc.def token=inline-secret password: hunter2`,
    );
    for (const secret of ['pa55word', 'topsecret', 'abc.def', 'inline-secret', 'hunter2']) {
      expect(message).not.toContain(secret);
    }
    expect(message).toContain('https://firmware.invalid/file.bin');
  });
});
