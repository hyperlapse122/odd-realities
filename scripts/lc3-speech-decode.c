#include <stdio.h>

#include "even_lc3.h"

int main(void) {
  const even_lc3_config_t config = {
      EVEN_LC3_DT_US, EVEN_LC3_SR_HZ, EVEN_LC3_CHANNELS, EVEN_LC3_FRAME_BYTES};
  uint32_t handle;
  int error = even_lc3_open(&config, &handle);
  if (error != EVEN_LC3_OK) {
    fprintf(stderr, "open failed: %s\n", even_lc3_error_name(error));
    return 1;
  }

  uint8_t packet[EVEN_LC3_PACKET_BYTES_205];
  size_t packets = 0;
  size_t frames = 0;
  size_t plc = 0;
  int status = 1;
  for (;;) {
    size_t count = fread(packet, 1, sizeof(packet), stdin);
    if (count == 0 && feof(stdin) && !ferror(stdin)) {
      status = packets == 0;
      break;
    }
    if (count != sizeof(packet)) {
      fprintf(stderr, "incomplete packet at index %zu\n", packets);
      break;
    }

    even_lc3_decode_result_t result;
    error = even_lc3_decode_packet(handle, packet, sizeof(packet), &result);
    if (error != EVEN_LC3_OK) {
      fprintf(stderr, "packet %zu decode failed: %s\n", packets, even_lc3_error_name(error));
      break;
    }
    if (fwrite(result.pcm, 1, result.pcm_bytes, stdout) != result.pcm_bytes) {
      fprintf(stderr, "failed to write decoded PCM\n");
      break;
    }
    packets++;
    frames += result.ok_frames;
    plc += result.plc_frames;
  }
  fprintf(stderr, "%zu packets, %zu decoded frames, %zu concealed frames\n", packets, frames, plc);
  error = even_lc3_close(handle);
  return status || plc > 0 || error != EVEN_LC3_OK || fflush(stdout) != 0;
}
