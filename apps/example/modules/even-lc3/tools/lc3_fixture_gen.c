#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "lc3.h"

#define DT_US 10000
#define SR_HZ 16000
#define FRAMES 5
#define FRAME_BYTES 40
#define SAMPLES_PER_FRAME 160
#define TOTAL_SAMPLES (FRAMES * SAMPLES_PER_FRAME)

static int16_t deterministic_sample(int index) {
  int a = ((index * 37) % 211) - 105;
  int b = ((index * 13) % 89) - 44;
  int c = ((index * 7) % 31) - 15;
  int value = a * 90 + b * 170 + c * 300;
  if (value > 30000) value = 30000;
  if (value < -30000) value = -30000;
  return (int16_t)value;
}

static int write_file(const char *path, const void *data, size_t length) {
  FILE *file = fopen(path, "wb");
  if (file == NULL) return -1;
  if (fwrite(data, 1, length, file) != length) {
    fclose(file);
    return -1;
  }
  return fclose(file) == 0 ? 0 : -1;
}

int main(int argc, char **argv) {
  const char *out_dir;
  char stream_path[4096];
  char pcm_path[4096];
  char input_path[4096];
  char plc_pcm_path[4096];
  int16_t input_pcm[TOTAL_SAMPLES];
  int16_t decoded_pcm[TOTAL_SAMPLES];
  int16_t plc_pcm[TOTAL_SAMPLES];
  uint8_t stream[FRAMES * FRAME_BYTES];
  uint8_t plc_stream[FRAMES * FRAME_BYTES];
  unsigned encoder_size;
  unsigned decoder_size;
  void *encoder_mem = NULL;
  void *decoder_mem = NULL;
  lc3_encoder_t encoder;
  lc3_decoder_t decoder;
  int i;
  int status;
  int exit_code = 1;

  if (argc != 2) {
    fprintf(stderr, "usage: lc3_fixture_gen <output-dir>\n");
    return 2;
  }
  out_dir = argv[1];
  if (snprintf(stream_path, sizeof(stream_path), "%s/stream.bin", out_dir) >= (int)sizeof(stream_path) ||
      snprintf(pcm_path, sizeof(pcm_path), "%s/decoded.pcm", out_dir) >= (int)sizeof(pcm_path) ||
      snprintf(input_path, sizeof(input_path), "%s/input.pcm", out_dir) >= (int)sizeof(input_path) ||
      snprintf(plc_pcm_path, sizeof(plc_pcm_path), "%s/plc.pcm", out_dir) >= (int)sizeof(plc_pcm_path)) {
    return 2;
  }

  for (i = 0; i < TOTAL_SAMPLES; i++) {
    input_pcm[i] = deterministic_sample(i);
  }
  encoder_size = lc3_encoder_size(DT_US, SR_HZ);
  decoder_size = lc3_decoder_size(DT_US, SR_HZ);
  if (encoder_size == 0 || decoder_size == 0 ||
      lc3_frame_samples(DT_US, SR_HZ) != SAMPLES_PER_FRAME) {
    fprintf(stderr, "unsupported LC3 configuration\n");
    return 1;
  }
  encoder_mem = malloc(encoder_size);
  decoder_mem = malloc(decoder_size);
  if (encoder_mem == NULL || decoder_mem == NULL) {
    fprintf(stderr, "allocation failed\n");
    goto cleanup;
  }

  memset(encoder_mem, 0, encoder_size);
  encoder = lc3_setup_encoder(DT_US, SR_HZ, 0, encoder_mem);
  if (encoder == NULL) {
    fprintf(stderr, "encoder setup failed\n");
    goto cleanup;
  }
  for (i = 0; i < FRAMES; i++) {
    status = lc3_encode(
        encoder, LC3_PCM_FORMAT_S16, &input_pcm[i * SAMPLES_PER_FRAME], 1,
        FRAME_BYTES, &stream[i * FRAME_BYTES]);
    if (status != 0) {
      fprintf(stderr, "encode frame %d failed: %d\n", i, status);
      goto cleanup;
    }
  }

  memset(decoder_mem, 0, decoder_size);
  decoder = lc3_setup_decoder(DT_US, SR_HZ, 0, decoder_mem);
  if (decoder == NULL) {
    fprintf(stderr, "decoder setup failed\n");
    goto cleanup;
  }
  for (i = 0; i < FRAMES; i++) {
    status = lc3_decode(
        decoder, &stream[i * FRAME_BYTES], FRAME_BYTES, LC3_PCM_FORMAT_S16,
        &decoded_pcm[i * SAMPLES_PER_FRAME], 1);
    if (status != 0) {
      fprintf(stderr, "decode frame %d failed: %d\n", i, status);
      goto cleanup;
    }
  }

  for (i = 0; i < (int)sizeof(plc_stream); i++) {
    plc_stream[i] = 0xFF;
  }
  memset(decoder_mem, 0, decoder_size);
  decoder = lc3_setup_decoder(DT_US, SR_HZ, 0, decoder_mem);
  if (decoder == NULL) {
    fprintf(stderr, "PLC decoder setup failed\n");
    goto cleanup;
  }
  for (i = 0; i < FRAMES; i++) {
    status = lc3_decode(
        decoder, &plc_stream[i * FRAME_BYTES], FRAME_BYTES, LC3_PCM_FORMAT_S16,
        &plc_pcm[i * SAMPLES_PER_FRAME], 1);
    if (status != 1) {
      fprintf(stderr, "PLC frame %d status %d != 1\n", i, status);
      goto cleanup;
    }
  }

  if (write_file(stream_path, stream, sizeof(stream)) != 0 ||
      write_file(pcm_path, decoded_pcm, sizeof(decoded_pcm)) != 0 ||
      write_file(input_path, input_pcm, sizeof(input_pcm)) != 0 ||
      write_file(plc_pcm_path, plc_pcm, sizeof(plc_pcm)) != 0) {
    fprintf(stderr, "failed to write fixture outputs\n");
    goto cleanup;
  }
  exit_code = 0;

cleanup:
  free(encoder_mem);
  free(decoder_mem);
  return exit_code;
}
