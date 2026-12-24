import { decodeUtf8 } from '../byte/utf8.js';

export function decodePaddedText(bytes: Uint8Array): string {
  let end = bytes.length;
  while (end > 0 && bytes[end - 1] === 0) end--;
  return decodeUtf8(bytes.subarray(0, end));
}
