package com.even.kotlin.protocol

import java.security.MessageDigest

/**
 * DashboardExt (0x1F) widget layout upload support for firmware 2.5.0.14.
 *
 * Official flow (`DashboardLayoutConfigSyncToGlassHelper.syncDashboardLayoutConfigOwned`):
 *   0 APP_REQUEST_PB_FILE_INFO   AppRequestPbFileInfo{(1) cmd}
 *   1 OS_RESPONSE_PB_FILE_INFO   OsResponsePbFileInfo{(1) isPbFileExist,(2) pbFileVersion,(3) pbFileHashCode}
 *   2 APP_REQUEST_UPGRADE        AppRequestUpgradePbFile{...}
 *   3 OS_RESPONSE_UPGRADE_CMD    OsResponseUpgradePbFile{1 status}
 *   4 OS_NOTIFY_PB_FILE_TRANSMIT_START (device push) OsNotifyPbFileTransmitStart{1 cmd}
 *   5 APP_SEND_PB_FILE_DATA      AppSendPbFileData{1 sessionId,2 totalSize,3 compressMode,4 fragmentIndex,5 fragmentPacketSize,6 rawData}
 *   6 OS_RECEIVE_PB_FILE_DATA    OsResponsePbFileData{1 sessionId,2 totalSize,3 compressMode,4 fragmentIndex,5 fragmentPacketSize,6 OsStatus}
 *   7 OS_NOITFY_PB_FILE_UPDATE_SUCCESS (device push) OsNotifyPbFileUpdate{1 cmd}
 *
 * The payload file is `DashboardExtLayoutConfigureFile` (schema idx 116):
 *   1 pbFileVersion (string), 2 pbFileHashCode (string), 3 pos (watchface_pos),
 *   4 widgetCount (int), 6 repeated widgetSeq (widget_component_seq),
 *   7 watchfaceLayout, 8 repeated userExtCfg.
 *
 * Enums:
 *   watchface_pos: 0 LEFT, 1 CENTER, 2 RIGHT
 *   widget_component_seq: 0 NEWS, 1 STOCK, 2 SCHEDULE, 3 HEALTH, 4 QUICKLIST, 6 NOTE, 7 USER_EXT
 *   watchfaceComponentList: 0 NONE,1 TEMPERATURE,2 SUNSET,3 NEXTRAIN,4 NOTIFICATION,
 *                           5 HEARTRATE,6 STEPS,7 CALORIES,8 BLOOD_OXYGEN,9 SLEEP
 *
 * Fragment data size in the official helper is 4094 bytes (0xFFE); fragments are
 * acknowledged one by one via command 6 with OsStatus 0.
 */
object DashboardExtLayout {
    const val CMD_REQUEST_INFO = 0
    const val CMD_RESPONSE_INFO = 1
    const val CMD_REQUEST_UPGRADE = 2
    const val CMD_RESPONSE_UPGRADE = 3
    const val CMD_NOTIFY_TRANSMIT_START = 4
    const val CMD_SEND_PB_FILE_DATA = 5
    const val CMD_RESPONSE_PB_FILE_DATA = 6
    const val CMD_NOTIFY_UPDATE_SUCCESS = 7
    const val CMD_WIDGET_CTX_UPDATE = 8
    const val CMD_WIDGET_CTX_RESPONSE = 9

    const val FRAGMENT_DATA_SIZE = 4094
    const val COMPRESS_NONE = 0

    const val POS_LEFT = 0
    const val POS_CENTER = 1
    const val POS_RIGHT = 2

    const val WIDGET_NEWS = 0
    const val WIDGET_STOCK = 1
    const val WIDGET_SCHEDULE = 2
    const val WIDGET_HEALTH = 3
    const val WIDGET_QUICKLIST = 4
    const val WIDGET_NOTE = 6
    const val WIDGET_USER_EXT = 7

    const val WATCHFACE_NONE = 0
    const val WATCHFACE_TEMPERATURE = 1
    const val WATCHFACE_SUNSET = 2
    const val WATCHFACE_NEXTRAIN = 3
    const val WATCHFACE_NOTIFICATION = 4
    const val WATCHFACE_HEARTRATE = 5
    const val WATCHFACE_STEPS = 6
    const val WATCHFACE_CALORIES = 7
    const val WATCHFACE_BLOOD_OXYGEN = 8
    const val WATCHFACE_SLEEP = 9

    fun widgetName(seq: Int): String = when (seq) {
        WIDGET_NEWS -> "News"; WIDGET_STOCK -> "Stocks"; WIDGET_SCHEDULE -> "Schedule"
        WIDGET_HEALTH -> "Health"; WIDGET_QUICKLIST -> "Quicklist"; WIDGET_NOTE -> "Note"
        WIDGET_USER_EXT -> "User widget"; else -> "Widget $seq"
    }

    data class UserExtWidget(
        val name: String = "Custom widget",
        val widgetPositionIndex: Int = 0,
        val userExtIndex: Int = 0,
        val containerType: Int = 0,
        val mini: Boolean = true,
        val layoutX: Int = 0,
        val layoutY: Int = 0,
        val layoutHeight: Int = 32,
        val layoutLength: Int = 144,
        val iconRawData: ByteArray = ByteArray(0),
        val setupStatus: Int = 0
    )

    data class WatchfaceLayout(
        val clockType: Int = 0,
        val leftSelect: Int = WATCHFACE_TEMPERATURE,
        val rightSelect: Int = WATCHFACE_NOTIFICATION,
        val alignIndex: Int = 0,
        val dateEn: Int = 1,
        val temperatureEn: Int = 1,
        val worldClockCnt: Int = 0
    )

