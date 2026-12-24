const REPLACEMENT_CHARACTER = '\uFFFD';

export function encodeUtf8(value: string): Uint8Array {
  const out: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const codePoint = 0x10000 + ((codeUnit - 0xd800) << 10) + (next - 0xdc00);
        out.push(
          0xf0 | (codePoint >> 18),
          0x80 | ((codePoint >> 12) & 0x3f),
          0x80 | ((codePoint >> 6) & 0x3f),
          0x80 | (codePoint & 0x3f),
        );
        index += 1;
      } else {
        // Java and Android encode an unpaired surrogate as '?'.
        out.push(0x3f);
      }
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      out.push(0x3f);
    } else if (codeUnit < 0x80) {
      out.push(codeUnit);
    } else if (codeUnit < 0x800) {
      out.push(0xc0 | (codeUnit >> 6), 0x80 | (codeUnit & 0x3f));
    } else {
      out.push(
        0xe0 | (codeUnit >> 12),
        0x80 | ((codeUnit >> 6) & 0x3f),
        0x80 | (codeUnit & 0x3f),
      );
    }
  }
  return Uint8Array.from(out);
}

export function decodeUtf8(bytes: Uint8Array): string {
  const chunks: string[] = [];
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index];
    if (first === undefined) break;
    if (first < 0x80) {
      chunks.push(String.fromCharCode(first));
      index += 1;
      continue;
    }

    let needed: number;
    let secondMin = 0x80;
    let secondMax = 0xbf;
    if (first >= 0xc2 && first <= 0xdf) {
      needed = 2;
    } else if (first === 0xe0) {
      needed = 3;
      secondMin = 0xa0;
    } else if (first >= 0xe1 && first <= 0xef) {
      needed = 3;
    } else if (first === 0xf0) {
      needed = 4;
      secondMin = 0x90;
    } else if (first >= 0xf1 && first <= 0xf3) {
      needed = 4;
    } else if (first === 0xf4) {
      needed = 4;
      secondMax = 0x8f;
    } else {
      chunks.push(REPLACEMENT_CHARACTER);
      index += 1;
      continue;
    }

    const second = bytes[index + 1];
    if (second === undefined || second < secondMin || second > secondMax) {
      chunks.push(REPLACEMENT_CHARACTER);
      index += 1;
      continue;
    }

    let consumed = 2;
    let complete = true;
    for (let offset = 2; offset < needed; offset += 1) {
      const continuation = bytes[index + offset];
      if (continuation === undefined || continuation < 0x80 || continuation > 0xbf) {
        complete = false;
        break;
      }
      consumed += 1;
    }
    if (!complete) {
      chunks.push(REPLACEMENT_CHARACTER);
      index += consumed;
      continue;
    }

    let codePoint: number;
    if (needed === 2) {
      codePoint = ((first & 0x1f) << 6) | (second & 0x3f);
    } else if (needed === 3) {
      const third = bytes[index + 2];
      if (third === undefined) {
        chunks.push(REPLACEMENT_CHARACTER);
        index += needed;
        continue;
      }
      codePoint = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
        chunks.push(REPLACEMENT_CHARACTER);
        index += needed;
        continue;
      }
    } else {
      const third = bytes[index + 2];
      const fourth = bytes[index + 3];
      if (third === undefined || fourth === undefined) {
        chunks.push(REPLACEMENT_CHARACTER);
        index += needed;
        continue;
      }
      codePoint =
        ((first & 0x07) << 18) |
        ((second & 0x3f) << 12) |
        ((third & 0x3f) << 6) |
        (fourth & 0x3f);
    }

    if (codePoint > 0xffff) {
      const high = 0xd800 + ((codePoint - 0x10000) >> 10);
      const low = 0xdc00 + ((codePoint - 0x10000) & 0x3ff);
      chunks.push(String.fromCharCode(high, low));
    } else {
      chunks.push(String.fromCharCode(codePoint));
    }
    index += needed;
  }
  return chunks.join('');
}
