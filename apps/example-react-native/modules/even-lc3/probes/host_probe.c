#include <CommonCrypto/CommonDigest.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "even_lc3.h"

#define MAX_HEX_BYTES 205

typedef struct {
  int ok;
  uint8_t pcm[EVEN_LC3_PCM_BYTES_PER_PACKET];
  uint8_t raw[EVEN_LC3_MAX_PACKET_BYTES];
  uint8_t stream[EVEN_LC3_STREAM_BYTES];
  uint8_t metadata[EVEN_LC3_METADATA_BYTES_5];
  even_lc3_decode_result_t result;
} decode_case_t;

static void sha256_hex(const uint8_t *data, size_t length, char out[65]) {
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  static const char *hex = "0123456789abcdef";
  int i;
  CC_SHA256(data, (CC_LONG)length, digest);
  for (i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) {
    out[i * 2] = hex[digest[i] >> 4];
    out[i * 2 + 1] = hex[digest[i] & 0x0f];
  }
  out[64] = '\0';
}

static int hex_value(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int parse_hex(const char *hex, uint8_t *out, size_t max_bytes, size_t *out_len) {
  size_t length = strlen(hex);
  size_t i;
  if (length == 0 || length % 2 != 0 || length / 2 > max_bytes) return -1;
  for (i = 0; i < length / 2; i++) {
    int high = hex_value(hex[i * 2]);
    int low = hex_value(hex[i * 2 + 1]);
    if (high < 0 || low < 0) return -1;
    out[i] = (uint8_t)((high << 4) | low);
  }
  *out_len = length / 2;
  return 0;
}

static even_lc3_config_t default_config(void) {
  even_lc3_config_t config;
  config.dt_us = EVEN_LC3_DT_US;
  config.sr_hz = EVEN_LC3_SR_HZ;
  config.channels = EVEN_LC3_CHANNELS;
  config.frame_bytes = EVEN_LC3_FRAME_BYTES;
  return config;
}

static int run_decode(
    uint32_t handle, const uint8_t *packet, size_t length,
    even_lc3_decode_result_t *result) {
  memset(result, 0, sizeof(*result));
  return even_lc3_decode_packet(handle, packet, length, result);
}

static const char *status_name(uint8_t value) {
  if (value == EVEN_LC3_FRAME_OK) return "ok";
  if (value == EVEN_LC3_FRAME_PLC) return "plc";
  return "error";
}

static int boundaries_exact(
    const even_lc3_decode_result_t *result,
    const uint8_t *packet, size_t length) {
  size_t metadata = length - EVEN_LC3_STREAM_BYTES;
  if (result->raw_bytes != length || result->stream_bytes != EVEN_LC3_STREAM_BYTES ||
      result->metadata_bytes != metadata) {
    return 0;
  }
  if (memcmp(result->raw, packet, length) != 0) return 0;
  if (memcmp(result->stream, packet, EVEN_LC3_STREAM_BYTES) != 0) return 0;
  if (metadata > 0 && memcmp(result->metadata, packet + EVEN_LC3_STREAM_BYTES, metadata) != 0) {
    return 0;
  }
  return 1;
}

static void print_decode_case(
    const char *name, int decode_error,
    const even_lc3_decode_result_t *result,
    const uint8_t *packet, size_t length) {
  char hash[65];
  int i;
  if (decode_error != EVEN_LC3_OK) {
    printf("\"%s\":{\"ok\":false,\"code\":\"%s\"}", name,
        even_lc3_error_name(decode_error));
    return;
  }
  sha256_hex(result->pcm, result->pcm_bytes, hash);
  printf(
      "\"%s\":{\"ok\":true,\"pcmSha256\":\"%s\",\"pcmBytes\":%u,"
      "\"frames\":%u,\"okFrames\":%u,\"plcFrames\":%u,\"errorFrames\":%u,"
      "\"frameStatus\":[",
      name, hash, (unsigned)result->pcm_bytes, (unsigned)result->frames,
      (unsigned)result->ok_frames, (unsigned)result->plc_frames,
      (unsigned)result->error_frames);
  for (i = 0; i < EVEN_LC3_FRAMES_PER_PACKET; i++) {
    if (i > 0) printf(",");
    printf("\"%s\"", status_name(result->frame_status[i]));
  }
  printf(
      "],\"rawBytes\":%u,\"streamBytes\":%u,\"metadataBytes\":%u,"
      "\"boundariesExact\":%s}",
      (unsigned)result->raw_bytes, (unsigned)result->stream_bytes,
      (unsigned)result->metadata_bytes,
      boundaries_exact(result, packet, length) ? "true" : "false");
}

typedef struct {
  uint32_t handle;
  const uint8_t *packet;
  size_t length;
  char expected[65];
  int ok;
  int iterations;
  int owns_handle;
} thread_decode_args_t;

static void *thread_decode_same(void *arg) {
  thread_decode_args_t *args = (thread_decode_args_t *)arg;
  even_lc3_decode_result_t result;
  char hash[65];
  int i;
  args->ok = 1;
  for (i = 0; i < args->iterations; i++) {
    if (args->owns_handle) {
      if (even_lc3_reset(args->handle) != EVEN_LC3_OK) {
        args->ok = 0;
        return NULL;
      }
    }
    if (run_decode(args->handle, args->packet, args->length, &result) != EVEN_LC3_OK) {
      args->ok = 0;
      return NULL;
    }
    if (result.frames != EVEN_LC3_FRAMES_PER_PACKET ||
        result.pcm_bytes != EVEN_LC3_PCM_BYTES_PER_PACKET) {
      args->ok = 0;
      return NULL;
    }
    if (args->owns_handle) {
      sha256_hex(result.pcm, result.pcm_bytes, hash);
      if (strcmp(hash, args->expected) != 0) {
        args->ok = 0;
        return NULL;
      }
    }
  }
  return NULL;
}

static int concurrent_same_handle(
    uint32_t handle, const uint8_t *packet, size_t length, const char *expected) {
  pthread_t threads[4];
  thread_decode_args_t args[4];
  even_lc3_decode_result_t result;
  char hash[65];
  int i;
  for (i = 0; i < 4; i++) {
    memset(&args[i], 0, sizeof(args[i]));
    args[i].handle = handle;
    args[i].packet = packet;
    args[i].length = length;
    args[i].iterations = 25;
    strncpy(args[i].expected, expected, sizeof(args[i].expected) - 1);
    args[i].owns_handle = 0;
    if (pthread_create(&threads[i], NULL, thread_decode_same, &args[i]) != 0) {
      return 0;
    }
  }
  for (i = 0; i < 4; i++) {
    pthread_join(threads[i], NULL);
    if (!args[i].ok) return 0;
  }
  if (even_lc3_reset(handle) != EVEN_LC3_OK) return 0;
  if (run_decode(handle, packet, length, &result) != EVEN_LC3_OK) return 0;
  sha256_hex(result.pcm, result.pcm_bytes, hash);
  return strcmp(hash, expected) == 0;
}

static int concurrent_distinct_handles(
    const uint8_t *packet, size_t length, const char *expected) {
  uint32_t handles[4];
  pthread_t threads[4];
  thread_decode_args_t args[4];
  int i;
  int ok = 1;
  for (i = 0; i < 4; i++) {
    even_lc3_config_t config = default_config();
    if (even_lc3_open(&config, &handles[i]) != EVEN_LC3_OK) return 0;
  }
  for (i = 0; i < 4; i++) {
    memset(&args[i], 0, sizeof(args[i]));
    args[i].handle = handles[i];
    args[i].packet = packet;
    args[i].length = length;
    args[i].iterations = 25;
    strncpy(args[i].expected, expected, sizeof(args[i].expected) - 1);
    args[i].owns_handle = 1;
    if (pthread_create(&threads[i], NULL, thread_decode_same, &args[i]) != 0) {
      ok = 0;
      break;
    }
  }
  for (i = 0; i < 4; i++) {
    pthread_join(threads[i], NULL);
    if (!args[i].ok) ok = 0;
    even_lc3_close(handles[i]);
  }
  return ok;
}

static const char *open_error_code(
    int dt, int sr, int channels, int frame_bytes) {
  even_lc3_config_t config;
  uint32_t handle = 0;
  even_lc3_error_t error;
  config.dt_us = dt;
  config.sr_hz = sr;
  config.channels = channels;
  config.frame_bytes = frame_bytes;
  error = even_lc3_open(&config, &handle);
  if (error == EVEN_LC3_OK) {
    even_lc3_close(handle);
    return "ok";
  }
  return even_lc3_error_name(error);
}

int main(int argc, char **argv) {
  uint8_t packet204[EVEN_LC3_MAX_PACKET_BYTES];
  uint8_t packet205[EVEN_LC3_MAX_PACKET_BYTES];
  uint8_t plc_packet[EVEN_LC3_MAX_PACKET_BYTES];
  size_t len204 = 0;
  size_t len205 = 0;
  size_t plc_len = 0;
  even_lc3_config_t config = default_config();
  uint32_t handle = 0;
  uint32_t second_handle = 0;
  even_lc3_decode_result_t result;
  even_lc3_decode_result_t baseline;
  even_lc3_decode_result_t res204;
  even_lc3_decode_result_t res205;
  even_lc3_decode_result_t resplc;
  int err204 = EVEN_LC3_ERR_NATIVE_ERROR;
  int err205 = EVEN_LC3_ERR_NATIVE_ERROR;
  int errplc = EVEN_LC3_ERR_NATIVE_ERROR;
  char hash204[65] = "";
  char hash205[65] = "";
  char hash_plc[65] = "";
  char hash_reset[65] = "";
  int error;
  int i;
  int opened;
  int handle_limit_error = EVEN_LC3_ERR_NATIVE_ERROR;
  uint32_t limit_handles[EVEN_LC3_MAX_HANDLES];
  const char *closed_decode = "none";
  const char *closed_reset = "none";
  const char *closed_close = "none";
  const char *malformed_zero = "none";
  const char *malformed_large = "none";
  const char *old_after_reopen = "none";
  const char *invalid_zero = "none";
  const char *invalid_199 = "none";
  const char *invalid_203 = "none";
  const char *invalid_206 = "none";
  const char *invalid_1000 = "none";
  int reset_same_handle = 0;
  int reset_same_pcm = 0;
  int reset_same_metrics = 0;
  int decode_after_invalid_same = 0;
  int valid_after_plc_ok = 0;
  int valid_after_plc_same = 0;
  int reset_after_plc_same = 0;
  int reopen_new_handle = 0;
  int concurrent_same = 0;
  int concurrent_distinct = 0;

  if (argc != 4) {
    fprintf(stderr, "usage: host_probe <packet204hex> <packet205hex> <plchex>\n");
    return 2;
  }
  if (parse_hex(argv[1], packet204, sizeof(packet204), &len204) != 0 ||
      parse_hex(argv[2], packet205, sizeof(packet205), &len205) != 0 ||
      parse_hex(argv[3], plc_packet, sizeof(plc_packet), &plc_len) != 0) {
    fprintf(stderr, "invalid hex input\n");
    return 2;
  }

  memset(&result, 0, sizeof(result));
  memset(&baseline, 0, sizeof(baseline));
  memset(&res204, 0, sizeof(res204));
  memset(&res205, 0, sizeof(res205));
  memset(&resplc, 0, sizeof(resplc));
  error = even_lc3_open(&config, &handle);
  if (error != EVEN_LC3_OK) {
    fprintf(stderr, "open failed: %s\n", even_lc3_error_name(error));
    return 1;
  }

  err204 = run_decode(handle, packet204, len204, &result);
  res204 = result;
  if (err204 == EVEN_LC3_OK) {
    baseline = result;
    sha256_hex(result.pcm, result.pcm_bytes, hash204);
  }
  if (even_lc3_reset(handle) == EVEN_LC3_OK) {
    err205 = run_decode(handle, packet205, len205, &result);
    res205 = result;
    if (err205 == EVEN_LC3_OK) {
      sha256_hex(result.pcm, result.pcm_bytes, hash205);
    }
  }

  if (even_lc3_reset(handle) == EVEN_LC3_OK) {
    invalid_zero = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, 0, &result));
    invalid_199 = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, 199, &result));
    invalid_203 = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, 203, &result));
    invalid_206 = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, 206, &result));
    invalid_1000 = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, 1000, &result));
    if (run_decode(handle, packet204, len204, &result) == EVEN_LC3_OK) {
      char current[65];
      sha256_hex(result.pcm, result.pcm_bytes, current);
      decode_after_invalid_same = strcmp(current, hash204) == 0;
    }
  }

  if (even_lc3_reset(handle) == EVEN_LC3_OK &&
      even_lc3_decode_packet(handle, packet204, len204, &result) == EVEN_LC3_OK) {
    sha256_hex(result.pcm, result.pcm_bytes, hash_reset);
    reset_same_handle = 1;
    reset_same_pcm = strcmp(hash_reset, hash204) == 0;
    reset_same_metrics = result.frames == baseline.frames &&
        result.ok_frames == baseline.ok_frames &&
        result.plc_frames == baseline.plc_frames &&
        result.error_frames == baseline.error_frames &&
        result.pcm_bytes == baseline.pcm_bytes &&
        result.raw_bytes == baseline.raw_bytes &&
        result.stream_bytes == baseline.stream_bytes &&
        result.metadata_bytes == baseline.metadata_bytes;
  }

  if (even_lc3_reset(handle) == EVEN_LC3_OK) {
    errplc = run_decode(handle, plc_packet, plc_len, &result);
    resplc = result;
    if (errplc == EVEN_LC3_OK) {
      sha256_hex(result.pcm, result.pcm_bytes, hash_plc);
    }
  }
  if (errplc == EVEN_LC3_OK &&
      even_lc3_decode_packet(handle, packet204, len204, &result) == EVEN_LC3_OK) {
    char current[65];
    valid_after_plc_ok = result.frames == EVEN_LC3_FRAMES_PER_PACKET &&
        result.pcm_bytes == EVEN_LC3_PCM_BYTES_PER_PACKET;
    sha256_hex(result.pcm, result.pcm_bytes, current);
    valid_after_plc_same = strcmp(current, hash204) == 0;
  }
  if (errplc == EVEN_LC3_OK && even_lc3_reset(handle) == EVEN_LC3_OK &&
      even_lc3_decode_packet(handle, packet204, len204, &result) == EVEN_LC3_OK) {
    char current[65];
    sha256_hex(result.pcm, result.pcm_bytes, current);
    reset_after_plc_same = strcmp(current, hash204) == 0;
  }

  closed_decode = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, len204, &result));
  error = even_lc3_close(handle);
  if (error != EVEN_LC3_OK) {
    fprintf(stderr, "close failed: %s\n", even_lc3_error_name(error));
    return 1;
  }
  closed_decode = even_lc3_error_name(even_lc3_decode_packet(handle, packet204, len204, &result));
  closed_reset = even_lc3_error_name(even_lc3_reset(handle));
  closed_close = even_lc3_error_name(even_lc3_close(handle));
  malformed_zero = even_lc3_error_name(even_lc3_decode_packet(0, packet204, len204, &result));
  malformed_large = even_lc3_error_name(
      even_lc3_decode_packet(0xFFFFFFFFu, packet204, len204, &result));

  error = even_lc3_open(&config, &second_handle);
  if (error == EVEN_LC3_OK) {
    reopen_new_handle = second_handle != handle;
    old_after_reopen = even_lc3_error_name(
        even_lc3_decode_packet(handle, packet204, len204, &result));
    even_lc3_close(second_handle);
  }

  opened = 0;
  for (i = 0; i < EVEN_LC3_MAX_HANDLES + 1; i++) {
    error = even_lc3_open(&config, &second_handle);
    if (error == EVEN_LC3_OK && opened < EVEN_LC3_MAX_HANDLES) {
      limit_handles[opened++] = second_handle;
    } else if (error != EVEN_LC3_OK) {
      handle_limit_error = error;
      break;
    }
  }
  for (i = 0; i < opened; i++) {
    even_lc3_close(limit_handles[i]);
  }

  if (even_lc3_open(&config, &second_handle) == EVEN_LC3_OK) {
    concurrent_same = concurrent_same_handle(second_handle, packet204, len204, hash204);
    even_lc3_close(second_handle);
  }
  concurrent_distinct = concurrent_distinct_handles(packet204, len204, hash204);

  printf("{\"platform\":\"host\",");
  print_decode_case("valid204", err204, &res204, packet204, len204);
  printf(",");
  print_decode_case("valid205", err205, &res205, packet205, len205);
  printf(",");
  print_decode_case("plc", errplc, &resplc, plc_packet, plc_len);
  printf(",\"checks\":{");
  printf("\"resetSameHandle\":%s,", reset_same_handle ? "true" : "false");
  printf("\"resetSamePcm\":%s,", reset_same_pcm ? "true" : "false");
  printf("\"resetSameMetrics\":%s,", reset_same_metrics ? "true" : "false");
  printf("\"decodeAfterInvalidLengthSamePcm\":%s,", decode_after_invalid_same ? "true" : "false");
  printf("\"validAfterPlcOk\":%s,", valid_after_plc_ok ? "true" : "false");
  printf("\"validAfterPlcSamePcm\":%s,", valid_after_plc_same ? "true" : "false");
  printf("\"resetAfterPlcSamePcm\":%s,", reset_after_plc_same ? "true" : "false");
  printf("\"closedDecode\":\"%s\",", closed_decode);
  printf("\"closedReset\":\"%s\",", closed_reset);
  printf("\"closedClose\":\"%s\",", closed_close);
  printf("\"malformedHandleZero\":\"%s\",", malformed_zero);
  printf("\"malformedHandleLarge\":\"%s\",", malformed_large);
  printf("\"reopenNewHandle\":%s,", reopen_new_handle ? "true" : "false");
  printf("\"oldHandleAfterReopen\":\"%s\",", old_after_reopen);
  printf("\"invalidConfig\":{\"dt\":\"%s\",\"sr\":\"%s\",\"channels\":\"%s\",\"frameBytes\":\"%s\"},",
      open_error_code(7500, 16000, 1, 40),
      open_error_code(10000, 8000, 1, 40),
      open_error_code(10000, 16000, 2, 40),
      open_error_code(10000, 16000, 1, 39));
  printf("\"invalidLength\":{\"zero\":\"%s\",\"199\":\"%s\",\"203\":\"%s\",\"206\":\"%s\",\"1000\":\"%s\"},",
      invalid_zero, invalid_199, invalid_203, invalid_206, invalid_1000);
  printf("\"handleLimit\":{\"opened\":%d,\"error\":\"%s\"},",
      opened, even_lc3_error_name(handle_limit_error));
  printf("\"concurrentSameHandleSamePcm\":%s,", concurrent_same ? "true" : "false");
  printf("\"concurrentDistinctHandlesSamePcm\":%s", concurrent_distinct ? "true" : "false");
  printf("}}\n");
  return 0;
}
