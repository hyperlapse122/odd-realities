package com.even.kotlin.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.content.Context
import com.even.kotlin.model.DeviceClassifier
import com.even.kotlin.model.Side
import com.even.kotlin.protocol.EvenOta
import com.even.kotlin.protocol.G2OtaProto
import com.even.kotlin.protocol.R1DfuProto
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID

/**
 * G2 BLE OTA updater (DATA channel 1001/0001/0002 + control heartbeat 5401),
 * ported from the public repository evenRealities-webflasher's G2 BLE OTA implementation (analysis reference).
 *
 * Safety: validates the pinned EVENOTA bundle before any byte leaves the phone;
 * requires MTU >= 243; aborts on wrong side; never replays a block whose ACK
 * timed out (the whole component restarts from FILE_CHECK instead).
 */
class G2OtaUpdater(
    private val context: Context,
    private val log: (String, String) -> Unit,
    private val onProgress: (String, Int, String?) -> Unit
) {
    private val dataWrite = UUID.fromString(G2OtaProto.DATA_WRITE)
    private val ctrlWrite = UUID.fromString(G2OtaProto.CTRL_WRITE)
    private val dataService = UUID.fromString(G2OtaProto.DATA_SERVICE)
    private val dataNotify = UUID.fromString(G2OtaProto.DATA_NOTIFY)
    private val ctrlNotify = UUID.fromString(G2OtaProto.CTRL_NOTIFY)

    private class OtaFailure(message: String) : Exception(message)
    private class BlockTimeout(message: String) : Exception(message)

    @SuppressLint("MissingPermission")
    private fun verifySide(device: BluetoothDevice, expectedSide: String?) {
        val name = try { device.name ?: "" } catch (_: Exception) { "" }
        if (expectedSide == null) return
        val detected = DeviceClassifier.sideOf(name)
        if (detected == null) throw OtaFailure("Cannot determine G2 left/right (name='$name')")
        val expected = when (expectedSide.uppercase()) {
            "L", "LEFT" -> Side.LEFT
            "R", "RIGHT" -> Side.RIGHT
            else -> throw OtaFailure("Invalid G2 side argument: $expectedSide")
        }
        if (detected != expected) throw OtaFailure("This is the other G2 side (name='$name', expected=$expectedSide)")
    }

    suspend fun flash(device: BluetoothDevice, expectedSide: String?, bundle: EvenOta.Bundle): Result<Unit> {
        EvenOta.assertPinnedLatest(bundle)
        verifySide(device, expectedSide)
        var seq = 0
        val seqLock = Any()
        fun nextSeq(): Int = synchronized(seqLock) { seq = (seq + 1) and 0xFF; seq }
        var gatt: FirmwareGatt? = null
        var heartbeatJob: Job? = null
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            onProgress("Connecting G2 OTA", 0, null)
            gatt = FirmwareGatt(context, device, { _, _, _ -> })
            if (!gatt.connectConfigured(dataService, listOf(dataWrite, ctrlWrite), listOf(dataNotify, ctrlNotify), 247)) {
                throw OtaFailure("G2 OTA GATT connect/service/CCCD failed")
            }
            val effectiveMtu = gatt.mtu
            log("OTA", "G2 OTA connected MTU=$effectiveMtu, version=${bundle.version}, side=${expectedSide ?: "?"}")
            if (effectiveMtu - 3 < 240) {
                throw OtaFailure("MTU ${effectiveMtu} is below the OTA minimum (243)")
            }
            delay(2500) // 2.5s settle, matching reviewed webflasher session
            gatt.drainNotifications()

            heartbeatJob = scope.launch {
                while (true) {
                    delay(12_000)
                    val g = gatt ?: break
                    val hb = G2OtaProto.heartbeat(nextSeq())
                    for (frame in hb) {
                        if (!g.write(ctrlWrite, frame, withResponse = false, timeoutMs = 3000)) {
                            log("OTA", "G2 OTA heartbeat write failed")
                            break
                        }
                    }
                }
            }

            suspend fun awaitAck(expectedOpcode: Int, timeoutMs: Long): G2OtaProto.Ack? {
                val g = gatt ?: return null
                val deadline = System.currentTimeMillis() + timeoutMs
                while (true) {
                    val remaining = deadline - System.currentTimeMillis()
                    if (remaining <= 0) return null
                    val raw = g.nextNotification(remaining) ?: return null
                    val ack = G2OtaProto.parseAck(raw) ?: continue
                    if (ack.opcode != expectedOpcode) continue
                    return ack
                }
            }

            suspend fun writeFrames(frames: List<ByteArray>) {
                val g = gatt ?: throw OtaFailure("Not connected")
                for (frame in frames) {
                    if (!g.write(dataWrite, frame, withResponse = false, timeoutMs = 5000)) {
                        throw OtaFailure("OTA frame write failed")
                    }
                }
            }

            suspend fun sendControlAwait(opcode: Int, data: ByteArray, timeoutMs: Long): G2OtaProto.Ack {
                val g = gatt ?: throw OtaFailure("Not connected")
                g.drainNotifications()
                val s = nextSeq()
                writeFrames(G2OtaProto.control(opcode, data, s))
                return awaitAck(opcode, timeoutMs) ?: throw OtaFailure("ACK timeout opcode=$opcode")
            }

            suspend fun connectFresh() {
                heartbeatJob?.cancel(); heartbeatJob = null
                gatt?.disconnect()
                delay(500)
                val g = FirmwareGatt(context, device, { _, _, _ -> })
                gatt = g
                if (!g.connectConfigured(dataService, listOf(dataWrite, ctrlWrite), listOf(dataNotify, ctrlNotify), 247)) {
                    throw OtaFailure("OTA reconnect failed")
                }
                if (g.mtu - 3 < 240) throw OtaFailure("Reconnect MTU too low (${g.mtu})")
                delay(2500)
                g.drainNotifications()
                seq = 0
                heartbeatJob = scope.launch {
                    while (true) {
                        delay(12_000)
                        val gg = gatt ?: break
                        for (frame in G2OtaProto.heartbeat(nextSeq())) {
                            if (!gg.write(ctrlWrite, frame, withResponse = false, timeoutMs = 3000)) break
                        }
                    }
                }
            }

            // BEGIN: 3 attempts, each retry rebuilds the link and resets seq.
            var began = false
            for (attempt in 1..3) {
                try {
                    val ack = sendControlAwait(G2OtaProto.Op.BEGIN, ByteArray(0), 8000)
                    if (ack.status != G2OtaProto.Status.SUCCESS) throw OtaFailure("BEGIN status=${G2OtaProto.Status.label(ack.status)}")
                    began = true
                    break
                } catch (e: Exception) {
                    log("OTA", "G2 BEGIN failed (${attempt}/3): ${e.message}")
                    if (attempt == 3) throw OtaFailure("BEGIN failed: ${e.message}")
                    connectFresh()
                }
            }
            if (!began) throw OtaFailure("BEGIN failed")

            val components = bundle.components
            for ((ci, component) in components.withIndex()) {
                val compLabel = "${ci + 1}/${components.size} ${component.name}"
                var componentDone = false
                var attempt = 0
                while (!componentDone && attempt < 3) {
                    attempt++
                    try {
                        onProgress("G2 OTA $compLabel (attempt $attempt/3)", (ci * 100) / components.size, null)
                        val check = sendControlAwait(G2OtaProto.Op.FILE_CHECK, component.header, 8000)
                        if (check.status != G2OtaProto.Status.SUCCESS) {
                            throw OtaFailure("FILE_CHECK status=${G2OtaProto.Status.label(check.status)}")
                        }
                        val blocks = component.payload.toList().chunked(G2OtaProto.BLOCK_BYTES).map { it.toByteArray() }
                            .ifEmpty { listOf(ByteArray(0)) }
                        for ((bi, block) in blocks.withIndex()) {
                            var blockOk = false
                            var nakAttempts = 0
                            while (!blockOk) {
                                try {
                                    val g = gatt ?: throw OtaFailure("Not connected")
                                    g.drainNotifications()
                                    val s = nextSeq()
                                    writeFrames(G2OtaProto.block(block, s))
                                    val ack = awaitAck(G2OtaProto.Op.BLOCK, 4000)
                                        ?: throw BlockTimeout("block ACK timeout (${bi + 1}/${blocks.size})")
                                    if (ack.status != G2OtaProto.Status.SUCCESS) {
                                        nakAttempts++
                                        if (nakAttempts >= 3) throw BlockTimeout("block NAK 3 times (status=${G2OtaProto.Status.label(ack.status)})")
                                        log("OTA", "block NAK status=${G2OtaProto.Status.label(ack.status)} → resending same block (${nakAttempts}/3)")
                                        delay(80)
                                        continue
                                    }
                                    blockOk = true
                                    val pct = ((ci * 100) + ((bi + 1) * 100) / blocks.size) / components.size
                                    onProgress("G2 OTA $compLabel block ${bi + 1}/${blocks.size}", pct, null)
                                } catch (e: BlockTimeout) {
                                    throw e
                                } catch (e: Exception) {
                                    throw OtaFailure("block write failed: ${e.message}")
                                }
                            }
                        }
                        val end = sendControlAwait(G2OtaProto.Op.END, ByteArray(0), 8000)
                        if (end.status !in G2OtaProto.END_OK) {
                            throw OtaFailure("END status=${G2OtaProto.Status.label(end.status)}")
                        }
                        componentDone = true
                        log("OTA", "G2 component complete: $compLabel (END=${G2OtaProto.Status.label(end.status)}, blocks=${blocks.size})")
                        if (ci == components.lastIndex && (end.status == G2OtaProto.Status.UPDATING || end.status == G2OtaProto.Status.SYS_RESTART)) {
                            log("OTA", "Final component END=${G2OtaProto.Status.label(end.status)} → waiting 10s for reboot")
                            heartbeatJob?.cancel(); heartbeatJob = null
                            delay(10_000)
                        }
                    } catch (e: BlockTimeout) {
                        log("OTA", "$compLabel BLOCK timeout → restarting component from FILE_CHECK (${attempt}/3): ${e.message}")
                        if (attempt >= 3) throw OtaFailure("$compLabel failed: ${e.message}")
                    } catch (e: Exception) {
                        log("OTA", "$compLabel failed (${attempt}/3): ${e.message}")
                        if (attempt >= 3) throw OtaFailure("$compLabel failed: ${e.message}")
                    }
                }
            }
            onProgress("G2 OTA complete (disconnecting)", 100, null)
            log("OTA", "G2 OTA transfer complete: ${components.size} components. Saving and version checks require a glasses reboot")
            return Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val msg = e.message ?: "G2 OTA error"
            log("OTA", "G2 OTA failed: $msg")
            onProgress("G2 OTA failed", 0, msg)
            return Result.failure(e)
        } finally {
            heartbeatJob?.cancel()
            scope.cancel()
            gatt?.disconnect()
        }
    }
}

