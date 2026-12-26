#include "even_lc3.h"

#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#include "lc3.h"

#define HANDLE_SLOT_BITS 4
#define HANDLE_SLOT_MASK 0x0Fu
#define HANDLE_GENERATION_MASK 0x0FFFFFFFu

typedef struct {
  pthread_mutex_t mutex;
  int in_use;
  int closing;
  int active_ops;
  uint32_t generation;
  uint32_t last_closed_handle;
  void *decoder_mem;
  unsigned decoder_size;
  lc3_decoder_t decoder;
} lc3_slot_t;

static lc3_slot_t g_slots[EVEN_LC3_MAX_HANDLES];
static pthread_mutex_t g_table_mutex;
static pthread_cond_t g_table_cond;
static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;

static void init_state(void) {
  int i;
  pthread_mutex_init(&g_table_mutex, NULL);
  pthread_cond_init(&g_table_cond, NULL);
  for (i = 0; i < EVEN_LC3_MAX_HANDLES; i++) {
    memset(&g_slots[i], 0, sizeof(g_slots[i]));
    pthread_mutex_init(&g_slots[i].mutex, NULL);
  }
}

static void ensure_initialized(void) {
  pthread_once(&g_init_once, init_state);
}

static int config_is_valid(const even_lc3_config_t *config) {
  if (config == NULL) return 0;
  if (config->dt_us != EVEN_LC3_DT_US ||
      config->sr_hz != EVEN_LC3_SR_HZ ||
      config->channels != EVEN_LC3_CHANNELS ||
      config->frame_bytes != EVEN_LC3_FRAME_BYTES) {
    return 0;
  }
  if (lc3_decoder_size(EVEN_LC3_DT_US, EVEN_LC3_SR_HZ) == 0 ||
      lc3_frame_samples(EVEN_LC3_DT_US, EVEN_LC3_SR_HZ) !=
          EVEN_LC3_SAMPLES_PER_FRAME) {
    return 0;
  }
  return 1;
}

static int packet_length_is_valid(size_t length) {
  return length == EVEN_LC3_PACKET_BYTES_200 ||
         length == EVEN_LC3_PACKET_BYTES_204 ||
         length == EVEN_LC3_PACKET_BYTES_205;
}

static uint32_t next_generation(uint32_t generation) {
  uint32_t next = (generation + 1u) & HANDLE_GENERATION_MASK;
  return next == 0 ? 1u : next;
}

/* Table lock must be held. */
static even_lc3_error_t lookup_locked(
    uint32_t handle, int *slot_index, lc3_slot_t **slot_out) {
  unsigned index;
  uint32_t generation;
  lc3_slot_t *slot;

  if (handle == 0) return EVEN_LC3_ERR_INVALID_HANDLE;
  index = handle & HANDLE_SLOT_MASK;
  generation = handle >> HANDLE_SLOT_BITS;
  if (index >= EVEN_LC3_MAX_HANDLES || generation == 0) {
    return EVEN_LC3_ERR_INVALID_HANDLE;
  }
  slot = &g_slots[index];
  if (slot->in_use && slot->generation == generation && !slot->closing) {
    *slot_index = (int)index;
    *slot_out = slot;
    return EVEN_LC3_OK;
  }
  if (slot->last_closed_handle == handle) {
    return EVEN_LC3_ERR_CLOSED_HANDLE;
  }
  return EVEN_LC3_ERR_INVALID_HANDLE;
}

/* Table lock must be held. */
static even_lc3_error_t acquire_operation(
    uint32_t handle, int *slot_index, lc3_slot_t **slot_out) {
  even_lc3_error_t error = lookup_locked(handle, slot_index, slot_out);
  if (error != EVEN_LC3_OK) return error;
  (*slot_out)->active_ops++;
  return EVEN_LC3_OK;
}

static void release_operation(int slot_index) {
  pthread_mutex_lock(&g_table_mutex);
  g_slots[slot_index].active_ops--;
  pthread_cond_broadcast(&g_table_cond);
  pthread_mutex_unlock(&g_table_mutex);
}

