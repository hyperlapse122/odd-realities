package com.even.kotlin.protocol

/**
 * EvenHub protocol (service 0xE0): `evenhub_main_msg_ctx` (26 fields).
 *
 * Schema and enum values were extracted from the official 2.5.0 app
 * (`even_connect/g2/proto/generated/EvenHub/EvenHub.pb.dart`, blutter asm)
 * and cross-checked against g2-kit-unofficial's generated EvenHub_pb.ts and
 * G2CC BTSnoop captures.
 *
 * Command table (Cmd value):
 *   0  create page          1  create ack
 *   2  device event         3  image raw data
 *   4  image ack            5  text update
 *   6  text ack             7  rebuild page
 *   8  rebuild ack          9  shutdown
 *   10 shutdown ack         11 private event
 *   12 heartbeat            13 heartbeat ack
 *   14 private system event 15 audio control (AudioCtrCmd)
 *   16 audio response       17 menu startup notify
 *   18 menu startup failed  19 open IMU
 *   20 IMU response         21 menu startup response
 *   22 menu item click      23/24/25/26 menu subitem switch
 */
object EvenHubCmd {
    const val CREATE_PAGE = 0
    const val CREATE_PAGE_ACK = 1
    const val DEVICE_EVENT = 2
    const val IMAGE_RAW_DATA = 3
    const val IMAGE_RAW_DATA_ACK = 4
    const val TEXT_UPDATE = 5
    const val TEXT_UPDATE_ACK = 6
    const val REBUILD_PAGE = 7
    const val REBUILD_PAGE_ACK = 8
    const val SHUTDOWN = 9
    const val SHUTDOWN_ACK = 10
    const val PRIVATE_EVENT = 11
    const val HEARTBEAT = 12
    const val HEARTBEAT_ACK = 13
    const val PRIVATE_SYSTEM_EVENT = 14
    const val AUDIO_CTR = 15
    const val AUDIO_CTR_ACK = 16
    const val MENU_STARTUP_NOTIFY = 17
    const val MENU_STARTUP_RESPONSE = 18
    const val OPEN_IMU = 19
    const val IMU_ACK = 20
    const val MENU_ITEM_CLICK = 21
    const val MENU_SUBITEM_SWITCH_REQUEST = 22
    const val MENU_SUBITEM_SWITCH_RESPONSE = 23
}

data class SysEvent(
    val eventType: Int,
    val eventSource: Int?,
    val widgetId: Int? = null,
    val sessionId: Int? = null,
    val exitReason: Int? = null,
    val imuX: Double? = null,
    val imuY: Double? = null,
    val imuZ: Double? = null
)

data class ListEvent(val containerId: Int, val containerName: String, val selectedName: String?, val selectedIndex: Int?, val eventType: Int?)
data class TextEvent(val containerId: Int, val containerName: String, val eventType: Int?)

data class EvenHubEvent(
    val cmd: Int,
    val magic: Int,
    val sysEvent: SysEvent? = null,
    val listEvent: ListEvent? = null,
    val textEvent: TextEvent? = null,
    /** Raw value carried by the response field (for ack payloads this is EvenHub_ErrorCode_List). */
    val responseError: Int? = null,
    val responseField: Int? = null,
    val audioEnabled: Int? = null,
    val imuEnabled: Int? = null,
    val menuWidgetId: Int? = null,
    val menuClickItemId: Int? = null,
    val menuSubParentId: Int? = null,
    val menuSubItemId: Int? = null,
    val menuSubIndex: Int? = null,
    val menuSubStatus: Int? = null,
    val menuResponseErrorString: String? = null
) {
    /** True when the response field carries the per-command success code. */
    val isSuccess: Boolean
        get() {
            val f = responseField ?: return false
            val v = responseError ?: return false
            return when (f) {
                19 -> v == 1 // AudioResCmd.AudioStat == 1
                21 -> v == 0 // MenuStartUpResPonse.errorCode == 0 (field 21)
                23 -> v != -1 // IMU_CtrlCmd_Response.IMUReportEnStatus != -1
                26 -> v == 0 // MenuSubItemSwitchResponse.Status == 0
                else -> v == EvenHubProto.successCodeForField(f)
            }
        }
}

object EvenHubProto {
    const val PAGE_WIDGET_ID = 10000
    const val NAV_CONTAINER_ID = 1
    const val BODY_CONTAINER_ID = 2

