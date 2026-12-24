package com.even.kotlin.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/**
 * Minimal raw GATT transport for firmware update sessions (G2 OTA and R1 DFU).
 * Unlike BleGattClient it allows writing to arbitrary characteristics and does
 * not impose the normal app service layout.
 */
@SuppressLint("MissingPermission")
class FirmwareGatt(
    private val context: Context,
    private val device: BluetoothDevice,
    private val onNotification: (FirmwareGatt, UUID, ByteArray) -> Unit,
    private val onDisconnected: (FirmwareGatt, String) -> Unit = { _, _ -> }
) {
    private val handler = Handler(Looper.getMainLooper())
    private var gatt: BluetoothGatt? = null
    private val chars = mutableMapOf<UUID, BluetoothGattCharacteristic>()
    private val notifyQueue = Channel<ByteArray>(Channel.UNLIMITED)
    private var readyDeferred: CompletableDeferred<Boolean>? = null
    private var disconnectedDeferred: CompletableDeferred<String>? = null
    private var pendingWrite: CompletableDeferred<Boolean>? = null
    private var pendingMtu: CompletableDeferred<Int>? = null
    private var pendingSubscribes = 0
    private var closed = false
    private val writeMutex = Mutex()

    var mtu: Int = 23
        private set
    var isConnected: Boolean = false
        private set

    suspend fun connect(
        servicesToDiscover: List<UUID>, writeUuids: List<UUID>, notifyUuids: List<UUID>,
        requestMtu: Int = 247, timeoutMs: Long = 12000
    ): Boolean {
        closed = false
        val ready = CompletableDeferred<Boolean>()
        readyDeferred = ready
        handler.post {
            try {
                gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
                if (gatt == null) {
                    ready.complete(false)
                    return@post
                }
            } catch (e: Exception) {
                ready.complete(false)
            }
        }
        val ok = withTimeoutOrNull(timeoutMs) { ready.await() } ?: false
        if (!ok) {
            disconnect()
            return false
        }
        // Store service filter list in a temp property used during discovery.
        return true
    }

    private var wantedServices: List<UUID> = emptyList()
    private var wantedWrites: List<UUID> = emptyList()
    private var wantedNotifies: List<UUID> = emptyList()
    private var wantedMtu: Int = 247

    suspend fun connectConfigured(
        serviceUuid: UUID, writeUuids: List<UUID>, notifyUuids: List<UUID>,
        requestMtu: Int = 247, timeoutMs: Long = 12000
    ): Boolean {
        wantedServices = listOf(serviceUuid)
        wantedWrites = writeUuids
        wantedNotifies = notifyUuids
        wantedMtu = requestMtu
        closed = false
        val ready = CompletableDeferred<Boolean>()
        readyDeferred = ready
        handler.post {
            try {
                gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
                if (gatt == null) ready.complete(false)
            } catch (e: Exception) {
                ready.complete(false)
            }
        }
        val ok = withTimeoutOrNull(timeoutMs) { ready.await() } ?: false
        if (!ok) {
            disconnect()
        }
        return ok
    }

    /** Registers the disconnect waiter before triggering a command that drops the link. */
    fun armDisconnectWaiter() {
        disconnectedDeferred = CompletableDeferred()
    }

    /** Waits for the GATT link to drop; used when leaving application mode via buttonless DFU. */
    suspend fun awaitDisconnect(timeoutMs: Long): Boolean {
        val d = disconnectedDeferred ?: CompletableDeferred<String>().also { disconnectedDeferred = it }
        return withTimeoutOrNull(timeoutMs) { d.await() } != null
    }

    fun getCharacteristic(uuid: UUID): BluetoothGattCharacteristic? = chars[uuid]

    suspend fun write(
        charUuid: UUID, data: ByteArray, withResponse: Boolean = false, timeoutMs: Long = 5000
    ): Boolean = writeMutex.withLock {
        val deferred = CompletableDeferred<Boolean>()
        handler.post {
            if (closed || !isConnected) {
                deferred.complete(false)
                return@post
            }
            val ch = chars[charUuid]
            val g = gatt
            if (ch == null || g == null) {
                deferred.complete(false)
                return@post
            }
            pendingWrite = deferred
            try {
                val started: Boolean = if (Build.VERSION.SDK_INT >= 33) {
                    val type = if (withResponse) BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                    else BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                    g.writeCharacteristic(ch, data, type) == BluetoothStatusCodes.SUCCESS
                } else {
                    @Suppress("DEPRECATION")
                    ch.writeType = if (withResponse) BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
                    else BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                    @Suppress("DEPRECATION")
                    ch.value = data
                    @Suppress("DEPRECATION")
                    g.writeCharacteristic(ch)
                }
                if (!started) {
                    pendingWrite = null
                    deferred.complete(false)
                }
            } catch (e: Exception) {
                pendingWrite = null
                deferred.complete(false)
            }
        }
        val ok = withTimeoutOrNull(timeoutMs) { deferred.await() } ?: false
        if (!ok) {
            handler.post { if (pendingWrite === deferred) pendingWrite = null }
        }
        ok
    }

    suspend fun nextNotification(timeoutMs: Long): ByteArray? =
        withTimeoutOrNull(timeoutMs) { notifyQueue.receive() }

    fun drainNotifications() {
        while (true) {
            val r = notifyQueue.tryReceive()
            if (r.isFailure) break
        }
    }

    fun disconnect() {
        handler.post {
            closed = true
            isConnected = false
            try { gatt?.disconnect() } catch (_: Exception) {}
            try { gatt?.close() } catch (_: Exception) {}
            gatt = null
            chars.clear()
        }
    }

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            handler.post {
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    isConnected = true
                    try { g.discoverServices() } catch (_: Exception) { readyDeferred?.complete(false) }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    isConnected = false
                    pendingWrite?.complete(false); pendingWrite = null
                    readyDeferred?.complete(false)
                    val d = disconnectedDeferred
                    disconnectedDeferred = null
                    if (d != null && !d.isCompleted) d.complete("disconnected status=$status")
                    if (!closed) onDisconnected(this@FirmwareGatt, "disconnected status=$status")
                    try { g.close() } catch (_: Exception) {}
                }
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            handler.post {
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    readyDeferred?.complete(false)
                    return@post
                }
                chars.clear()
                for (service in g.services) {
                    for (ch in service.characteristics) chars[ch.uuid] = ch
                }
                val missing = (wantedWrites + wantedNotifies).filter { it !in chars }
                if (missing.isNotEmpty()) {
                    readyDeferred?.complete(false)
                    return@post
                }
                // Enable notifications.
                val toSubscribe = wantedNotifies.filter { chars[it]?.properties?.and(BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0 }
                pendingSubscribes = toSubscribe.size
                if (toSubscribe.isEmpty()) {
                    requestMtuThenReady(g)
                } else {
                    for (uuid in toSubscribe) {
                        val ch = chars[uuid]!!
                        try {
                            g.setCharacteristicNotification(ch, true)
                            val cccd = ch.getDescriptor(UUID.fromString("00002902-0000-1000-8000-00805f9b34fb"))
                            if (cccd != null) {
                                val value = if (ch.properties and BluetoothGattCharacteristic.PROPERTY_INDICATE != 0)
                                    BluetoothGattDescriptor.ENABLE_INDICATION_VALUE else BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                                val startedDesc: Boolean = if (Build.VERSION.SDK_INT >= 33) {
                                    g.writeDescriptor(cccd, value) == BluetoothStatusCodes.SUCCESS
                                } else {
                                    @Suppress("DEPRECATION")
                                    cccd.value = value
                                    @Suppress("DEPRECATION")
                                    g.writeDescriptor(cccd)
                                }
                                if (!startedDesc) pendingSubscribes--
                            } else {
                                pendingSubscribes--
                            }
                        } catch (_: Exception) {
                            pendingSubscribes--
                        }
                    }
                    if (pendingSubscribes <= 0) requestMtuThenReady(g)
                }
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            handler.post {
                pendingSubscribes--
                if (pendingSubscribes <= 0) requestMtuThenReady(g)
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, newMtu: Int, status: Int) {
            handler.post {
                if (status == BluetoothGatt.GATT_SUCCESS) mtu = newMtu
                pendingMtu?.complete(mtu)
                pendingMtu = null
                readyDeferred?.let { if (!it.isCompleted) it.complete(true) }
            }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
            handler.post {
                pendingWrite?.complete(status == BluetoothGatt.GATT_SUCCESS)
                pendingWrite = null
            }
        }

        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray) {
            handler.post {
                notifyQueue.trySend(value.copyOf())
                onNotification(this@FirmwareGatt, characteristic.uuid, value.copyOf())
            }
        }

        @Deprecated("Deprecated in API 33")
        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            @Suppress("DEPRECATION")
            val value = characteristic.value ?: return
            handler.post {
                notifyQueue.trySend(value.copyOf())
                onNotification(this@FirmwareGatt, characteristic.uuid, value.copyOf())
            }
        }
    }

    private fun requestMtuThenReady(g: BluetoothGatt) {
        if (wantedMtu <= 23 || Build.VERSION.SDK_INT < 21) {
            readyDeferred?.let { if (!it.isCompleted) it.complete(true) }
            return
        }
        try {
            pendingMtu = CompletableDeferred()
            val started = g.requestMtu(wantedMtu)
            if (!started) {
                pendingMtu = null
                readyDeferred?.let { if (!it.isCompleted) it.complete(true) }
            } else {
                handler.postDelayed({
                    val p = pendingMtu
                    pendingMtu = null
                    if (p != null && !p.isCompleted) p.complete(mtu)
                    readyDeferred?.let { if (!it.isCompleted) it.complete(true) }
                }, 2500)
            }
        } catch (_: Exception) {
            pendingMtu = null
            readyDeferred?.let { if (!it.isCompleted) it.complete(true) }
        }
    }
}
