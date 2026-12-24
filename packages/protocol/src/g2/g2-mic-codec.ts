/**
 * G2 mic notification framing helpers.
 *
 * 2.5.0 official notifications are 204 or 205 bytes:
 *   [0..199]  LC3 stream (5 x 40-byte frames at 10 ms / 16 kHz / mono)
 *   [200..]   4 or 5 metadata bytes (sequence/timestamp; unused by decoder)
 *
 * Loader/decoder boundary: this module only frames the LC3 transport bytes.
 * Actual LC3 decoding to S16LE PCM is platform/native work and is not included
 * in this pure TypeScript unit.
 */

export interface G2MicPacket {
  stream: Uint8Array;
  trailing: Uint8Array;
  raw: Uint8Array;
}

export const G2MicCodec = {
  LC3_STREAM_BYTES: 200,
  LC3_FRAME_BYTES: 40,
  FRAMES_PER_PACKET: 5,
  PCM_BYTES_PER_FRAME: 320,
  PCM_BYTES_PER_PACKET: 5 * 320,

  parse(data: Uint8Array): G2MicPacket | null {
    if (data.length < G2MicCodec.LC3_STREAM_BYTES) return null;
    return {
      stream: data.slice(0, G2MicCodec.LC3_STREAM_BYTES),
      trailing:
        data.length > G2MicCodec.LC3_STREAM_BYTES
          ? data.slice(G2MicCodec.LC3_STREAM_BYTES)
          : new Uint8Array(0),
      raw: data,
    };
  },

  isOfficialLength(size: number): boolean {
    return size === 204 || size === 205;
  },
};