    /** EvenHub_ErrorCode_List success codes (confirmed from official app enum objects). */
    fun successCodeForField(field: Int): Int = when (field) {
        4 -> 0    // APP_REQUEST_CREATE_PAGE_SUCCESS
        6 -> 4    // APP_REQUEST_UPGRADE_IMAGE_RAW_DATA_SUCCESS
        8 -> 6    // APP_REQUEST_REBUILD_PAGE_SUCCESS
        10 -> 8   // APP_REQUEST_UPGRADE_TEXT_DATA_SUCCESS
        12 -> 10  // APP_REQUEST_UPGRADE_SHUTDOWN_SUCCESS
        15 -> 12  // APP_REQUEST_UPGRADE_HEARTBEAT_PACKET_SUCCESS
        else -> 0
    }

    private fun textContainer(
        x: Int, y: Int, width: Int, height: Int,
        borderWidth: Int, borderColor: Int, borderRadius: Int, padding: Int,
        id: Int, name: String, eventCapture: Boolean, content: String,
        textColor: Int? = null, zOrder: Int? = null
    ): ByteArray = ProtoWriter().apply {
        intAlways(1, x)
        intAlways(2, y)
        intAlways(3, width)
        intAlways(4, height)
        intAlways(5, borderWidth)
        intAlways(6, borderColor)
        intAlways(7, borderRadius)
        intAlways(8, padding)
        intAlways(9, id)
        stringAlways(10, name)
        intAlways(11, if (eventCapture) 1 else 0)
        stringAlways(12, content)
        if (zOrder != null) intAlways(13, zOrder)
        if (textColor != null) intAlways(14, textColor)
    }.toByteArray()

    private fun wrapper(cmd: Int, magic: Int, field: Int, body: ByteArray): ByteArray =
        ProtoWriter().apply {
            intAlways(1, cmd)
            intAlways(2, magic)
            message(field, body)
        }.toByteArray()

    fun wrapperRaw(cmd: Int, magic: Int, field: Int?, body: ByteArray?): ByteArray =
        ProtoWriter().apply {
            intAlways(1, cmd)
            intAlways(2, magic)
            if (field != null && body != null) message(field, body)
        }.toByteArray()

    /** createStartUpPageContainer: two text regions, same proven layout as the official app. */
    fun createPage(title: String, body: String): ByteArray {
        val nav = textContainer(
            x = 0, y = 0, width = 576, height = 44,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 4,
            id = NAV_CONTAINER_ID, name = "nav", eventCapture = false, content = title
        )
        val content = textContainer(
            x = 0, y = 44, width = 576, height = 244,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 8,
            id = BODY_CONTAINER_ID, name = "body", eventCapture = true, content = body
        )
        val create = ProtoWriter().apply {
            intAlways(1, 2)
            message(3, nav)
            message(3, content)
            intAlways(5, PAGE_WIDGET_ID)
        }.toByteArray()
        return wrapper(EvenHubCmd.CREATE_PAGE, 0, 3, create)
    }

    fun createPage(title: String, body: String, magic: Int): ByteArray {
        val nav = textContainer(
            x = 0, y = 0, width = 576, height = 44,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 4,
            id = NAV_CONTAINER_ID, name = "nav", eventCapture = false, content = title
        )
        val content = textContainer(
            x = 0, y = 44, width = 576, height = 244,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 8,
            id = BODY_CONTAINER_ID, name = "body", eventCapture = true, content = body
        )
        val create = ProtoWriter().apply {
            intAlways(1, 2)
            message(3, nav)
            message(3, content)
            intAlways(5, PAGE_WIDGET_ID)
        }.toByteArray()
        return wrapper(EvenHubCmd.CREATE_PAGE, magic, 3, create)
    }

    fun textUpdate(body: String, magic: Int = 0, containerId: Int = BODY_CONTAINER_ID, name: String = "body"): ByteArray {
        val upgrade = ProtoWriter().apply {
            intAlways(1, containerId)
            stringAlways(2, name)
            stringAlways(5, body)
        }.toByteArray()
        return wrapper(EvenHubCmd.TEXT_UPDATE, magic, 9, upgrade)
    }

