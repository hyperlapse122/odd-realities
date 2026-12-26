#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "even_lc3.h"

static char *base64_encode(const uint8_t *data, size_t length) {
  static const char alphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t output_length = ((length + 2) / 3) * 4;
  char *output = (char *)malloc(output_length + 1);
  size_t index = 0;
  size_t out = 0;
  if (output == NULL) return NULL;
  while (index + 3 <= length) {
    uint32_t triple = ((uint32_t)data[index] << 16) |
                      ((uint32_t)data[index + 1] << 8) |
                      (uint32_t)data[index + 2];
    output[out++] = alphabet[(triple >> 18) & 0x3f];
    output[out++] = alphabet[(triple >> 12) & 0x3f];
    output[out++] = alphabet[(triple >> 6) & 0x3f];
    output[out++] = alphabet[triple & 0x3f];
    index += 3;
  }
  if (length - index == 1) {
    uint32_t triple = (uint32_t)data[index] << 16;
    output[out++] = alphabet[(triple >> 18) & 0x3f];
    output[out++] = alphabet[(triple >> 12) & 0x3f];
    output[out++] = '=';
    output[out++] = '=';
  } else if (length - index == 2) {
    uint32_t triple = ((uint32_t)data[index] << 16) |
                      ((uint32_t)data[index + 1] << 8);
    output[out++] = alphabet[(triple >> 18) & 0x3f];
    output[out++] = alphabet[(triple >> 12) & 0x3f];
    output[out++] = alphabet[(triple >> 6) & 0x3f];
    output[out++] = '=';
  }
  output[out] = '\0';
  return output;
}

static int hex_value(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int parse_hex(const char *hex, uint8_t *out, size_t max_bytes, size_t *out_length) {
  size_t length = strlen(hex);
  size_t index;
  if (length == 0 || length % 2 != 0 || length / 2 > max_bytes) return -1;
  for (index = 0; index < length / 2; index += 1) {
    int high = hex_value(hex[index * 2]);
    int low = hex_value(hex[index * 2 + 1]);
    if (high < 0 || low < 0) return -1;
    out[index] = (uint8_t)((high << 4) | low);
  }
  *out_length = length / 2;
  return 0;
}

static void emit_failure(const char *code, const char *message) {
  printf("{\"ok\":false,\"code\":\"%s\",\"message\":\"%s\"}\n", code, message);
  fflush(stdout);
}

static const char *status_name(uint8_t value) {
  if (value == EVEN_LC3_FRAME_OK) return "ok";
  if (value == EVEN_LC3_FRAME_PLC) return "plc";
  return "error";
}

static void emit_decode_success(const even_lc3_decode_result_t *result) {
  char *pcm = base64_encode(result->pcm, result->pcm_bytes);
  char *raw = base64_encode(result->raw, result->raw_bytes);
  char *stream = base64_encode(result->stream, result->stream_bytes);
  char *metadata = base64_encode(result->metadata, result->metadata_bytes);
  int frame;
  if (pcm == NULL || raw == NULL || stream == NULL || metadata == NULL) {
    free(pcm);
    free(raw);
    free(stream);
    free(metadata);
    emit_failure("out_of_memory", "out_of_memory");
    return;
  }
  printf(
      "{\"ok\":true,\"pcmBase64\":\"%s\",\"pcmBytes\":%u,\"frames\":%u,"
      "\"okFrames\":%u,\"plcFrames\":%u,\"errorFrames\":%u,\"frameStatus\":[",
      pcm, (unsigned)result->pcm_bytes, (unsigned)result->frames,
      (unsigned)result->ok_frames, (unsigned)result->plc_frames,
      (unsigned)result->error_frames);
  for (frame = 0; frame < EVEN_LC3_FRAMES_PER_PACKET; frame += 1) {
    if (frame > 0) printf(",");
    printf("\"%s\"", status_name(result->frame_status[frame]));
  }
  printf(
      "],\"rawBase64\":\"%s\",\"rawBytes\":%u,\"streamBase64\":\"%s\","
      "\"streamBytes\":%u,\"metadataBase64\":\"%s\",\"metadataBytes\":%u}\n",
      raw, (unsigned)result->raw_bytes, stream, (unsigned)result->stream_bytes,
      metadata, (unsigned)result->metadata_bytes);
  fflush(stdout);
  free(pcm);
  free(raw);
  free(stream);
  free(metadata);
}

int main(void) {
  char line[8192];
  while (fgets(line, sizeof(line), stdin) != NULL) {
    line[strcspn(line, "\r\n")] = '\0';
    if (strcmp(line, "QUIT") == 0) break;
    if (strcmp(line, "OPEN") == 0) {
      even_lc3_config_t config;
      uint32_t handle = 0;
      even_lc3_error_t error;
      config.dt_us = EVEN_LC3_DT_US;
      config.sr_hz = EVEN_LC3_SR_HZ;
      config.channels = EVEN_LC3_CHANNELS;
      config.frame_bytes = EVEN_LC3_FRAME_BYTES;
      error = even_lc3_open(&config, &handle);
      if (error != EVEN_LC3_OK) {
        const char *name = even_lc3_error_name(error);
        emit_failure(name, name);
      } else {
        printf("{\"ok\":true,\"handle\":%u}\n", (unsigned)handle);
        fflush(stdout);
      }
      continue;
    }
    if (strncmp(line, "RESET ", 6) == 0) {
      unsigned handle = 0;
      even_lc3_error_t error;
      if (sscanf(line + 6, "%u", &handle) != 1) {
        emit_failure("invalid_argument", "invalid_handle_argument");
        continue;
      }
      error = even_lc3_reset((uint32_t)handle);
      if (error != EVEN_LC3_OK) {
        const char *name = even_lc3_error_name(error);
        emit_failure(name, name);
      } else {
        printf("{\"ok\":true}\n");
        fflush(stdout);
      }
      continue;
    }
    if (strncmp(line, "CLOSE ", 6) == 0) {
      unsigned handle = 0;
      even_lc3_error_t error;
      if (sscanf(line + 6, "%u", &handle) != 1) {
        emit_failure("invalid_argument", "invalid_handle_argument");
        continue;
      }
      error = even_lc3_close((uint32_t)handle);
      if (error != EVEN_LC3_OK) {
        const char *name = even_lc3_error_name(error);
        emit_failure(name, name);
      } else {
        printf("{\"ok\":true}\n");
        fflush(stdout);
      }
      continue;
    }
    if (strncmp(line, "DECODE ", 7) == 0) {
      unsigned handle = 0;
      char hex[1024];
      uint8_t packet[EVEN_LC3_MAX_PACKET_BYTES];
      size_t length = 0;
      even_lc3_decode_result_t result;
      even_lc3_error_t error;
      if (sscanf(line + 7, "%u %1023s", &handle, hex) != 2) {
        emit_failure("invalid_argument", "invalid_decode_argument");
        continue;
      }
      if (parse_hex(hex, packet, sizeof(packet), &length) != 0) {
        emit_failure("invalid_argument", "invalid_packet_hex");
        continue;
      }
      error = even_lc3_decode_packet((uint32_t)handle, packet, length, &result);
      if (error != EVEN_LC3_OK) {
        const char *name = even_lc3_error_name(error);
        emit_failure(name, name);
        continue;
      }
      emit_decode_success(&result);
      continue;
    }
    emit_failure("invalid_argument", "unknown_command");
  }
  return 0;
}
