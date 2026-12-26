package expo.modules.evenlc3;
public final class EvenLc3Native {
  static { System.loadLibrary("even_lc3"); }
  public static native long nativeOpen(int dtUs, int srHz, int channels, int frameBytes);
  public static native int nativeReset(long handle);
  public static native int nativeClose(long handle);
  public static native int nativeDecodePacket(long handle, byte[] packet, byte[] pcm, byte[] raw, byte[] stream, byte[] metadata, int[] stats);
}
