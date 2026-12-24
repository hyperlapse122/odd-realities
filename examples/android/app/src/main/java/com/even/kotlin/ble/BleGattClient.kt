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
import kotlinx.coroutines.delay
import java.util.UUID

/**
 * One GATT connection: connect -> discover services -> enable notify CCCD(s)
 * -> request MTU -> ready. Writes are serialized and complete when
 * onCharacteristicWrite fires. A timeout fails the write and waits briefly for
 * the late callback before sending the next write, so a delayed callback can
 * never complete the following write's deferred.
 *
 * `rawNotifyUuid` (optional) enables a second, unframed notification stream
 * such as the G2 left arm's 6450/6402 LC3 mic stream.
 */
@SuppressLint("MissingPermission")
class BleGattClient(
    private val context: Context,
    private val device: BluetoothDevice,
    private val serviceUuid: UUID,
    private val writeUuid: UUID,
    private val notifyUuid: UUID,
    private val requestedMtu: Int,
    private val listener: Listener,
    private val rawNotifyUuid: UUID? = null,
    private val bondOnConnect: Boolean = false
) {
    interface Listener {
        fun onGattReady(client: BleGattClient, mtu: Int)
        fun onGattNotification(client: BleGattClient, data: ByteArray)
        fun onGattRawNotification(client: BleGattClient, data: ByteArray) {}
        fun onGattDisconnected(client: BleGattClient, reason: String)
        fun onGattError(client: BleGattClient, message: String)
    }

    private val handler = Handler(Looper.getMainLooper())
    private var gatt: BluetoothGatt? = null
    private var writeChar: BluetoothGattCharacteristic? = null
    private var notifyChar: BluetoothGattCharacteristic? = null
    private var rawNotifyChar: BluetoothGattCharacteristic? = null
    private var ready = false
    private var closed = false
    private var disconnectedNotified = false
    private var mainCccdDone = false
    private var rawCccdDone = true
    private var mtuRequested = false
    private var pendingWrite: CompletableDeferred<Boolean>? = null
    private var writeTimeout: Runnable? = null
    private val queue = ArrayDeque<Pair<ByteArray, CompletableDeferred<Boolean>>>()

    var mtu: Int = 0
        private set
    val isReady: Boolean get() = ready && !closed

    private val connectTimeout = Runnable {
        if (!ready && !closed) fail("Connection timeout")
    }
    private val cccdFallback = Runnable {
        if (!closed && !ready && (!mainCccdDone || !rawCccdDone)) {
            fail("Notification (CCCD) setup timeout")
        }
    }
    private val mtuFallback = Runnable {
        if (!closed && !ready) {
            // Negotiation did not answer: fall back to the default ATT MTU 23.
            finishReady(DEFAULT_MTU)
        }
    }

    /** Starts SMP bonding for devices whose firmware requires an encrypted link (Even R1). */
    fun ensureBond(): Boolean {
        return try {
            if (device.bondState == BluetoothDevice.BOND_BONDED) return true
            if (device.bondState == BluetoothDevice.BOND_BONDING) return false
            device.createBond()
        } catch (e: Exception) {
            listener.onGattError(this, "Bonding request failed: ${e.message}")
            false
        }
    }

    /** Waits for SMP bonding to finish, requesting createBond once if needed. */
    suspend fun awaitBond(timeoutMs: Long): Boolean {
        if (device.bondState == BluetoothDevice.BOND_BONDED) return true
        if (device.bondState == BluetoothDevice.BOND_NONE) ensureBond()
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            val bs = try { device.bondState } catch (_: Exception) { BluetoothDevice.BOND_NONE }
            if (bs == BluetoothDevice.BOND_BONDED) return true
            if (closed) return false
            delay(250)
        }
        return try { device.bondState == BluetoothDevice.BOND_BONDED } catch (_: Exception) { false }
    }

    /** Removes the OS bond (offline re-pairing); works via reflection across API levels. */
    fun removeBond(): Boolean {
        return try {
            val method = device.javaClass.getMethod("removeBond")
            method.invoke(device) as? Boolean ?: true
        } catch (_: Exception) {
            false
        }
    }

    fun connect() {
        handler.post {
            if (closed) return@post
            if (bondOnConnect) {
                try {
                    if (device.bondState == BluetoothDevice.BOND_NONE) device.createBond()
                } catch (_: Exception) {
                }
            }
            try {
                gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
                if (gatt == null) {
                    fail("Cannot start GATT connection")
                    return@post
                }
                handler.postDelayed(connectTimeout, 12000)
            } catch (e: Exception) {
                fail(e.message ?: "GATT connection error")
            }
        }
    }

    fun write(bytes: ByteArray): CompletableDeferred<Boolean> {
        val deferred = CompletableDeferred<Boolean>()
        handler.post {
            if (closed || !ready) {
                deferred.complete(false)
            } else {
                queue.addLast(bytes to deferred)
                pump()
            }
        }
        return deferred
    }

    fun disconnect() {
        handler.post {
            if (closed) return@post
            try {
                gatt?.disconnect()
            } catch (_: Exception) {
            }
            closeInternal("Disconnected")
        }
    }

    private fun pump() {
        if (closed || !ready || pendingWrite != null) return
        val next = queue.removeFirstOrNull() ?: return
        val ch = writeChar
        val g = gatt
        if (ch == null || g == null) {
            next.second.complete(false)
            pump()
            return
        }
        val (bytes, deferred) = next
        pendingWrite = deferred
        val started: Boolean = try {
            if (Build.VERSION.SDK_INT >= 33) {
                g.writeCharacteristic(ch, bytes, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) ==
                    BluetoothStatusCodes.SUCCESS
            } else {
                @Suppress("DEPRECATION")
                ch.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                @Suppress("DEPRECATION")
                ch.value = bytes
                @Suppress("DEPRECATION")
                g.writeCharacteristic(ch)
            }
        } catch (e: Exception) {
            false
        }
        if (!started) {
            pendingWrite = null
            deferred.complete(false)
            handler.post { pump() }
            return
        }
        val timeout = Runnable {
            if (pendingWrite === deferred) {
                pendingWrite = null
                deferred.complete(false)
                // Never resume with a write whose callback may still arrive: drop the
                // connection so the next session starts with a clean GATT callback stream.
                fail("BLE write response timeout")
            }
        }
        writeTimeout = timeout
        handler.postDelayed(timeout, 800)
    }

    private fun onWriteComplete(success: Boolean) {
        val d = pendingWrite ?: return
        pendingWrite = null
        writeTimeout?.let { handler.removeCallbacks(it) }
        writeTimeout = null
        if (!d.isCompleted) d.complete(success)
        pump()
    }

    private fun requestMtuNow() {
        if (closed || ready) return
        if (mtuRequested) return
        mtuRequested = true
        val g = gatt
        if (g == null) {
            fail("No GATT")
            return
        }
        val ok = try {
            g.requestMtu(requestedMtu)
        } catch (_: Exception) {
            false
        }
        if (!ok) {
            // requestMtu rejected: stay on the default ATT MTU 23.
            finishReady(DEFAULT_MTU)
        } else {
            handler.postDelayed(mtuFallback, 1500)
        }
    }

    private fun finishReady(negotiated: Int) {
        if (closed || ready) return
        ready = true
        mtu = if (negotiated > 0) negotiated else DEFAULT_MTU
        handler.removeCallbacks(connectTimeout)
        handler.removeCallbacks(cccdFallback)
        handler.removeCallbacks(mtuFallback)
        listener.onGattReady(this, mtu)
    }

    private fun fail(message: String) {
        if (closed) return
        listener.onGattError(this, message)
        closeInternal(null)
    }

    private fun closeInternal(reason: String?) {
        if (closed) return
        closed = true
        ready = false
        handler.removeCallbacksAndMessages(null)
        val g = gatt
        gatt = null
        try {
            g?.close()
        } catch (_: Exception) {
        }
        val pending = pendingWrite
        pendingWrite = null
        if (pending != null && !pending.isCompleted) pending.complete(false)
        while (queue.isNotEmpty()) {
            val q = queue.removeFirst()
            if (!q.second.isCompleted) q.second.complete(false)
        }
        if (reason != null && !disconnectedNotified) {
            disconnectedNotified = true
            listener.onGattDisconnected(this, reason)
        }
    }

    private fun enableNotify(g: BluetoothGatt, ch: BluetoothGattCharacteristic, isRaw: Boolean) {
        if (closed) return
        if (!g.setCharacteristicNotification(ch, true)) {
            fail(if (isRaw) "Microphone notification enable failed" else "Notification enable failed")
            return
        }
        val cccd = ch.getDescriptor(CCCD_UUID)
        if (cccd == null) {
            if (isRaw) rawCccdDone = true else mainCccdDone = true
            continueAfterCccd(g)
            return
        }
        val started = try {
            if (Build.VERSION.SDK_INT >= 33) {
                g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) ==
                    BluetoothStatusCodes.SUCCESS
            } else {
                @Suppress("DEPRECATION")
                cccd.value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
                @Suppress("DEPRECATION")
                g.writeDescriptor(cccd)
            }
        } catch (_: Exception) {
            false
        }
        if (!started) {
            fail(if (isRaw) "Microphone notification (CCCD) write start failed" else "Notification (CCCD) write start failed")
            return
        }
        if (!cccdTimerRunning) {
            cccdTimerRunning = true
            handler.postDelayed(cccdFallback, 2500)
        }
    }

    private var cccdTimerRunning = false

    private fun continueAfterCccd(g: BluetoothGatt) {
        if (closed || ready) return
        val raw = rawNotifyChar
        if (!mainCccdDone) return
        if (raw != null && !rawCccdDone) {
            enableNotify(g, raw, isRaw = true)
            return
        }
        handler.removeCallbacks(cccdFallback)
        cccdTimerRunning = false
        requestMtuNow()
    }

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            handler.post {
                if (closed) {
                    try {
                        g.close()
                    } catch (_: Exception) {
                    }
                    return@post
                }
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    try {
                        g.discoverServices()
                    } catch (e: Exception) {
                        fail("Service discovery request failed")
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED || status != BluetoothGatt.GATT_SUCCESS) {
                    val reason = when {
                        status == 133 -> "GATT 133 (connection failed/out of range)"
                        status == 8 -> "Connection timeout"
                        status != 0 -> "Disconnected (status=$status)"
                        else -> "Disconnected"
                    }
                    closeInternal(reason)
                }
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            handler.post {
                if (closed) return@post
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    fail("Service discovery failed ($status)")
                    return@post
                }
                val service = try {
                    g.getService(serviceUuid)
                } catch (_: Exception) {
                    null
                }
                if (service == null) {
                    fail("Required service not found: $serviceUuid")
                    return@post
                }
                val wc = service.getCharacteristic(writeUuid)
                val nc = service.getCharacteristic(notifyUuid)
                if (wc == null || nc == null) {
                    fail("Required characteristic not found (write=${wc != null}, notify=${nc != null})")
                    return@post
                }
                writeChar = wc
                notifyChar = nc
                if (rawNotifyUuid != null) {
                    val rc = try {
                        g.getService(RAW_RENDER_SERVICE_UUID)?.getCharacteristic(rawNotifyUuid)
                            ?: g.getService(serviceUuid)?.getCharacteristic(rawNotifyUuid)
                            ?: g.services.firstNotNullOfOrNull { it.getCharacteristic(rawNotifyUuid) }
                    } catch (_: Exception) {
                        null
                    }
                    if (rc == null) {
                        fail("Microphone stream characteristic not found: $rawNotifyUuid")
                        return@post
                    }
                    rawNotifyChar = rc
                    rawCccdDone = false
                } else {
                    rawCccdDone = true
                }
                mainCccdDone = false
                enableNotify(g, nc, isRaw = false)
            }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            handler.post {
                if (closed) return@post
                if (descriptor.characteristic?.uuid == notifyUuid) {
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        fail("Notification (CCCD) enable failed (status=$status)")
                        return@post
                    }
                    mainCccdDone = true
                    continueAfterCccd(g)
                } else if (rawNotifyUuid != null && descriptor.characteristic?.uuid == rawNotifyUuid) {
                    if (status != BluetoothGatt.GATT_SUCCESS) {
                        fail("Microphone notification (CCCD) enable failed (status=$status)")
                        return@post
                    }
                    rawCccdDone = true
                    continueAfterCccd(g)
                }
            }
        }

        override fun onMtuChanged(g: BluetoothGatt, newMtu: Int, status: Int) {
            handler.post {
                if (closed) return@post
                handler.removeCallbacks(mtuFallback)
                if (status == BluetoothGatt.GATT_SUCCESS && newMtu > 0) {
                    finishReady(newMtu)
                } else {
                    // Negotiation failed: use the default ATT MTU 23 (frame codec splits accordingly).
                    finishReady(DEFAULT_MTU)
                }
            }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
            handler.post {
                if (characteristic.uuid == writeUuid) {
                    onWriteComplete(status == BluetoothGatt.GATT_SUCCESS)
                }
            }
        }

        @Deprecated("Deprecated in Java")
        override fun onCharacteristicChanged(g: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT >= 33) return
            @Suppress("DEPRECATION")
            val value = characteristic.value?.copyOf() ?: return
            deliverNotification(characteristic.uuid, value)
        }

        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray
        ) {
            deliverNotification(characteristic.uuid, value.copyOf())
        }
    }

    private fun deliverNotification(uuid: UUID, value: ByteArray) {
        if (uuid == rawNotifyUuid) {
            handler.post {
                if (!closed) listener.onGattRawNotification(this, value)
            }
            return
        }
        if (uuid != notifyUuid) return
        handler.post {
            if (!closed) listener.onGattNotification(this, value)
        }
    }

    companion object {
        const val DEFAULT_MTU = 23
        val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        val RAW_RENDER_SERVICE_UUID: UUID =
            UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e6450")
    }
}