even_lc3_error_t even_lc3_open(
    const even_lc3_config_t *config, uint32_t *out_handle) {
  int i;
  lc3_slot_t *slot = NULL;
  unsigned decoder_size;
  uint32_t handle;

  ensure_initialized();
  if (out_handle == NULL) return EVEN_LC3_ERR_INVALID_ARGUMENT;
  *out_handle = 0;
  if (!config_is_valid(config)) return EVEN_LC3_ERR_INVALID_CONFIG;

  decoder_size = lc3_decoder_size(EVEN_LC3_DT_US, EVEN_LC3_SR_HZ);
  if (decoder_size == 0) return EVEN_LC3_ERR_INVALID_CONFIG;

  pthread_mutex_lock(&g_table_mutex);
  for (i = 0; i < EVEN_LC3_MAX_HANDLES; i++) {
    if (!g_slots[i].in_use) {
      slot = &g_slots[i];
      slot->in_use = 1;
      slot->closing = 0;
      slot->active_ops = 0;
      slot->generation = next_generation(slot->generation);
      slot->decoder_size = decoder_size;
      if (slot->decoder_mem == NULL) {
        slot->decoder_mem = malloc(decoder_size);
      }
      if (slot->decoder_mem == NULL) {
        slot->in_use = 0;
        pthread_mutex_unlock(&g_table_mutex);
        return EVEN_LC3_ERR_OUT_OF_MEMORY;
      }
      memset(slot->decoder_mem, 0, decoder_size);
      slot->decoder = lc3_setup_decoder(
          EVEN_LC3_DT_US, EVEN_LC3_SR_HZ, 0, slot->decoder_mem);
      if (slot->decoder == NULL) {
        free(slot->decoder_mem);
        slot->decoder_mem = NULL;
        slot->decoder = NULL;
        slot->in_use = 0;
        pthread_mutex_unlock(&g_table_mutex);
        return EVEN_LC3_ERR_NATIVE_ERROR;
      }
      handle = (slot->generation << HANDLE_SLOT_BITS) | (uint32_t)i;
      pthread_mutex_unlock(&g_table_mutex);
      *out_handle = handle;
      return EVEN_LC3_OK;
    }
  }
  pthread_mutex_unlock(&g_table_mutex);
  return EVEN_LC3_ERR_HANDLE_LIMIT;
}

even_lc3_error_t even_lc3_reset(uint32_t handle) {
  even_lc3_error_t error;
  int slot_index = -1;
  lc3_slot_t *slot = NULL;

  ensure_initialized();
  pthread_mutex_lock(&g_table_mutex);
  error = acquire_operation(handle, &slot_index, &slot);
  pthread_mutex_unlock(&g_table_mutex);
  if (error != EVEN_LC3_OK) return error;

  pthread_mutex_lock(&slot->mutex);
  if (slot->decoder_mem == NULL || slot->decoder_size == 0) {
    error = EVEN_LC3_ERR_NATIVE_ERROR;
  } else {
    memset(slot->decoder_mem, 0, slot->decoder_size);
    slot->decoder = lc3_setup_decoder(
        EVEN_LC3_DT_US, EVEN_LC3_SR_HZ, 0, slot->decoder_mem);
    error = slot->decoder == NULL ? EVEN_LC3_ERR_NATIVE_ERROR : EVEN_LC3_OK;
  }
  pthread_mutex_unlock(&slot->mutex);

  release_operation(slot_index);
  return error;
}

even_lc3_error_t even_lc3_close(uint32_t handle) {
  even_lc3_error_t error;
  int slot_index = -1;
  lc3_slot_t *slot = NULL;

  ensure_initialized();
  pthread_mutex_lock(&g_table_mutex);
  error = lookup_locked(handle, &slot_index, &slot);
  if (error != EVEN_LC3_OK) {
    pthread_mutex_unlock(&g_table_mutex);
    return error;
  }
  slot->closing = 1;
  while (slot->active_ops > 0) {
    pthread_cond_wait(&g_table_cond, &g_table_mutex);
  }
  free(slot->decoder_mem);
  slot->decoder_mem = NULL;
  slot->decoder = NULL;
  slot->decoder_size = 0;
  slot->in_use = 0;
  slot->closing = 0;
  slot->last_closed_handle = handle;
  slot->generation = next_generation(slot->generation);
  pthread_mutex_unlock(&g_table_mutex);
  return EVEN_LC3_OK;
}

