import { decodeUtf8 } from '../byte/utf8.js';
import { encodeHex } from '../hex.js';

export interface SystemInfo {
  hw: string | null;
  sw: string | null;
  serial: string | null;
  raw: string;
}

export class RingV2Codec {
  private constructor() {}

  static parseSystemInfo(payload: Uint8Array): SystemInfo {
    const raw = encodeHex(payload);
    if (payload.length === 0) {
      return { hw: null, sw: null, serial: null, raw };
    }
    const ascii = decodeUtf8(payload).replace(/\u0000+$/, '');
    const texts: string[] = [];
    for (const match of ascii.matchAll(/[\x20-\x7e]{4,}/g)) {
      const text = match[0].trim();
      if (text.length > 0) texts.push(text);
    }
    const serial = /[A-Z0-9]{15,}/.exec(ascii)?.[0] ?? null;
    const first = texts[0];
    const second = texts[1];
    return {
      hw: first !== undefined && first.length <= 32 ? first : null,
      sw: second !== undefined && second.length <= 32 ? second : null,
      serial,
      raw,
    };
  }
}
