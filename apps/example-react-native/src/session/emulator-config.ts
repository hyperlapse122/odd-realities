export interface EmulatorConfig {
  readonly url: string;
  readonly token: string;
}

export type EmulatorConfigResolution =
  | { readonly kind: 'hardware' }
  | { readonly kind: 'emulator'; readonly config: EmulatorConfig }
  | { readonly kind: 'error'; readonly message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringField(
  raw: Record<string, unknown>,
  key: string,
  label: string,
  problems: string[],
): string | null {
  const value = raw[key];
  if (typeof value !== 'string') {
    problems.push(`${label} is missing`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    problems.push(`${label} is empty`);
    return null;
  }
  return key === 'token' ? value : trimmed;
}

export function parseEmulatorExtra(extra: unknown): EmulatorConfigResolution {
  const fallbackMessage =
    'Emulator configuration is invalid. Set EVEN_EMULATOR_WS_URL and EVEN_EMULATOR_TOKEN, or unset both for hardware BLE.';
  if (extra === undefined || extra === null) return { kind: 'hardware' };
  if (!isRecord(extra)) {
    return { kind: 'error', message: `${fallbackMessage} App config extra is not an object.` };
  }
  const rawEmulator = extra.evenEmulator;
  if (rawEmulator === undefined) return { kind: 'hardware' };
  if (!isRecord(rawEmulator)) {
    return {
      kind: 'error',
      message: `${fallbackMessage} extra.evenEmulator must be an object.`,
    };
  }

  const problems: string[] = [];
  const url = readStringField(rawEmulator, 'url', 'EVEN_EMULATOR_WS_URL', problems);
  const token = readStringField(rawEmulator, 'token', 'EVEN_EMULATOR_TOKEN', problems);

  if (url !== null) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
        problems.push('EVEN_EMULATOR_WS_URL must use ws:// or wss://');
      }
      if (parsed.hostname.length === 0) {
        problems.push('EVEN_EMULATOR_WS_URL must include a host');
      }
    } catch {
      problems.push('EVEN_EMULATOR_WS_URL is not a valid URL');
    }
  }
  if (token !== null && /\s/.test(token)) {
    problems.push('EVEN_EMULATOR_TOKEN must not contain whitespace');
  }
  if (problems.length > 0 || url === null || token === null) {
    return {
      kind: 'error',
      message: `${fallbackMessage} ${problems.join('; ')}.`,
    };
  }
  return {
    kind: 'emulator',
    config: { url, token },
  };
}
