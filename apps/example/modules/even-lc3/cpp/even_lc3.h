#ifndef EVEN_LC3_H
#define EVEN_LC3_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define EVEN_LC3_DT_US 10000
#define EVEN_LC3_SR_HZ 16000
#define EVEN_LC3_CHANNELS 1
#define EVEN_LC3_FRAME_BYTES 40
#define EVEN_LC3_STREAM_BYTES 200
#define EVEN_LC3_FRAMES_PER_PACKET 5
#define EVEN_LC3_SAMPLES_PER_FRAME 160
#define EVEN_LC3_PCM_BYTES_PER_FRAME 320
#define EVEN_LC3_PCM_BYTES_PER_PACKET 1600
#define EVEN_LC3_METADATA_BYTES_4 4
#define EVEN_LC3_METADATA_BYTES_5 5
#define EVEN_LC3_PACKET_BYTES_200 200
#define EVEN_LC3_PACKET_BYTES_204 204
#define EVEN_LC3_PACKET_BYTES_205 205
#define EVEN_LC3_MAX_PACKET_BYTES 205
#define EVEN_LC3_MAX_HANDLES 16

#define EVEN_LC3_FRAME_OK 0
#define EVEN_LC3_FRAME_PLC 1
#define EVEN_LC3_FRAME_ERROR 2

typedef int even_lc3_error_t;

#define EVEN_LC3_OK 0
#define EVEN_LC3_ERR_INVALID_HANDLE 1
#define EVEN_LC3_ERR_CLOSED_HANDLE 2
#define EVEN_LC3_ERR_INVALID_CONFIG 3
#define EVEN_LC3_ERR_INVALID_LENGTH 4
#define EVEN_LC3_ERR_INVALID_ARGUMENT 5
#define EVEN_LC3_ERR_DECODE_FAILED 6
#define EVEN_LC3_ERR_HANDLE_LIMIT 7
#define EVEN_LC3_ERR_OUT_OF_MEMORY 8
#define EVEN_LC3_ERR_NATIVE_ERROR 9

typedef struct {
  int dt_us;
  int sr_hz;
  int channels;
  int frame_bytes;
} even_lc3_config_t;

typedef struct {
  uint8_t frames;
  uint8_t ok_frames;
  uint8_t plc_frames;
  uint8_t error_frames;
  uint8_t frame_status[EVEN_LC3_FRAMES_PER_PACKET];
  uint16_t raw_bytes;
  uint16_t stream_bytes;
  uint16_t metadata_bytes;
  uint16_t pcm_bytes;
  uint8_t pcm[EVEN_LC3_PCM_BYTES_PER_PACKET];
  uint8_t raw[EVEN_LC3_MAX_PACKET_BYTES];
  uint8_t stream[EVEN_LC3_STREAM_BYTES];
  uint8_t metadata[EVEN_LC3_METADATA_BYTES_5];
} even_lc3_decode_result_t;

even_lc3_error_t even_lc3_open(
    const even_lc3_config_t *config, uint32_t *out_handle);

even_lc3_error_t even_lc3_reset(uint32_t handle);

even_lc3_error_t even_lc3_close(uint32_t handle);

even_lc3_error_t even_lc3_decode_packet(
    uint32_t handle, const uint8_t *data, size_t length,
    even_lc3_decode_result_t *out_result);

const char *even_lc3_error_name(even_lc3_error_t error);

#ifdef __cplusplus
}
#endif

#endif