    data class LayoutFile(
        val pbFileVersion: String = "1.0.0",
        val pbFileHashCode: String = "",
        val pos: Int = POS_CENTER,
        val widgetSeq: List<Int> = listOf(
            WIDGET_NEWS, WIDGET_SCHEDULE, WIDGET_HEALTH, WIDGET_QUICKLIST, WIDGET_NOTE, WIDGET_USER_EXT
        ),
        val watchfaceLayout: WatchfaceLayout = WatchfaceLayout(),
        val userExtCfg: List<UserExtWidget> = listOf(UserExtWidget())
    ) {
        val widgetCount: Int get() = widgetSeq.size
    }

    fun encodeWatchfaceLayout(w: WatchfaceLayout): ByteArray = ProtoWriter().apply {
        message(1, ProtoWriter().apply {
            intAlways(1, w.clockType)
            intAlways(2, w.leftSelect)
            intAlways(3, w.rightSelect)
        }.toByteArray())
        message(2, ProtoWriter().apply {
            intAlways(1, w.alignIndex)
            intAlways(2, w.clockType)
            intAlways(3, w.dateEn)
        }.toByteArray())
        message(3, ProtoWriter().apply {
            intAlways(1, w.alignIndex)
            intAlways(2, w.dateEn)
            intAlways(3, w.temperatureEn)
        }.toByteArray())
        message(4, ProtoWriter().apply {
            intAlways(1, w.alignIndex)
            intAlways(2, w.worldClockCnt)
        }.toByteArray())
    }.toByteArray()

    private fun encodeWidgetObject(c: UserExtWidget, expand: Boolean): ByteArray = ProtoWriter().apply {
        intAlways(1, c.widgetPositionIndex)
        intAlways(2, c.userExtIndex)
        intAlways(3, c.containerType)
        intAlways(4, c.layoutX)
        intAlways(5, c.layoutY)
        intAlways(6, c.layoutHeight)
        intAlways(7, c.layoutLength)
    }.toByteArray().let { base ->
        if (expand) ProtoWriter().apply {
            message(3, base)
        }.toByteArray().let { wrapper ->
            // expand_widget_object is field 3 of UserExtLayoutConfigure
            wrapper
        } else base
    }

    private fun encodeUserExt(c: UserExtWidget): ByteArray = ProtoWriter().apply {
        bytesAlways(1, c.name.toByteArray(Charsets.UTF_8))
        if (c.iconRawData.isNotEmpty()) bytesAlways(4, c.iconRawData)
        intAlways(5, c.setupStatus)
        intAlways(6, c.widgetPositionIndex)
        val obj = ProtoWriter().apply {
            intAlways(1, c.widgetPositionIndex)
            intAlways(2, c.userExtIndex)
            intAlways(3, c.containerType)
            intAlways(4, c.layoutX)
            intAlways(5, c.layoutY)
            intAlways(6, c.layoutHeight)
            intAlways(7, c.layoutLength)
        }.toByteArray()
        if (c.mini) message(2, obj) else message(3, obj)
    }.toByteArray()

    private fun encodeWithHash(f: LayoutFile, hash: String): ByteArray = ProtoWriter().apply {
        bytesAlways(1, f.pbFileVersion.toByteArray(Charsets.UTF_8))
        bytesAlways(2, hash.toByteArray(Charsets.UTF_8))
        intAlways(3, f.pos)
        intAlways(4, f.widgetCount)
        if (f.widgetSeq.isNotEmpty()) packedVarints(6, f.widgetSeq)
        message(7, encodeWatchfaceLayout(f.watchfaceLayout))
        f.userExtCfg.forEach { message(8, encodeUserExt(it)) }
    }.toByteArray()

    /**
     * Serializes the layout file. The embedded pbFileHashCode is the SHA-256 hex of
     * the file serialized with an empty hash field, so the same value can be compared
     * by the device/helper against the version+hash reported in OS_RESPONSE_PB_FILE_INFO.
     */
    fun encodeWithoutHash(f: LayoutFile): ByteArray = encodeWithHash(f, "")

    fun encode(f: LayoutFile): ByteArray {
        val base = encodeWithoutHash(f)
        val hash = if (f.pbFileHashCode.isNotBlank()) f.pbFileHashCode else sha256Hex(base)
        return encodeWithHash(f, hash)
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xFF) }

    data class ParsedLayout(
        val version: String, val hash: String, val pos: Int, val widgetCount: Int,
        val widgetSeq: List<Int>, val userExtNames: List<String>, val watchfacePresent: Boolean
    )

    fun parse(bytes: ByteArray): ParsedLayout {
        val r = ProtoReader(bytes)
        val pos = r.int(3) ?: POS_CENTER
        val count = r.int(4) ?: 0
        // repeated widgetSeq may be packed (wire 2) or unpacked (wire 0)
        val seq = r.repeatedInts(6)
        val names = r.messages(8).map { it.bytes(1)?.toString(Charsets.UTF_8) ?: "" }
        return ParsedLayout(
            version = r.bytes(1)?.toString(Charsets.UTF_8) ?: "",
            hash = r.bytes(2)?.toString(Charsets.UTF_8) ?: "",
            pos = pos, widgetCount = count, widgetSeq = seq,
            userExtNames = names, watchfacePresent = r.has(7)
        )
    }

    fun fragments(file: ByteArray, maxData: Int = FRAGMENT_DATA_SIZE): List<ByteArray> {
        if (file.isEmpty()) return emptyList()
        val out = mutableListOf<ByteArray>()
        var off = 0
        while (off < file.size) {
            val end = minOf(file.size, off + maxData)
            out.add(file.copyOfRange(off, end))
            off = end
        }
        return out
    }
}
