package expo.modules.evenaudio

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val SAMPLE_RATE = 16_000
private const val CHUNK_BYTES = SAMPLE_RATE * 2 / 10 // 100 ms of mono PCM16
private const val STOP_JOIN_MS = 2_000L

private fun failure(code: String, message: String): Map<String, Any> =
  mapOf("ok" to false, "code" to code, "message" to message)

/**
 * Phone microphone capture as 16 kHz mono PCM16. One capture at a time; every exit path
 * (stop, read failure, silencing by the system, module destroy) stops and releases the
 * AudioRecord before anything else is reported.
 */
class EvenAudioModule : Module() {
  private val lock = Any()
  private var capture: Capture? = null

  override fun definition() = ModuleDefinition {
    Name("EvenAudio")
    Events("onPcm", "onEnded")

    AsyncFunction("getPermission") { promise: Promise -> permission(promise, ask = false) }
    AsyncFunction("requestPermission") { promise: Promise -> permission(promise, ask = true) }
    AsyncFunction("start") { start() }
    AsyncFunction("stop") { mapOf("wasRunning" to stopCapture()) }

    OnDestroy { stopCapture() }
  }

  private fun context(): Context? = try {
    appContext.reactContext
  } catch (_: Throwable) {
    null
  }

  private fun permission(promise: Promise, ask: Boolean) {
    val permissions = appContext.permissions
    if (permissions == null) {
      promise.resolve(failure("unavailable", "Expo permissions service is not available"))
      return
    }
    val listener = PermissionsResponseListener { result ->
      val status = result[Manifest.permission.RECORD_AUDIO]?.status?.status
      promise.resolve(
        if (status == null) failure("unavailable", "RECORD_AUDIO permission status is missing")
        else mapOf("ok" to true, "permission" to status)
      )
    }
    try {
      if (ask) permissions.askForPermissions(listener, Manifest.permission.RECORD_AUDIO)
      else permissions.getPermissions(listener, Manifest.permission.RECORD_AUDIO)
    } catch (error: Throwable) {
      promise.resolve(failure("unavailable", "RECORD_AUDIO permission request failed: ${error.message}"))
    }
  }

  private fun start(): Map<String, Any> = synchronized(lock) {
    if (capture != null) return failure("already_running", "Phone microphone capture is already running")
    val context = context() ?: return failure("unavailable", "React context is not available")
    if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)) {
      return failure("unavailable", "This device has no microphone")
    }
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      return failure("permission_denied", "RECORD_AUDIO permission is not granted")
    }
    val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (minBuffer <= 0) return failure("unavailable", "16 kHz mono PCM16 capture is not supported (minBufferSize=$minBuffer)")
    val record = try {
      AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION,
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
        maxOf(minBuffer, CHUNK_BYTES * 2)
      )
    } catch (error: SecurityException) {
      return failure("permission_denied", "AudioRecord refused RECORD_AUDIO: ${error.message}")
    } catch (error: IllegalArgumentException) {
      return failure("unavailable", "AudioRecord rejected 16 kHz mono PCM16: ${error.message}")
    }
    if (record.state != AudioRecord.STATE_INITIALIZED) {
      record.release()
      return failure("unavailable", "AudioRecord failed to initialize")
    }
    try {
      record.startRecording()
    } catch (error: IllegalStateException) {
      record.release()
      return failure("unavailable", "AudioRecord.startRecording failed: ${error.message}")
    }
    if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
      record.release()
      return failure("unavailable", "The microphone is held by another app")
    }
    val started = Capture(record, context.getSystemService(AudioManager::class.java))
    capture = started
    started.begin()
    return mapOf("ok" to true)
  }

  private fun stopCapture(): Boolean {
    val current = synchronized(lock) { capture.also { capture = null } } ?: return false
    current.release()
    return true
  }

  /** Ends [ended] from its own reader or callback, unless stop already claimed it. */
  private fun end(ended: Capture, code: String, message: String) {
    val claimed = synchronized(lock) {
      (capture === ended).also { if (it) capture = null }
    }
    if (!claimed) return
    ended.release()
    sendEvent("onEnded", mapOf("code" to code, "message" to message))
  }

  private inner class Capture(private val record: AudioRecord, private val audioManager: AudioManager?) {
    @Volatile private var running = true
    private val reader = Thread(::readLoop, "EvenAudioCapture")
    private val silencedCallback = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) SilencedCallback() else null

    fun begin() {
      if (silencedCallback != null) audioManager?.registerAudioRecordingCallback(silencedCallback, Handler(Looper.getMainLooper()))
      reader.start()
    }

    fun release() {
      running = false
      if (silencedCallback != null) audioManager?.unregisterAudioRecordingCallback(silencedCallback)
      record.stop()
      if (Thread.currentThread() !== reader) reader.join(STOP_JOIN_MS)
      record.release()
    }

    private fun readLoop() {
      val buffer = ByteArray(CHUNK_BYTES)
      var sequence = 0
      while (running) {
        var filled = 0
        while (running && filled < CHUNK_BYTES) {
          val read = record.read(buffer, filled, CHUNK_BYTES - filled)
          if (read < 0) {
            if (running) end(this, "interrupted", "AudioRecord.read failed with code $read")
            return
          }
          filled += read
        }
        if (!running) return
        sendEvent("onPcm", mapOf("sequence" to sequence, "pcmBase64" to Base64.encodeToString(buffer, Base64.NO_WRAP)))
        sequence += 1
      }
    }

    private inner class SilencedCallback : AudioManager.AudioRecordingCallback() {
      override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        val mine = configs.firstOrNull { it.clientAudioSessionId == record.audioSessionId } ?: return
        if (mine.isClientSilenced) {
          end(this@Capture, "interrupted", "Android silenced this app's microphone (another app or the background policy took it)")
        }
      }
    }
  }
}