even_lc3_error_t even_lc3_decode_packet(
    uint32_t handle, const uint8_t *data, size_t length,
    even_lc3_decode_result_t *out_result) {
  even_lc3_error_t error;
  int slot_index = -1;
  lc3_slot_t *slot = NULL;
  size_t frame;
  uint8_t status = EVEN_LC3_FRAME_OK;

  ensure_initialized();
  if (out_result == NULL) return EVEN_LC3_ERR_INVALID_ARGUMENT;

  pthread_mutex_lock(&g_table_mutex);
  error = acquire_operation(handle, &slot_index, &slot);
  pthread_mutex_unlock(&g_table_mutex);
  if (error != EVEN_LC3_OK) return error;

  memset(out_result, 0, sizeof(*out_result));
  if (data == NULL) {
    error = EVEN_LC3_ERR_INVALID_ARGUMENT;
    release_operation(slot_index);
    return error;
  }
  if (!packet_length_is_valid(length)) {
    error = EVEN_LC3_ERR_INVALID_LENGTH;
    release_operation(slot_index);
    return error;
  }

  pthread_mutex_lock(&slot->mutex);
  if (slot->decoder == NULL || slot->decoder_mem == NULL) {
    error = EVEN_LC3_ERR_NATIVE_ERROR;
    pthread_mutex_unlock(&slot->mutex);
    release_operation(slot_index);
    return error;
  }

  out_result->frames = EVEN_LC3_FRAMES_PER_PACKET;
  out_result->raw_bytes = (uint16_t)length;
  out_result->stream_bytes = EVEN_LC3_STREAM_BYTES;
  out_result->metadata_bytes = (uint16_t)(length - EVEN_LC3_STREAM_BYTES);
  out_result->pcm_bytes = EVEN_LC3_PCM_BYTES_PER_PACKET;
  memcpy(out_result->raw, data, length);
  memcpy(out_result->stream, data, EVEN_LC3_STREAM_BYTES);
  if (out_result->metadata_bytes > 0) {
    memcpy(out_result->metadata, data + EVEN_LC3_STREAM_BYTES,
        out_result->metadata_bytes);
  }

  for (frame = 0; frame < EVEN_LC3_FRAMES_PER_PACKET; frame++) {
    const uint8_t *frame_data =
        data + frame * EVEN_LC3_FRAME_BYTES;
    int decoded = lc3_decode(
        slot->decoder, frame_data, EVEN_LC3_FRAME_BYTES,
        LC3_PCM_FORMAT_S16,
        out_result->pcm + frame * EVEN_LC3_PCM_BYTES_PER_FRAME,
        EVEN_LC3_CHANNELS);
    if (decoded == 0) {
      status = EVEN_LC3_FRAME_OK;
      out_result->ok_frames++;
    } else if (decoded == 1) {
      status = EVEN_LC3_FRAME_PLC;
      out_result->plc_frames++;
    } else {
      status = EVEN_LC3_FRAME_ERROR;
      out_result->error_frames++;
    }
    out_result->frame_status[frame] = status;
  }
  error = out_result->error_frames > 0
      ? EVEN_LC3_ERR_DECODE_FAILED : EVEN_LC3_OK;
  pthread_mutex_unlock(&slot->mutex);

  release_operation(slot_index);
  return error;
}

const char *even_lc3_error_name(even_lc3_error_t error) {
  switch (error) {
    case EVEN_LC3_OK:
      return "ok";
    case EVEN_LC3_ERR_INVALID_HANDLE:
      return "invalid_handle";
    case EVEN_LC3_ERR_CLOSED_HANDLE:
      return "closed_handle";
    case EVEN_LC3_ERR_INVALID_CONFIG:
      return "invalid_config";
    case EVEN_LC3_ERR_INVALID_LENGTH:
      return "invalid_length";
    case EVEN_LC3_ERR_INVALID_ARGUMENT:
      return "invalid_argument";
    case EVEN_LC3_ERR_DECODE_FAILED:
      return "decode_failed";
    case EVEN_LC3_ERR_HANDLE_LIMIT:
      return "handle_limit";
    case EVEN_LC3_ERR_OUT_OF_MEMORY:
      return "out_of_memory";
    default:
      return "native_error";
  }
}