/**
 * R1 Nordic Secure DFU updater, ported from r1Dfu.js. The vendor application.dat
 * and application.bin are sent verbatim (do not regenerate the signed init packet).
 */
class R1DfuUpdater(
    private val context: Context,
    private val log: (String, String) -> Unit,
    private val onProgress: (String, Int, String?) -> Unit
) {
    private val dfuService = UUID.fromString(R1DfuProto.DFU_SERVICE)
    private val controlUuid = UUID.fromString(R1DfuProto.DFU_CONTROL)
    private val packetUuid = UUID.fromString(R1DfuProto.DFU_PACKET)
    private val buttonlessUuid = UUID.fromString(R1DfuProto.DFU_BUTTONLESS)

    private class DfuFailure(message: String) : Exception(message)
    private class CrcMismatch(message: String) : Exception(message)

    suspend fun flash(device: BluetoothDevice, app: ByteArray, dat: ByteArray): Result<Unit> {
        if (app.size != R1DfuProto.APPLICATION_SIZE) return Result.failure(DfuFailure("application.bin size mismatch (${app.size})"))
        if (dat.size != R1DfuProto.DAT_SIZE) return Result.failure(DfuFailure("application.dat size mismatch (${dat.size})"))
        if (EvenOta.sha256Hex(app) != R1DfuProto.APPLICATION_SHA256) return Result.failure(DfuFailure("application.bin SHA-256 mismatch"))
        if (EvenOta.sha256Hex(dat) != R1DfuProto.DAT_SHA256) return Result.failure(DfuFailure("application.dat SHA-256 mismatch"))
        var gatt: FirmwareGatt? = null
        try {
            onProgress("Connecting R1 DFU", 0, null)
            // First try application-mode buttonless entry.
            val appGatt = FirmwareGatt(context, device, { _, _, _ -> })
            gatt = appGatt
            val hasButtonless = appGatt.connectConfigured(dfuService, listOf(buttonlessUuid), listOf(buttonlessUuid), 23, timeoutMs = 8000)
            if (hasButtonless) {
                log("DFU", "R1 application mode detected → buttonless ENTER_BOOTLOADER")
                appGatt.armDisconnectWaiter()
                val sent = appGatt.write(buttonlessUuid, R1DfuProto.enterBootloaderPayload(), withResponse = true, timeoutMs = 5000)
                if (!sent) throw DfuFailure("buttonless enter command write failed")
                val dropped = appGatt.awaitDisconnect(15_000)
                if (!dropped) log("DFU", "no disconnect signal after buttonless — continuing")
                appGatt.disconnect()
                gatt = null
                delay(1200)
            } else {
                appGatt.disconnect()
                gatt = null
                delay(300)
            }
            // Connect bootloader (or already-bootloader device).
            val g = FirmwareGatt(context, device, { _, _, _ -> })
            gatt = g
            if (!g.connectConfigured(dfuService, listOf(controlUuid, packetUuid), listOf(controlUuid), 23, timeoutMs = 12000)) {
                throw DfuFailure("R1 DFU (FE59) service connection failed — check that the ring is paired")
            }
            log("DFU", "R1 DFU bootloader connected")

            suspend fun readResponse(expectedOp: Int, timeoutMs: Long = R1DfuProto.RESPONSE_TIMEOUT_MS): R1DfuProto.Response? {
                val deadline = System.currentTimeMillis() + timeoutMs
                while (true) {
                    val remaining = deadline - System.currentTimeMillis()
                    if (remaining <= 0) return null
                    val raw = g.nextNotification(remaining) ?: return null
                    val resp = R1DfuProto.parseResponse(raw) ?: continue
                    if (resp.op == 0x03 && expectedOp != R1DfuProto.Op.CALC_CRC) {
                        // PRN receipt arriving while waiting for another command: drop unless pending.
                        continue
                    }
                    if (resp.op == expectedOp) return resp
                }
            }

            suspend fun command(bytes: ByteArray, expectedOp: Int, timeoutMs: Long = R1DfuProto.RESPONSE_TIMEOUT_MS): R1DfuProto.Response {
                g.drainNotifications()
                val sent = g.write(controlUuid, bytes, withResponse = true, timeoutMs = 5000)
                if (!sent) throw DfuFailure("DFU control point write failed (op=${bytes[0].toInt() and 0xFF})")
                val resp = readResponse(expectedOp, timeoutMs) ?: throw DfuFailure("DFU response timeout (op=$expectedOp)")
                if (!resp.ok) throw DfuFailure("DFU error op=$expectedOp status=${resp.status}")
                return resp
            }

            suspend fun select(type: Int): R1DfuProto.SelectResult {
                val resp = command(R1DfuProto.selectPayload(type), R1DfuProto.Op.SELECT)
                return R1DfuProto.parseSelectResult(resp) ?: throw DfuFailure("SELECT response parse failed")
            }
            suspend fun create(type: Int, size: Int) {
                command(R1DfuProto.createObjectPayload(type, size), R1DfuProto.Op.CREATE)
            }
            suspend fun calcCrc(): Pair<Int, Long> {
                val resp = command(R1DfuProto.calcCrcPayload(), R1DfuProto.Op.CALC_CRC)
                return R1DfuProto.parseCalcCrcResult(resp) ?: throw DfuFailure("CALC_CRC response parse failed")
            }
            suspend fun execute() {
                command(R1DfuProto.executePayload(), R1DfuProto.Op.EXECUTE)
            }
            suspend fun setPrn(interval: Int) {
                command(R1DfuProto.setPrnPayload(interval), R1DfuProto.Op.SET_PRN)
            }

            suspend fun writePackets(source: ByteArray, from: Int, to: Int, prn: Int, progressLabel: String, basePct: Int) {
                val packets = R1DfuProto.packets(source, from, to)
                var count = 0
                for (pkt in packets) {
                    count++
                    val boundary = prn > 0 && count % prn == 0
                    if (boundary) g.drainNotifications()
                    val ok = g.write(packetUuid, pkt, withResponse = false, timeoutMs = 5000)
                    if (!ok) throw DfuFailure("DFU packet write failed")
                    if (boundary) {
                        val resp = readResponse(R1DfuProto.Op.CALC_CRC, 10_000)
                            ?: throw DfuFailure("PRN receipt timeout")
                        if (!resp.ok) throw DfuFailure("PRN receipt failed status=${resp.status}")
                        val receipt = R1DfuProto.parseReceipt(resp)
                            ?: throw DfuFailure("PRN receipt parse failed")
                        val (off, crc) = receipt
                        val covered = minOf(count * R1DfuProto.PACKET_BYTES, to - from)
                        val expectedOff = from + covered
                        if (off != expectedOff) {
                            throw DfuFailure("PRN offset mismatch offset=$off expected=$expectedOff")
                        }
                        if (off !in 0..source.size || R1DfuProto.crc32(source, off) != crc) {
                            throw DfuFailure("PRN CRC mismatch offset=$off")
                        }
                    }
                    if (count % 160 == 0) {
                        val pct = basePct + (count * 8 / maxOf(1, packets.size))
                        onProgress(progressLabel, pct, null)
                    }
                }
            }

            // Initial command object (application.dat)
            onProgress("R1 DFU init packets", 1, null)
            setPrn(0)
            val selCmd = select(R1DfuProto.ObjType.COMMAND)
            if (selCmd.maxSize < dat.size) throw DfuFailure("init object maxSize ${selCmd.maxSize} < ${dat.size}")
            val cmdResume = selCmd.offset > 0 && selCmd.offset <= dat.size &&
                R1DfuProto.crc32(dat, selCmd.offset) == selCmd.crc
            if (cmdResume) {
                if (selCmd.offset == dat.size) {
                    execute()
                } else {
                    writePackets(dat, selCmd.offset, dat.size, 0, "R1 DFU init packets", 1)
                    val (off, crc) = calcCrc()
                    if (off != dat.size || crc != R1DfuProto.crc32(dat)) throw DfuFailure("init CRC mismatch")
                    execute()
                }
                log("DFU", "R1 init object resume complete (offset=${selCmd.offset})")
            } else {
                create(R1DfuProto.ObjType.COMMAND, dat.size)
                writePackets(dat, 0, dat.size, 0, "R1 DFU init packets", 1)
                val (off, crc) = calcCrc()
                if (off != dat.size || crc != R1DfuProto.crc32(dat)) throw DfuFailure("init CRC mismatch offset=$off")
                execute()
                log("DFU", "R1 init object transfer complete")
            }
            onProgress("Preparing R1 DFU app image", 2, null)
            setPrn(R1DfuProto.PRN_INTERVAL)

            // Data object(s)
            val firstSel = select(R1DfuProto.ObjType.DATA)
            val maxSize = firstSel.maxSize.takeIf { it > 0 } ?: 4096
            var offset = firstSel.offset
            if (offset > app.size) throw DfuFailure("DFU offset ${firstSel.offset} > ${app.size}")
            if (offset > 0 && R1DfuProto.crc32(app, offset) != firstSel.crc) {
                offset = if (offset % maxSize == 0) offset - maxSize else offset - (offset % maxSize)
                if (offset < 0) offset = 0
                log("DFU", "R1 DFU CRC mismatch → rewinding to object start ${offset}")
            } else if (offset > 0 && offset % maxSize == 0 && offset < app.size) {
                // The previous object is complete but its EXECUTE ack was lost.
                execute()
                log("DFU", "R1 boundary offset=$offset resending EXECUTE")
            } else if (offset == app.size) {
                execute()
                onProgress("R1 DFU complete", 100, null)
                log("DFU", "R1 DFU already complete — exiting after EXECUTE")
                return Result.success(Unit)
            }

            val resumeCrcMatches = firstSel.crc == R1DfuProto.crc32(app, offset)
            if (!resumeCrcMatches && offset > 0) {
                val remainder = offset % maxSize
                offset = if (remainder == 0) maxOf(0, offset - maxSize) else offset - remainder
                log("DFU", "R1 DFU CRC mismatch → rewinding to object start ${offset}")
            } else if (resumeCrcMatches && offset == app.size && offset > 0) {
                execute()
                onProgress("R1 DFU complete", 100, null)
                log("DFU", "R1 DFU already complete — exiting after EXECUTE")
                return Result.success(Unit)
            } else if (resumeCrcMatches && offset > 0 && offset % maxSize == 0) {
                execute()
                log("DFU", "R1 boundary offset=$offset resending EXECUTE")
            } else if (resumeCrcMatches && offset % maxSize != 0) {
                val boundary = minOf(app.size, offset + (maxSize - (offset % maxSize)))
                writePackets(app, offset, boundary, R1DfuProto.PRN_INTERVAL, "R1 DFU resume check", 2 + (offset * 96 / app.size))
                val (off, crc) = calcCrc()
                if (off != boundary || crc != R1DfuProto.crc32(app, boundary)) {
                    throw DfuFailure("resume object CRC mismatch off=$off/${boundary}")
                }
                offset = boundary
                execute()
                log("DFU", "R1 DFU resumed at ${offset}B")
            }

            while (offset < app.size) {
                val end = minOf(offset + maxSize, app.size)
                var success = false
                var lastError: Exception? = null
                for (attempt in 1..R1DfuProto.OBJECT_ATTEMPTS) {
                    try {
                        create(R1DfuProto.ObjType.DATA, end - offset)
                        if (offset == 0) delay(R1DfuProto.FIRST_DATA_OBJECT_SETTLE_MS)
                        val label = "R1 DFU app ${end}/${app.size}"
                        writePackets(app, offset, end, R1DfuProto.PRN_INTERVAL, label, 2 + (offset * 96 / app.size))
                        val (off, crc) = calcCrc()
                        val expectedCrc = R1DfuProto.crc32(app, end)
                        if (off != end || crc != expectedCrc) {
                            throw CrcMismatch("object CRC mismatch off=$off/${end} crc=${"%08x".format(crc)}/${"%08x".format(expectedCrc)}")
                        }
                        success = true
                        break
                    } catch (e: CrcMismatch) {
                        lastError = e
                        log("DFU", "R1 data object failed (${attempt}/${R1DfuProto.OBJECT_ATTEMPTS}): ${e.message}")
                        if (attempt >= R1DfuProto.OBJECT_ATTEMPTS) throw DfuFailure(e.message ?: "object CRC mismatch")
                        delay(R1DfuProto.OBJECT_RETRY_SETTLE_MS)
                    }
                }
                if (!success) throw DfuFailure(lastError?.message ?: "R1 data object failed")
                execute()
                offset = end
                onProgress("R1 DFU app ${offset}/${app.size}", 2 + (offset * 96 / app.size), null)
            }
            onProgress("R1 DFU complete (ring restarting)", 100, null)
            log("DFU", "R1 DFU transfer complete — the ring restarts and returns to application mode")
            return Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val msg = e.message ?: "R1 DFU error"
            log("DFU", "R1 DFU failed: $msg")
            onProgress("R1 DFU failed", 0, msg)
            return Result.failure(e)
        } finally {
            gatt?.disconnect()
        }
    }
}
