#include <jni.h>
#include <stdint.h>
#include <string.h>

#include "even_lc3.h"

#define JNI_STATS_LEN 13

static jint jni_error_code(even_lc3_error_t error) {
  return (jint)error;
}

JNIEXPORT jlong JNICALL
Java_expo_modules_evenlc3_EvenLc3Native_nativeOpen(
    JNIEnv *env, jclass clazz, jint dt_us, jint sr_hz, jint channels,
    jint frame_bytes) {
  even_lc3_config_t config;
  uint32_t handle = 0;
  even_lc3_error_t error;
  (void)env;
  (void)clazz;
  config.dt_us = (int)dt_us;
  config.sr_hz = (int)sr_hz;
  config.channels = (int)channels;
  config.frame_bytes = (int)frame_bytes;
  error = even_lc3_open(&config, &handle);
  if (error != EVEN_LC3_OK) return -(jlong)error;
  return (jlong)handle;
}

JNIEXPORT jint JNICALL
Java_expo_modules_evenlc3_EvenLc3Native_nativeReset(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)env;
  (void)clazz;
  if (handle <= 0 || handle > (jlong)UINT32_MAX) {
    return jni_error_code(EVEN_LC3_ERR_INVALID_HANDLE);
  }
  return jni_error_code(even_lc3_reset((uint32_t)handle));
}

JNIEXPORT jint JNICALL
Java_expo_modules_evenlc3_EvenLc3Native_nativeClose(
    JNIEnv *env, jclass clazz, jlong handle) {
  (void)env;
  (void)clazz;
  if (handle <= 0 || handle > (jlong)UINT32_MAX) {
    return jni_error_code(EVEN_LC3_ERR_INVALID_HANDLE);
  }
  return jni_error_code(even_lc3_close((uint32_t)handle));
}