    fun textUpdateWithOffset(
        body: String, magic: Int = 0, containerId: Int = BODY_CONTAINER_ID, name: String = "body",
        offset: Int = 0, length: Int? = null, textColor: Int? = null
    ): ByteArray {
        val upgrade = ProtoWriter().apply {
            intAlways(1, containerId)
            stringAlways(2, name)
            intAlways(3, offset)
            if (length != null) intAlways(4, length)
            stringAlways(5, body)
            if (textColor != null) intAlways(6, textColor)
        }.toByteArray()
        return wrapper(EvenHubCmd.TEXT_UPDATE, magic, 9, upgrade)
    }

    fun shutdown(magic: Int = 0, exitMode: Int = 0): ByteArray {
        val sd = ProtoWriter().apply { intAlways(1, exitMode) }.toByteArray()
        return wrapper(EvenHubCmd.SHUTDOWN, magic, 11, sd)
    }

    fun heartbeat(cnt: Int, magic: Int = 0): ByteArray {
        val hb = ProtoWriter().apply { intAlways(1, cnt) }.toByteArray()
        return wrapper(EvenHubCmd.HEARTBEAT, magic, 14, hb)
    }

    /** Cmd=15 AudioCtrCmd { AudoFuncEn: 1 start / 0 stop } (g2-kit audio.ts, official schema field 18). */
    fun audioCtr(enable: Boolean, magic: Int): ByteArray {
        val body = ProtoWriter().apply { intAlways(1, if (enable) 1 else 0) }.toByteArray()
        return wrapper(EvenHubCmd.AUDIO_CTR, magic, 18, body)
    }

