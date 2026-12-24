package com.even.kotlin.debug

import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue

/** Error carrying a stable machine-readable code for the adb BLE bridge. */
class BridgeError(val code: String, message: String) : Exception(message)

/**
 * Localhost TCP JSON-lines bridge that shares the app's existing BLE connections
 * for packet/protocol debugging.
 *
 * It does NOT open its own BluetoothGatt connection. Instead [Host] exposes the
 * app's live G2 R/L and R1 clients: connection snapshots, raw writes through the
 * app's write queues, and the app log. The controller pushes every app TX/RX
 * frame into [emitTraffic], which is broadcast to connected bridge clients.
 *
 * Requests: {"id":1,"cmd":"..."}\n
 * Replies:  {"id":1,"ok":true,"result":...}\n
 * Events:   {"event":"traffic","ts":..., "direction":"tx"|"rx", "role":"g2"|"g2_left"|"r1", ...}\n
 */
class AdbBleBridge(
    val port: Int,
    private val listener: Listener,
    private val host: Host
) {
    interface Listener {
        fun onBridgeState(running: Boolean, port: Int, clients: Int, error: String?)
    }

    interface Host {
        /** Adapter, permission, scanning, and shared connection snapshot. */
        fun snapshot(): Map<String, Any?>

        /** Live app connections that can be shared/targeted by role. */
        fun connections(): List<Map<String, Any?>>

        /** Recent app protocol logs (newest first). */
        fun logs(limit: Int): List<Map<String, Any?>>

        /**
         * Write raw bytes through an existing app connection, respecting the
         * app's per-transport write mutex. Returns result fields or throws [BridgeError].
         */
        suspend fun sendRaw(role: String, data: ByteArray): Map<String, Any?>
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val clients = CopyOnWriteArrayList<BridgeClient>()
    @Volatile private var running = false
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null

    fun start(): Boolean {
        if (running) return true
        val ss = try {
            ServerSocket().apply {
                reuseAddress = true
                bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port))
            }
        } catch (e: Exception) {
            notifyState(false, "Failed to bind localhost:$port: ${e.message}")
            scope.cancel()
            return false
        }
        serverSocket = ss
        running = true
        val t = Thread({ acceptLoop(ss) }, "adb-ble-bridge")
        t.isDaemon = true
        acceptThread = t
        t.start()
        notifyState(true, null)
        return true
    }

    fun stop() {
        if (!running && serverSocket == null) {
            notifyState(false, null)
            return
        }
        running = false
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        acceptThread?.interrupt()
        acceptThread = null
        clients.toList().forEach { it.close() }
        clients.clear()
        mainHandler.post {
            listener.onBridgeState(false, port, 0, null)
            scope.cancel()
        }
    }

    fun hasClients(): Boolean = clients.isNotEmpty()

    /** Push one app TX/RX frame to all connected bridge clients as a `traffic` event. */
    fun emitTraffic(
        direction: String,
        role: String,
        data: ByteArray,
        summary: String,
        address: String? = null,
        serviceUuid: String? = null,
        characteristicUuid: String? = null
    ) {
        if (clients.isEmpty()) return
        val fields = LinkedHashMap<String, Any?>()
        fields["event"] = "traffic"
        fields["ts"] = System.currentTimeMillis()
        fields["direction"] = direction
        fields["role"] = role
        fields["address"] = address
        fields["service"] = serviceUuid
        fields["characteristic"] = characteristicUuid
        fields["len"] = data.size
        fields["data"] = bytesToHex(data)
        fields["summary"] = summary
        broadcastMap(fields)
    }

    private fun notifyState(runningState: Boolean, error: String?) {
        val update = Runnable {
            if (runningState == running) listener.onBridgeState(runningState, port, clients.size, error)
        }
        if (Looper.myLooper() == Looper.getMainLooper()) update.run() else mainHandler.post(update)
    }

    private fun acceptLoop(ss: ServerSocket) {
        while (running) {
            val socket = try {
                ss.accept()
            } catch (_: IOException) {
                break
            } catch (_: Exception) {
                break
            }
            val client = BridgeClient(socket)
            clients.add(client)
            notifyState(true, null)
            Thread({ clientLoop(client) }, "adb-ble-client").apply { isDaemon = true; start() }
        }
    }

    private fun clientLoop(client: BridgeClient) {
        try {
            while (running && !client.closed) {
                val line = client.reader.readLine() ?: break
                if (line.isBlank()) continue
                val parsed = try {
                    MiniJson.parse(line)
                } catch (e: Exception) {
                    client.send(errorMap(null, "parse_error", e.message ?: "invalid json"))
                    continue
                }
                val raw = parsed as? Map<*, *>
                if (raw == null) {
                    client.send(errorMap(null, "bad_request", "request must be a JSON object"))
                    continue
                }
                val req = raw.entries.associate { it.key.toString() to it.value }
                val id = req["id"]
                val cmd = req["cmd"] as? String
                if (cmd.isNullOrBlank()) {
                    client.send(errorMap(id, "bad_request", "missing cmd"))
                    continue
                }
                mainHandler.post { handleRequest(client, id, cmd, req) }
            }
        } catch (_: Exception) {
        } finally {
            client.close()
            clients.remove(client)
            if (running) notifyState(true, null)
        }
    }

    private inner class BridgeClient(socket: Socket) {
        private val socketRef = socket
        val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
        private val writer = BufferedWriter(OutputStreamWriter(socket.getOutputStream(), Charsets.UTF_8))
        private val outQueue = LinkedBlockingQueue<Any>()
        private val closeSentinel = Any()
        @Volatile var closed = false

        init {
            Thread({
                try {
                    while (true) {
                        val item = outQueue.take()
                        if (item === closeSentinel) break
                        writer.write(item as String)
                        writer.write("\n")
                        writer.flush()
                    }
                } catch (e: Exception) {
                    if (!closed) Log.w(TAG, "send failed", e)
                } finally {
                    close()
                }
            }, "adb-ble-writer").apply { isDaemon = true; start() }
        }

        fun send(value: Any?) {
            if (closed) return
            val line = try {
                MiniJson.stringify(value)
            } catch (e: Exception) {
                Log.w(TAG, "serialize failed", e)
                return
            }
            outQueue.offer(line)
        }

        fun close() {
            if (closed) return
            closed = true
            outQueue.offer(closeSentinel)
            try {
                socketRef.close()
            } catch (_: Exception) {
            }
        }
    }

    private fun okMap(id: Any?, result: Any?): Map<String, Any?> =
        mapOf("id" to id, "ok" to true, "result" to result)

    private fun errorMap(id: Any?, code: String, message: String): Map<String, Any?> =
        mapOf("id" to id, "ok" to false, "code" to code, "error" to message)

    private fun respond(client: BridgeClient, id: Any?, result: Any?) = client.send(okMap(id, result))
    private fun fail(client: BridgeClient, id: Any?, code: String, message: String) =
        client.send(errorMap(id, code, message))

    private fun broadcastMap(fields: Map<String, Any?>) {
        clients.toList().forEach { it.send(fields) }
    }

    private fun Map<String, Any?>.str(key: String): String? = this[key] as? String
    private fun Map<String, Any?>.longArg(key: String): Long? = (this[key] as? Number)?.toLong()

    private fun handleRequest(client: BridgeClient, id: Any?, cmd: String, req: Map<String, Any?>) {
        when (cmd) {
            "ping" -> respond(client, id, "pong")
            "status" -> {
                val result = LinkedHashMap<String, Any?>()
                result["running"] = running
                result["port"] = port
                result["clients"] = clients.size
                result.putAll(host.snapshot())
                respond(client, id, result)
            }
            "connections" -> respond(client, id, mapOf("connections" to host.connections()))
            "logs" -> {
                val limit = (req.longArg("limit") ?: 50L).toInt().coerceIn(1, 300)
                respond(client, id, mapOf("logs" to host.logs(limit)))
            }
            "send" -> handleSend(client, id, req)
            else -> fail(client, id, "unknown_command", "unknown cmd: $cmd (supported: ping, status, connections, logs, send)")
        }
    }

    private fun handleSend(client: BridgeClient, id: Any?, req: Map<String, Any?>) {
        val role = (req.str("role") ?: req.str("target") ?: req.str("channel"))?.trim()
        if (role.isNullOrBlank()) {
            fail(client, id, "missing_arg", "role is required (g2, g2_left, r1)")
            return
        }
        val hex = req.str("data") ?: ""
        val bytes = hexToBytes(hex)
        if (bytes == null) {
            fail(client, id, "bad_hex", "data must be an even-length hex string")
            return
        }
        if (bytes.isEmpty()) {
            fail(client, id, "empty_data", "data to send is empty")
            return
        }
        scope.launch {
            try {
                val result = host.sendRaw(role, bytes)
                respond(client, id, result)
            } catch (e: BridgeError) {
                fail(client, id, e.code, e.message ?: "error")
            } catch (e: Exception) {
                fail(client, id, "write_failed", e.message ?: "send failed")
            }
        }
    }

    companion object {
        private const val TAG = "AdbBleBridge"

        fun bytesToHex(bytes: ByteArray): String = bytes.joinToString("") { "%02x".format(it.toInt() and 0xFF) }

        fun hexToBytes(hex: String): ByteArray? {
            val clean = hex.trim().replace(" ", "").replace(":", "").replace("-", "")
            if (clean.length % 2 != 0) return null
            if (clean.isEmpty()) return ByteArray(0)
            if (!clean.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
            return ByteArray(clean.length / 2) { i ->
                clean.substring(i * 2, i * 2 + 2).toInt(16).toByte()
            }
        }
    }
}