JNIEXPORT jint JNICALL
Java_expo_modules_evenlc3_EvenLc3Native_nativeDecodePacket(
    JNIEnv *env, jclass clazz, jlong handle, jbyteArray packet,
    jbyteArray pcm_out, jbyteArray raw_out, jbyteArray stream_out,
    jbyteArray metadata_out, jintArray stats_out) {
  even_lc3_decode_result_t result;
  even_lc3_error_t error;
  uint8_t packet_bytes[EVEN_LC3_MAX_PACKET_BYTES];
  jint stats[JNI_STATS_LEN];
  jsize packet_len;
  jsize pcm_len;
  jsize raw_len;
  jsize stream_len;
  jsize metadata_len;
  jsize stats_len;
  jbyte *pcm_ptr = NULL;
  jbyte *raw_ptr = NULL;
  jbyte *stream_ptr = NULL;
  jbyte *metadata_ptr = NULL;
  jint *stats_ptr = NULL;
  int i;

  (void)clazz;
  if (handle <= 0 || handle > (jlong)UINT32_MAX) {
    return jni_error_code(EVEN_LC3_ERR_INVALID_HANDLE);
  }
  if (packet == NULL || pcm_out == NULL || raw_out == NULL ||
      stream_out == NULL || metadata_out == NULL || stats_out == NULL) {
    return jni_error_code(EVEN_LC3_ERR_INVALID_ARGUMENT);
  }
  packet_len = (*env)->GetArrayLength(env, packet);
  if (packet_len < 0 ||
      !(packet_len == EVEN_LC3_PACKET_BYTES_200 ||
        packet_len == EVEN_LC3_PACKET_BYTES_204 ||
        packet_len == EVEN_LC3_PACKET_BYTES_205)) {
    return jni_error_code(EVEN_LC3_ERR_INVALID_LENGTH);
  }
  pcm_len = (*env)->GetArrayLength(env, pcm_out);
  raw_len = (*env)->GetArrayLength(env, raw_out);
  stream_len = (*env)->GetArrayLength(env, stream_out);
  metadata_len = (*env)->GetArrayLength(env, metadata_out);
  stats_len = (*env)->GetArrayLength(env, stats_out);
  if (pcm_len < EVEN_LC3_PCM_BYTES_PER_PACKET ||
      raw_len < EVEN_LC3_MAX_PACKET_BYTES ||
      stream_len < EVEN_LC3_STREAM_BYTES ||
      metadata_len < EVEN_LC3_METADATA_BYTES_5 ||
      stats_len < JNI_STATS_LEN) {
    return jni_error_code(EVEN_LC3_ERR_INVALID_ARGUMENT);
  }
  memset(packet_bytes, 0, sizeof(packet_bytes));
  (*env)->GetByteArrayRegion(env, packet, 0, packet_len,
      (jbyte *)packet_bytes);
  if ((*env)->ExceptionCheck(env)) {
    (*env)->ExceptionClear(env);
    return jni_error_code(EVEN_LC3_ERR_NATIVE_ERROR);
  }
  memset(&result, 0, sizeof(result));
  error = even_lc3_decode_packet(
      (uint32_t)handle, packet_bytes, (size_t)packet_len, &result);
  if (error != EVEN_LC3_OK) {
    return jni_error_code(error);
  }

  pcm_ptr = (*env)->GetByteArrayElements(env, pcm_out, NULL);
  raw_ptr = (*env)->GetByteArrayElements(env, raw_out, NULL);
  stream_ptr = (*env)->GetByteArrayElements(env, stream_out, NULL);
  metadata_ptr = (*env)->GetByteArrayElements(env, metadata_out, NULL);
  stats_ptr = (*env)->GetIntArrayElements(env, stats_out, NULL);
  if (pcm_ptr == NULL || raw_ptr == NULL || stream_ptr == NULL ||
      metadata_ptr == NULL || stats_ptr == NULL) {
    if (pcm_ptr != NULL) (*env)->ReleaseByteArrayElements(env, pcm_out, pcm_ptr, JNI_ABORT);
    if (raw_ptr != NULL) (*env)->ReleaseByteArrayElements(env, raw_out, raw_ptr, JNI_ABORT);
    if (stream_ptr != NULL) (*env)->ReleaseByteArrayElements(env, stream_out, stream_ptr, JNI_ABORT);
    if (metadata_ptr != NULL) (*env)->ReleaseByteArrayElements(env, metadata_out, metadata_ptr, JNI_ABORT);
    if (stats_ptr != NULL) (*env)->ReleaseIntArrayElements(env, stats_out, stats_ptr, JNI_ABORT);
    return jni_error_code(EVEN_LC3_ERR_OUT_OF_MEMORY);
  }

  memset(pcm_ptr, 0, (size_t)pcm_len);
  memset(raw_ptr, 0, (size_t)raw_len);
  memset(stream_ptr, 0, (size_t)stream_len);
  memset(metadata_ptr, 0, (size_t)metadata_len);
  memcpy(pcm_ptr, result.pcm, result.pcm_bytes);
  memcpy(raw_ptr, result.raw, result.raw_bytes);
  memcpy(stream_ptr, result.stream, result.stream_bytes);
  if (result.metadata_bytes > 0) {
    memcpy(metadata_ptr, result.metadata, result.metadata_bytes);
  }
  memset(stats, 0, sizeof(stats));
  stats[0] = (jint)result.frames;
  stats[1] = (jint)result.ok_frames;
  stats[2] = (jint)result.plc_frames;
  stats[3] = (jint)result.error_frames;
  stats[4] = (jint)result.raw_bytes;
  stats[5] = (jint)result.stream_bytes;
  stats[6] = (jint)result.metadata_bytes;
  stats[7] = (jint)result.pcm_bytes;
  for (i = 0; i < EVEN_LC3_FRAMES_PER_PACKET; i++) {
    stats[8 + i] = (jint)result.frame_status[i];
  }
  memcpy(stats_ptr, stats, sizeof(stats));

  (*env)->ReleaseByteArrayElements(env, pcm_out, pcm_ptr, 0);
  (*env)->ReleaseByteArrayElements(env, raw_out, raw_ptr, 0);
  (*env)->ReleaseByteArrayElements(env, stream_out, stream_ptr, 0);
  (*env)->ReleaseByteArrayElements(env, metadata_out, metadata_ptr, 0);
  (*env)->ReleaseIntArrayElements(env, stats_out, stats_ptr, 0);
  return jni_error_code(EVEN_LC3_OK);
}