    /** Cmd=19 IMU_CtrlCmd { IMUReportEn, reportFrq(ms, 100..1000) } (field 22). */
    fun imuCtrl(enable: Boolean, reportFrqMs: Int, magic: Int): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, if (enable) 1 else 0)
            intAlways(2, reportFrqMs)
        }.toByteArray()
        return wrapper(EvenHubCmd.OPEN_IMU, magic, 22, body)
    }

    /** Cmd=18 response to MenuStartUpEvent: field 21 {1 errorCode, 2 errorString}. */
    fun menuStartupResponse(magic: Int, errorCode: Int = 0, errorString: String = ""): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, errorCode)
            if (errorString.isNotEmpty()) stringAlways(2, errorString)
        }.toByteArray()
        return wrapper(EvenHubCmd.MENU_STARTUP_RESPONSE, magic, 21, body)
    }

    /** Cmd=23 MenuSubItemSwitchResponse { ParentItemID, SubItemID, Status } (field 26). */
    fun menuSubItemSwitchResponse(parentId: Int, subItemId: Int, status: Int, magic: Int): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, parentId)
            intAlways(2, subItemId)
            intAlways(3, status)
        }.toByteArray()
        return wrapper(EvenHubCmd.MENU_SUBITEM_SWITCH_RESPONSE, magic, 26, body)
    }

    /**
     * Cmd=3 ImageRawDataUpdate (field 5):
     * {1 ContainerID, 2 ContainerName, 3 MapSessionId, 4 MapTotalSize,
     *  5 CompressMode, 6 MapFragmentIndex, 7 MapFragmentPacketSize, 8 MapRawData}.
     * The official 2.5.0 app omits field 5 for uncompressed (mode 0) frames.
     */
    fun imageRawData(
        magic: Int, containerId: Int, containerName: String, mapSessionId: Int,
        mapTotalSize: Int, compressMode: Int, fragmentIndex: Int, fragmentPacketSize: Int,
        data: ByteArray
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, containerId)
            stringAlways(2, containerName)
            intAlways(3, mapSessionId)
            intAlways(4, mapTotalSize)
            if (compressMode != 0) intAlways(5, compressMode)
            intAlways(6, fragmentIndex)
            intAlways(7, fragmentPacketSize)
            bytesAlways(8, data)
        }.toByteArray()
        return wrapper(EvenHubCmd.IMAGE_RAW_DATA, magic, 5, body)
    }

    /** Image container property (field 4 in create/rebuild page). */
    fun imageContainer(
        x: Int, y: Int, width: Int, height: Int, containerId: Int, name: String, zOrder: Int? = null
    ): ByteArray = ProtoWriter().apply {
        intAlways(1, x); intAlways(2, y); intAlways(3, width); intAlways(4, height)
        intAlways(5, containerId); stringAlways(6, name)
        if (zOrder != null) intAlways(7, zOrder)
    }.toByteArray()

    data class MenuItem(val name: String, val itemId: Int, val position: Int, val subItems: List<SubItem> = emptyList(), val checkedIndex: Int? = null)
    data class SubItem(val name: String, val itemId: Int)

    fun menuContainer(items: List<MenuItem>): ByteArray = ProtoWriter().apply {
        items.forEach { item ->
            message(1, ProtoWriter().apply {
                stringAlways(1, item.name)
                intAlways(2, item.itemId)
                intAlways(3, item.position)
                item.subItems.forEach { sub ->
                    message(4, ProtoWriter().apply {
                        stringAlways(1, sub.name); intAlways(2, sub.itemId)
                    }.toByteArray())
                }
                if (item.checkedIndex != null) intAlways(5, item.checkedIndex)
            }.toByteArray())
        }
    }.toByteArray()

    data class PageImage(val x: Int, val y: Int, val width: Int, val height: Int, val id: Int, val name: String)

    /**
     * Creates an image page: a nav text region (required by firmware for image pages)
     * plus 1..4 image containers. Title text sits in a 32px strip at the top; image
     * tiles occupy the remaining 576x256 lens area (typically 2x2 tiles of 288x128).
     */
    fun createImagePage(title: String, images: List<PageImage>, widgetId: Int = PAGE_WIDGET_ID, sessionId: Int = 0, magic: Int = 0): ByteArray {
        require(images.size in 1..4) { "1..4 image containers required" }
        val nav = textContainer(
            x = 0, y = 0, width = 576, height = 32,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 2,
            id = NAV_CONTAINER_ID, name = "nav", eventCapture = true, content = title
        )
        val create = ProtoWriter().apply {
            intAlways(1, 1 + images.size)
            message(3, nav)
            images.forEach { img -> message(4, imageContainer(img.x, img.y, img.width, img.height, img.id, img.name)) }
            intAlways(5, widgetId)
            if (sessionId != 0) intAlways(7, sessionId)
        }.toByteArray()
        return wrapper(EvenHubCmd.CREATE_PAGE, magic, 3, create)
    }

    /** Creates a native-menu page: nav text + MenuObject(field 6). */
    fun createMenuPage(title: String, items: List<MenuItem>, widgetId: Int = PAGE_WIDGET_ID, sessionId: Int = 0, magic: Int = 0): ByteArray {
        val nav = textContainer(
            x = 0, y = 0, width = 576, height = 44,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 4,
            id = NAV_CONTAINER_ID, name = "nav", eventCapture = true, content = title
        )
        val create = ProtoWriter().apply {
            intAlways(1, 1)
            message(3, nav)
            message(6, menuContainer(items))
            intAlways(5, widgetId)
            if (sessionId != 0) intAlways(7, sessionId)
        }.toByteArray()
        return wrapper(EvenHubCmd.CREATE_PAGE, magic, 3, create)
    }

    /** Cmd=7 rebuild page (field 7) with the same nav + image containers. */
    fun rebuildImagePage(title: String, images: List<PageImage>, magic: Int = 0): ByteArray {
        require(images.size in 1..4) { "1..4 image containers required" }
        val nav = textContainer(
            x = 0, y = 0, width = 576, height = 32,
            borderWidth = 0, borderColor = 0, borderRadius = 0, padding = 2,
            id = NAV_CONTAINER_ID, name = "nav", eventCapture = true, content = title
        )
        val rebuild = ProtoWriter().apply {
            intAlways(1, 1 + images.size)
            message(3, nav)
            images.forEach { img -> message(4, imageContainer(img.x, img.y, img.width, img.height, img.id, img.name)) }
        }.toByteArray()
        return wrapper(EvenHubCmd.REBUILD_PAGE, magic, 7, rebuild)
    }

    fun parse(payload: ByteArray): EvenHubEvent {
        val r = ProtoReader(payload)
        val cmd = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        var sys: SysEvent? = null
        var list: ListEvent? = null
        var text: TextEvent? = null
        val devEvent = r.message(13)
        if (devEvent != null) {
            devEvent.message(3)?.let { e ->
                val imu = e.message(3)
                sys = SysEvent(
                    eventType = e.int(1) ?: 0,
                    eventSource = if (e.has(2)) e.int(2) else null,
                    widgetId = if (e.has(5)) e.int(5) else null,
                    sessionId = if (e.has(6)) e.int(6) else null,
                    exitReason = if (e.has(4)) e.int(4) else null,
                    imuX = imu?.double(1),
                    imuY = imu?.double(2),
                    imuZ = imu?.double(3)
                )
            }
            devEvent.message(1)?.let { e ->
                list = ListEvent(
                    containerId = e.int(1) ?: 0,
                    containerName = e.string(2) ?: "",
                    selectedName = if (e.has(3)) e.string(3) else null,
                    selectedIndex = if (e.has(4)) e.int(4) else null,
                    eventType = if (e.has(5)) e.int(5) else null
                )
            }
            devEvent.message(2)?.let { e ->
                text = TextEvent(
                    containerId = e.int(1) ?: 0,
                    containerName = e.string(2) ?: "",
                    eventType = if (e.has(3)) e.int(3) else null
                )
            }
        }

        var responseError: Int? = null
        var responseField: Int? = null
        var audioEnabled: Int? = null
        var imuEnabled: Int? = null
        var menuWidgetId: Int? = null
        var menuClickItemId: Int? = null
        var menuSubParentId: Int? = null
        var menuSubItemId: Int? = null
        var menuSubIndex: Int? = null
        var menuSubStatus: Int? = null
        var menuResponseErrorString: String? = null

        // Schema fields: 4 CreateRes, 6 ImgRes, 8 RebuildRes, 10 TextRes, 12 ShutDownRes,
        // 15 HeartbeatRes, 19 AudioRes, 20 MenuStartEv, 21 MenuRes, 23 IMURes,
        // 24 MenuItemClick, 25 MenuSubReq, 26 MenuSubRes.
        val respFields = listOf(4, 6, 8, 10, 12, 15, 19, 20, 21, 23, 24, 25, 26)
        for (f in respFields) {
            val m = r.message(f) ?: continue
            responseField = f
            responseError = when (f) {
                4, 8, 10, 12 -> m.int(1) ?: 0
                6 -> m.int(8) ?: 0
                15 -> m.int(2) ?: 0
                19 -> {
                    audioEnabled = m.int(1) ?: 0
                    audioEnabled
                }
                20 -> {
                    menuWidgetId = m.int(1)
                    null // async menu startup event, not an ack
                }
                21 -> {
                    menuResponseErrorString = m.string(2)
                    m.int(1) ?: 0 // MenuStartUpResPonse.errorCode
                }
                23 -> {
                    imuEnabled = m.int(1) ?: 0
                    imuEnabled
                }
                24 -> {
                    menuClickItemId = m.int(1)
                    null
                }
                25 -> {
                    menuSubParentId = m.int(1)
                    menuSubItemId = m.int(2)
                    menuSubIndex = m.int(3)
                    null // async request from glasses
                }
                26 -> {
                    menuSubParentId = m.int(1)
                    menuSubItemId = m.int(2)
                    menuSubStatus = m.int(3)
                    m.int(3) ?: 0
                }
                else -> null
            }
        }

        return EvenHubEvent(
            cmd = cmd, magic = magic, sysEvent = sys, listEvent = list, textEvent = text,
            responseError = responseError, responseField = responseField,
            audioEnabled = audioEnabled, imuEnabled = imuEnabled,
            menuWidgetId = menuWidgetId, menuClickItemId = menuClickItemId,
            menuSubParentId = menuSubParentId, menuSubItemId = menuSubItemId,
            menuSubIndex = menuSubIndex, menuSubStatus = menuSubStatus,
            menuResponseErrorString = menuResponseErrorString
        )
    }

    fun describeEvent(e: EvenHubEvent): String? {
        e.sysEvent?.let { s ->
            val name = when (s.eventType) {
                0 -> "Tap (click)"
                1 -> "Scroll up"
                2 -> "Scroll down"
                3 -> "Double tap"
                4 -> "Foreground enter"
                5 -> "Foreground exit"
                6 -> "Abnormal exit"
                7 -> "System shutdown"
                8 -> "IMU data"
                else -> "System event(${s.eventType})"
            }
            val src = when (s.eventSource) {
                1 -> "Glasses touch"
                2 -> "Ring touch"
                3 -> "Glasses button"
                else -> s.eventSource?.let { "source=$it" }
            }
            return "Input: $name" + (src?.let { " ($it)" } ?: "")
        }
        e.listEvent?.let { l ->
            return "Input: list '${l.containerName}' selected=${l.selectedName ?: "-"} idx=${l.selectedIndex ?: 0} event=${l.eventType ?: 0}"
        }
        e.textEvent?.let { t ->
            return "Input: text '${t.containerName}' event=${t.eventType ?: 0}"
        }
        return null
    }
}
