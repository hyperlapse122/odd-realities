#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include "lc3.h"

JNIEXPORT jlong JNICALL
Java_com_even_kotlin_protocol_Lc3Decoder_nativeCreate(JNIEnv *env, jclass cls, jint dtUs, jint srHz, jint channels) {
    (void)env; (void)cls; (void)channels;
    unsigned sz = lc3_decoder_size(dtUs, srHz);
    if (sz == 0) return 0;
    void *mem = malloc(sz);
    if (!mem) return 0;
    lc3_decoder_t dec = lc3_setup_decoder(dtUs, srHz, 0, mem);
    if (!dec) { free(mem); return 0; }
    return (jlong)(intptr_t)dec;
}

JNIEXPORT jint JNICALL
Java_com_even_kotlin_protocol_Lc3Decoder_nativeDecodeFrame(
        JNIEnv *env, jclass cls, jlong handle, jbyteArray input, jint inOff, jint frameBytes,
        jbyteArray output, jint outOff) {
    (void)cls;
    if (handle == 0 || input == NULL || output == NULL) return -1;
    lc3_decoder_t dec = (lc3_decoder_t)(intptr_t)handle;
    jbyte *in = (*env)->GetPrimitiveArrayCritical(env, input, NULL);
    if (!in) return -1;
    jbyte *out = (*env)->GetPrimitiveArrayCritical(env, output, NULL);
    if (!out) { (*env)->ReleasePrimitiveArrayCritical(env, input, in, JNI_ABORT); return -1; }
    int r = lc3_decode(dec, in + inOff, frameBytes, LC3_PCM_FORMAT_S16, out + outOff, 1);
    (*env)->ReleasePrimitiveArrayCritical(env, output, out, 0);
    (*env)->ReleasePrimitiveArrayCritical(env, input, in, JNI_ABORT);
    return r;
}

JNIEXPORT void JNICALL
Java_com_even_kotlin_protocol_Lc3Decoder_nativeDestroy(JNIEnv *env, jclass cls, jlong handle) {
    (void)env; (void)cls;
    if (handle != 0) free((void *)(intptr_t)handle);
}

JNIEXPORT jint JNICALL
Java_com_even_kotlin_protocol_Lc3Decoder_nativeFrameSamples(JNIEnv *env, jclass cls, jint dtUs, jint srHz) {
    (void)env; (void)cls;
    return lc3_frame_samples(dtUs, srHz);
}
