package expo.modules.evenadbbridge

import android.util.Log
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Localhost TCP JSON-lines socket for the ADB BLE bridge.
 *
 * It only moves lines: each non-blank request line goes to [Listener.onRequest]
 * with its client id, and JS parses it, runs the command against the app
 * session, and answers through [send]. Traffic events go out through [broadcast].
 * The socket binds 127.0.0.1 only, so the host reaches it through `adb forward`.
 *
 * Bounds: at most [MAX_CLIENTS] clients, request lines of at most [MAX_LINE_CHARS]
 * chars, and per client at most [MAX_QUEUED_TRAFFIC] queued traffic lines, dropping
 * the oldest. Replies are never dropped.
 */
internal object AdbBleBridgeServer {
  const val DEFAULT_PORT = 8765
  private const val TAG = "AdbBleBridge"
  private const val MAX_CLIENTS = 4
  private const val MAX_LINE_CHARS = 64 * 1024
  private const val MAX_QUEUED_TRAFFIC = 512

  interface Listener {
    fun onRequest(clientId: Int, line: String)
    fun onState(state: Map<String, Any?>)
  }

  private val listener = AtomicReference<Listener?>(null)

  val attached: Boolean get() = listener.get() != null

  fun attach(owner: Listener) {
    listener.set(owner)
  }

  /** Clears the listener only if [owner] still holds it, so a reloaded module's late destroy keeps the new one. */
  fun detach(owner: Listener): Boolean {
    return listener.compareAndSet(owner, null)
  }

  private val lock = Any()
  private val clients = ConcurrentHashMap<Int, Client>()
  private val nextClientId = AtomicInteger(1)
  @Volatile private var serverSocket: ServerSocket? = null
  @Volatile private var port = DEFAULT_PORT
  @Volatile private var error: String? = null

  fun state(): Map<String, Any?> = mapOf(
    "running" to (serverSocket != null),
    "port" to port,
    "clients" to clients.size,
    "error" to error
  )

  fun start(requestedPort: Int): Map<String, Any?> {
    synchronized(lock) {
      if (serverSocket != null) return state()
      port = requestedPort
      val socket = try {
        ServerSocket().apply {
          reuseAddress = true
          bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), requestedPort))
        }
      } catch (e: Exception) {
        error = "Failed to bind localhost:$requestedPort: ${e.message}"
        return notifyState()
      }
      error = null
      serverSocket = socket
      Thread({ acceptLoop(socket) }, "adb-ble-bridge").apply { isDaemon = true; start() }
      return notifyState()
    }
  }

  fun stop(): Map<String, Any?> {
    synchronized(lock) {
      val socket = serverSocket
      serverSocket = null
      error = null
      try {
        socket?.close()
      } catch (_: Exception) {
      }
      clients.values.toList().forEach { it.close() }
      clients.clear()
      return notifyState()
    }
  }

  fun send(clientId: Int, line: String) {
    clients[clientId]?.send(line, traffic = false)
  }

  fun broadcast(line: String) {
    clients.values.forEach { it.send(line, traffic = true) }
  }

  private fun notifyState(): Map<String, Any?> {
    val current = state()
    listener.get()?.onState(current)
    return current
  }

  private fun errorLine(code: String, message: String) =
    "{\"id\":null,\"ok\":false,\"code\":\"$code\",\"error\":\"$message\"}"

  private fun refuse(socket: Socket, line: String) {
    try {
      socket.getOutputStream().write("$line\n".toByteArray(Charsets.UTF_8))
      socket.getOutputStream().flush()
    } catch (_: Exception) {
    }
    try {
      socket.close()
    } catch (_: Exception) {
    }
  }

  private fun acceptLoop(socket: ServerSocket) {
    while (serverSocket === socket) {
      val accepted = try {
        socket.accept()
      } catch (_: Exception) {
        break
      }
      if (clients.size >= MAX_CLIENTS) {
        refuse(accepted, errorLine("too_many_clients", "at most $MAX_CLIENTS bridge clients"))
        continue
      }
      val client = Client(nextClientId.getAndIncrement(), accepted)
      clients[client.id] = client
      notifyState()
      Thread({ readLoop(socket, client) }, "adb-ble-client").apply { isDaemon = true; start() }
    }
  }

  private fun readLoop(socket: ServerSocket, client: Client) {
    try {
      while (serverSocket === socket && !client.closed) {
        val line = client.readLine() ?: break
        if (line.length > MAX_LINE_CHARS) {
          client.finish(errorLine("line_too_long", "request lines are limited to $MAX_LINE_CHARS chars"))
          break
        }
        if (line.isBlank()) continue
        listener.get()?.onRequest(client.id, line)
      }
    } catch (_: Exception) {
    } finally {
      client.finish()
      if (clients.remove(client.id) != null && serverSocket === socket) notifyState()
    }
  }

  private class Client(val id: Int, private val socket: Socket) {
    private val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
    private val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))
    private val lock = ReentrantLock()
    private val ready = lock.newCondition()
    private val outQueue = ArrayDeque<Outgoing>()
    private var queuedTraffic = 0
    private var finishing = false
    @Volatile var closed = false

    private class Outgoing(val line: String, val traffic: Boolean)

    init {
      Thread({ writeLoop() }, "adb-ble-writer").apply { isDaemon = true; start() }
    }

    /**
     * Reads one line of at most [MAX_LINE_CHARS] chars. A longer line returns its first
     * [MAX_LINE_CHARS] + 1 chars, which the caller rejects. Null at end of stream.
     */
    fun readLine(): String? {
      val line = StringBuilder()
      while (true) {
        val c = reader.read()
        if (c == -1) return if (line.isEmpty()) null else line.toString()
        if (c == '\n'.code) break
        line.append(c.toChar())
        if (line.length > MAX_LINE_CHARS) return line.toString()
      }
      if (line.endsWith('\r')) line.setLength(line.length - 1)
      return line.toString()
    }

    fun send(line: String, traffic: Boolean) = lock.withLock {
      if (closed || finishing) return
      if (traffic) {
        if (queuedTraffic >= MAX_QUEUED_TRAFFIC) dropOldestTraffic()
        queuedTraffic += 1
      }
      outQueue.addLast(Outgoing(line, traffic))
      ready.signal()
    }

    /** Stops taking lines, writes what is queued plus [lastLine], then closes. */
    fun finish(lastLine: String? = null) = lock.withLock {
      if (closed || finishing) return
      if (lastLine != null) outQueue.addLast(Outgoing(lastLine, traffic = false))
      finishing = true
      ready.signal()
    }

    private fun dropOldestTraffic() {
      val iterator = outQueue.iterator()
      while (iterator.hasNext()) {
        if (iterator.next().traffic) {
          iterator.remove()
          queuedTraffic -= 1
          return
        }
      }
    }

    private fun next(): Outgoing? = lock.withLock {
      while (!closed && !finishing && outQueue.isEmpty()) ready.await()
      if (closed) return null
      val line = outQueue.removeFirstOrNull() ?: return null
      if (line.traffic) queuedTraffic -= 1
      line
    }

    private fun writeLoop() {
      try {
        while (true) {
          val outgoing = next() ?: break
          writer.write(outgoing.line)
          writer.write("\n")
          writer.flush()
        }
      } catch (e: Exception) {
        if (!closed) Log.w(TAG, "send failed", e)
      } finally {
        close()
      }
    }

    fun close() {
      lock.withLock {
        if (closed) return
        closed = true
        outQueue.clear()
        ready.signal()
      }
      try {
        socket.close()
      } catch (_: Exception) {
      }
    }
  }
}
