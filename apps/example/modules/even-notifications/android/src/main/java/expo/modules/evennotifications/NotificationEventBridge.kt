package expo.modules.evennotifications

import java.util.ArrayDeque

/**
 * Bounded, in-process capture buffer for OS notification events.
 *
 * This keeps only raw captured event maps so JS owns filtering, duplicate
 * handling, the notification file protocol, and all product state. Nothing
 * here sends to a device or runs while the JS runtime is suspended.
 */
internal object NotificationEventBridge {
  private const val MAX_QUEUED_EVENTS = 64

  private val lock = Any()
  private val queue = ArrayDeque<Map<String, Any?>>()
  private var sequence = 0L
  private var dropped = 0L

  @Volatile
  var captureEnabled: Boolean = false

  fun capture(event: Map<String, Any?>) {
    if (!captureEnabled) return
    val withSequence: Map<String, Any?>
    synchronized(lock) {
      sequence += 1L
      withSequence = event + ("sequence" to sequence)
      if (queue.size >= MAX_QUEUED_EVENTS) {
        queue.removeFirst()
        dropped += 1L
      }
      queue.addLast(withSequence)
    }
    EvenNotificationsModule.emitCaptured(withSequence)
  }

  fun drain(): List<Map<String, Any?>> {
    synchronized(lock) {
      val copy = queue.toList()
      queue.clear()
      return copy
    }
  }

  /** Drops queued captures through [throughSequence], so a capture JS already handled live is not drained again. */
  fun ack(throughSequence: Long) {
    synchronized(lock) {
      while (queue.isNotEmpty() && (queue.first()["sequence"] as Long) <= throughSequence) {
        queue.removeFirst()
      }
    }
  }

  fun droppedCount(): Long = synchronized(lock) { dropped }
}
