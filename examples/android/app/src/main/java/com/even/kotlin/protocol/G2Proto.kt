package com.even.kotlin.protocol

/** Service IDs (SID enum in service_id_def.pb.dart). */
object G2Sid {
    const val UI_DASHBOARD = 0x01
    const val UI_MENU = 0x03
    const val UI_NOTIFICATION = 0x04
    const val UI_TRANSLATE = 0x05
    const val UI_TELEPROMPT = 0x06
    const val UI_EVEN_AI = 0x07
    const val UI_NAVIGATION = 0x08
    const val UI_SETTING = 0x09
    const val UI_TRANSCRIBE = 0x0A
    const val UI_CONVERSATE = 0x0B
    const val UI_QUICKLIST = 0x0C
    const val SERVICE_SYNC_INFO = 0x0D
    const val UI_HEALTH = 0x0E
    const val UI_LOGGER = 0x0F
    const val UI_ONBOARDING = 0x10
    const val UI_TRACEPOINT = 0x11
    const val UI_NOTE = 0x12
    const val UI_AUDIO_REPORT = 0x13
    const val UI_TERMINAL = 0x30
    const val SERVICE_MODULE_DASHBOARD_EXT = 0x1F
    const val SERVICE_MODULE_CONFIGURE = 0x20
    const val UX_DEVICE_SETTINGS = 0x80
    const val UX_GLASSES_CASE = 0x81
    const val UX_RING_DATA_RELAY = 0x91
    const val UX_OTA_TRANSMIT_CMD = 0xC0
    const val UX_OTA_TRANSMIT_RAW_DATA = 0xC1
    const val UX_EVEN_FILE_CMD = 0xC4
    const val UX_EVEN_FILE_RAW = 0xC5
    const val UX_EVEN_FILE_EXPORT = 0xC6
    const val UI_EVENHUB = 0xE0
}

/** DevCfg command IDs and their payload field numbers inside DevCfgDataPackage. */
object DevCfgCmd {
    const val AUTH = 4
    const val PIPE_ROLE_CHANGE = 5
    const val RING_INFO = 6
    const val CONN_PARAM = 7
    const val DISCONNECT = 8
    const val UNPAIR = 9
    const val COMMAND_EXCEPTION = 10
    const val SET_DEVICE_INFO = 11
    const val GET_DEVICE_INFO = 12
    const val RESTORE_FACTORY = 13
    const val BASE_HEARTBEAT = 14
    const val QUICK_RESTART = 15
    const val TIME_SYNC = 128
    const val AUD_CONTROL = 129
    const val HEARTBEAT_CFG = 130
    const val HEARTBEAT_REPORT = 132

    const val FIELD_AUTH = 3
    const val FIELD_PIPE_ROLE = 4
    const val FIELD_RING_INFO = 5
    const val FIELD_CONN_PARAM = 6
    const val FIELD_DISCONNECT = 7
    const val FIELD_UNPAIR = 8
    const val FIELD_COMMAND_EXCEPTION = 9
    const val FIELD_SET_DEVICE_INFO = 10
    const val FIELD_GET_DEVICE_INFO = 11
    const val FIELD_RESTORE_FACTORY = 12
    const val FIELD_BASE_HEARTBEAT = 13
    const val FIELD_QUICK_RESTART = 14
    const val FIELD_TIME_SYNC = 128
    const val FIELD_AUD_CONTROL = 129
    const val FIELD_HEARTBEAT_CFG = 130
    const val FIELD_HEARTBEAT_REPORT = 132
}

object DeviceKind {
    const val RING = 0
    const val GLASSES = 1
    const val RING_GLASSES = 2
    const val PHONE_ANDROID = 4
}

object GlassesRole {
    const val BOTH = 0
    const val RIGHT = 1
}

data class AuthMgrMsg(
    val secAuth: Boolean = false,
    val phoneType: Int = 0,
    val result: Int = 0
)

data class PipeRoleMsg(val asCmdRole: Int = 0, val result: Int = 0)
data class TimeSyncMsg(val timestamp: Long = 0, val timezone: Long = 0, val result: Int = 0)
data class HeartbeatReportMsg(val utc: Long = 0, val rightSoc: Int = 0, val leftSoc: Int = 0)
data class HeartbeatCfgMsg(val enable: Boolean = false, val intervalS: Int = 0, val result: Int = 0)
data class RingInfoMsg(
    val connectRing: Boolean = false,
    val ringMac: ByteArray = ByteArray(0),
    val ringName: String = "",
    val connRet: Int = 0,
    val result: Int = 0
)
data class DevCfgEvent(
    val commandId: Int,
    val magic: Int,
    val authMgr: AuthMgrMsg? = null,
    val roleChange: PipeRoleMsg? = null,
    val timeSync: TimeSyncMsg? = null,
    val heartbeatReport: HeartbeatReportMsg? = null,
    val heartbeatCfg: HeartbeatCfgMsg? = null,
    val ringInfo: RingInfoMsg? = null,
    val result: Int? = null
)

object DevCfgProto {
    fun packageWith(commandId: Int, magic: Int, payloadField: Int? = null, payload: ByteArray? = null): ByteArray {
        val w = ProtoWriter()
        w.intAlways(1, commandId)
        w.intAlways(2, magic)
        if (payloadField != null && payload != null) w.message(payloadField, payload)
        return w.toByteArray()
    }

    fun authMgr(secAuth: Boolean, phoneType: Int = DeviceKind.PHONE_ANDROID, result: Int = 0): ByteArray =
        ProtoWriter().apply {
            boolAlways(1, secAuth)
            intAlways(2, phoneType)
            if (result != 0) int(3, result)
        }.toByteArray()

    fun pipeRoleChange(asCmdRole: Int = GlassesRole.RIGHT, result: Int = 0): ByteArray =
        ProtoWriter().apply {
            intAlways(1, asCmdRole)
            if (result != 0) int(2, result)
        }.toByteArray()

    fun timeSync(epochSeconds: Long, timezoneQuarterHours: Long, result: Int = 0): ByteArray =
        ProtoWriter().apply {
            int64Always(1, epochSeconds)
            int64Always(2, timezoneQuarterHours)
            if (result != 0) int(3, result)
        }.toByteArray()

    fun emptyResultMessage(): ByteArray = ByteArray(0)

    fun heartbeatCfg(enable: Boolean, intervalS: Int, result: Int = 0): ByteArray =
        ProtoWriter().apply {
            boolAlways(1, enable)
            intAlways(2, intervalS)
            if (result != 0) int(3, result)
        }.toByteArray()

    /** RingInfo (field 5): {1 connectRing, 2 ringMac bytes, 3 ringName bytes, 4 connRet, 5 result}. */
    fun ringInfo(
        connectRing: Boolean,
        ringMac: ByteArray? = null,
        ringName: String? = null,
        connRet: Int = 0,
        result: Int = 0
    ): ByteArray = ProtoWriter().apply {
        boolAlways(1, connectRing)
        if (ringMac != null && ringMac.isNotEmpty()) bytesAlways(2, ringMac)
        if (ringName != null && ringName.isNotEmpty()) bytesAlways(3, ringName.toByteArray(Charsets.UTF_8))
        if (connRet != 0) intAlways(4, connRet)
        if (result != 0) intAlways(5, result)
    }.toByteArray()

    /** UnpairInfo (field 8): {1 dev eDevice, 2 ringMac bytes, 3 result}. Explicit zero for RING(0). */
    fun unpairInfo(dev: Int, ringMac: ByteArray? = null, result: Int = 0): ByteArray = ProtoWriter().apply {
        intAlways(1, dev)
        if (ringMac != null && ringMac.isNotEmpty()) bytesAlways(2, ringMac)
        if (result != 0) intAlways(3, result)
    }.toByteArray()

    fun parse(payload: ByteArray): DevCfgEvent {
        val r = ProtoReader(payload)
        val commandId = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        val auth = r.message(DevCfgCmd.FIELD_AUTH)?.let {
            AuthMgrMsg(secAuth = it.bool(1) ?: false, phoneType = it.int(2) ?: 0, result = it.int(3) ?: 0)
        }
        val role = r.message(DevCfgCmd.FIELD_PIPE_ROLE)?.let {
            PipeRoleMsg(asCmdRole = it.int(1) ?: 0, result = it.int(2) ?: 0)
        }
        val ts = r.message(DevCfgCmd.FIELD_TIME_SYNC)?.let {
            TimeSyncMsg(timestamp = it.varint(1) ?: 0L, timezone = it.varint(2) ?: 0L, result = it.int(3) ?: 0)
        }
        val hb = r.message(DevCfgCmd.FIELD_HEARTBEAT_REPORT)?.let {
            HeartbeatReportMsg(utc = it.varint(1) ?: 0L, rightSoc = it.int(2) ?: 0, leftSoc = it.int(3) ?: 0)
        }
        val hbCfg = r.message(DevCfgCmd.FIELD_HEARTBEAT_CFG)?.let {
            HeartbeatCfgMsg(enable = it.bool(1) ?: false, intervalS = it.int(2) ?: 0, result = it.int(3) ?: 0)
        }
        val ringInfo = r.message(DevCfgCmd.FIELD_RING_INFO)?.let {
            RingInfoMsg(
                connectRing = it.bool(1) ?: false,
                ringMac = it.bytes(2) ?: ByteArray(0),
                ringName = it.bytes(3)?.toString(Charsets.UTF_8) ?: "",
                connRet = it.int(4) ?: 0,
                result = it.int(5) ?: 0
            )
        }
        return DevCfgEvent(
            commandId = commandId,
            magic = magic,
            authMgr = auth,
            roleChange = role,
            timeSync = ts,
            heartbeatReport = hb,
            heartbeatCfg = hbCfg,
            ringInfo = ringInfo,
            result = if (r.has(3) && auth == null) r.int(3) else null
        )
    }
}

object G2SettingCommand {
    const val NONE = 0
    const val DEVICE_RECEIVE_INFO = 1
    const val DEVICE_RECEIVE_REQUEST = 2
    const val DEVICE_RESPOND_TO_APP = 4
}

object ShortcutApp {
    const val NONE = 0
    const val EVEN_AI = 1
    const val MENU = 2
    const val QUICK_NOTE = 3
    const val QUICKLIST = 4
    const val NOTIFICATION = 5
    const val CONVERSATE = 6
    const val TRANSLATE = 7
    const val TELEPROMPT = 8
    const val NAVIGATE = 9
    const val TERMINAL = 10
    const val EVENHUB = 12

    val labels: List<Pair<Int, String>> = listOf(
        NONE to "None",
        EVEN_AI to "Even AI",
        MENU to "Menu",
        QUICK_NOTE to "Quick note",
        QUICKLIST to "Quicklist",
        NOTIFICATION to "Notifications",
        CONVERSATE to "Conversation",
        TRANSLATE to "Translate",
        TELEPROMPT to "Teleprompter",
        NAVIGATE to "Navigation",
        TERMINAL to "Terminal",
        EVENHUB to "EvenHub"
    )
}

/**
 * Builder for DeviceReceiveInfoFromAPP (field 3 of G2SettingPackage).
 * Each method sets one sub-message (field numbers verified from g2_setting.pb.dart asm).
 */
class InfoFromAppBuilder {
    private val root = ProtoWriter()

    fun brightness(
        autoAdjust: Int? = null,
        brightnessLevel: Int? = null,
        leftCalibration: Int? = null,
        rightCalibration: Int? = null
    ): InfoFromAppBuilder {
        val w = ProtoWriter()
        if (autoAdjust != null) w.intAlways(1, autoAdjust)
        if (brightnessLevel != null) w.intAlways(2, brightnessLevel)
        if (leftCalibration != null) w.intAlways(3, leftCalibration)
        if (rightCalibration != null) w.intAlways(4, rightCalibration)
        root.message(1, w.toByteArray())
        return this
    }

    fun yCoordinate(level: Int): InfoFromAppBuilder {
        root.message(2, ProtoWriter().apply { intAlways(1, level) }.toByteArray())
        return this
    }

    fun xCoordinate(level: Int): InfoFromAppBuilder {
        root.message(3, ProtoWriter().apply { intAlways(1, level) }.toByteArray())
        return this
    }

    fun headUp(switch: Int?, angle: Int?, calibrationSwitch: Int? = null, calibration: Int? = null): InfoFromAppBuilder {
        val w = ProtoWriter()
        if (switch != null) w.intAlways(1, switch)
        if (angle != null) w.intAlways(2, angle)
        if (calibrationSwitch != null) w.intAlways(3, calibrationSwitch)
        if (calibration != null) w.intAlways(4, calibration)
        root.message(4, w.toByteArray())
        return this
    }

    fun wearDetection(on: Boolean): InfoFromAppBuilder {
        root.message(5, ProtoWriter().apply { intAlways(1, if (on) 1 else 0) }.toByteArray())
        return this
    }

    fun silentMode(on: Boolean): InfoFromAppBuilder {
        root.message(6, ProtoWriter().apply { intAlways(1, if (on) 1 else 0) }.toByteArray())
        return this
    }

    fun appPage(page: Int): InfoFromAppBuilder {
        root.message(7, ProtoWriter().apply { intAlways(1, page) }.toByteArray())
        return this
    }

    fun killAllFeature(value: Int): InfoFromAppBuilder {
        root.message(8, ProtoWriter().apply { intAlways(1, value) }.toByteArray())
        return this
    }

    fun universe(
        unitFormat: Int,
        distanceUnit: Int,
        timeFormat: Int,
        dateFormat: Int,
        temperatureUnit: Int
    ): InfoFromAppBuilder {
        val w = ProtoWriter()
        w.intAlways(1, unitFormat)
        w.intAlways(2, distanceUnit)
        w.intAlways(3, timeFormat)
        w.intAlways(4, dateFormat)
        w.intAlways(5, temperatureUnit)
        root.message(9, w.toByteArray())
        return this
    }

    fun gestureControl(screenOn: Int, operationType: Int, appType: Int): InfoFromAppBuilder {
        val item = ProtoWriter().apply {
            intAlways(1, screenOn)
            intAlways(2, operationType)
            intAlways(3, appType)
        }.toByteArray()
        root.message(10, ProtoWriter().apply { message(1, item) }.toByteArray())
        return this
    }

    fun gestureControlList(items: List<Triple<Int, Int, Int>>): InfoFromAppBuilder {
        val list = ProtoWriter()
        for ((screenOn, operationType, appType) in items) {
            val item = ProtoWriter().apply {
                intAlways(1, screenOn)
                intAlways(2, operationType)
                intAlways(3, appType)
            }.toByteArray()
            list.message(1, item)
        }
        root.message(10, list.toByteArray())
        return this
    }

    fun dominantHand(hand: Int, ringMac: ByteArray? = null): InfoFromAppBuilder {
        val w = ProtoWriter()
        w.intAlways(1, hand)
        // APP_Send_Dominant_Hand.ringMac is a bytes field (schema: List<int>), not a nested message.
        if (ringMac != null && ringMac.isNotEmpty()) w.bytesAlways(2, ringMac)
        root.message(11, w.toByteArray())
        return this
    }

    fun controlDevice(turnOnDevice: Int): InfoFromAppBuilder {
        root.message(12, ProtoWriter().apply { intAlways(1, turnOnDevice) }.toByteArray())
        return this
    }

    fun shortcutGlasses(application: Int, target: Int = 0, evenhubWidgetId: Int? = null, evenhubName: String? = null): InfoFromAppBuilder {
        val glasses = ProtoWriter().apply {
            intAlways(1, target)
            intAlways(2, application)
            if (evenhubWidgetId != null) intAlways(3, evenhubWidgetId)
            if (evenhubName != null) stringAlways(4, evenhubName)
        }.toByteArray()
        val shortcut = ProtoWriter().apply { message(1, glasses) }.toByteArray()
        root.message(13, shortcut)
        return this
    }

    fun shortcutRing(
        application: Int,
        displayOffEnable: Boolean? = null,
        evenhubWidgetId: Int? = null,
        evenhubName: String? = null
    ): InfoFromAppBuilder {
        val ring = ProtoWriter().apply {
            intAlways(1, application)
            if (displayOffEnable != null) boolAlways(2, displayOffEnable)
            if (evenhubWidgetId != null) intAlways(3, evenhubWidgetId)
            if (evenhubName != null) stringAlways(4, evenhubName)
        }.toByteArray()
        val shortcut = ProtoWriter().apply { message(2, ring) }.toByteArray()
        root.message(13, shortcut)
        return this
    }

    fun build(): ByteArray = root.toByteArray()
}

data class InfoState(
    val autoAdjust: Int? = null,
    val brightnessLevel: Int? = null,
    val leftCalibration: Int? = null,
    val rightCalibration: Int? = null,
    val yCoordinate: Int? = null,
    val xCoordinate: Int? = null,
    val headUpSwitch: Int? = null,
    val headUpAngle: Int? = null,
    val headUpCalibrationSwitch: Int? = null,
    val headUpCalibration: Int? = null,
    val wearDetection: Int? = null,
    val silentMode: Int? = null,
    val appPage: Int? = null,
    val killAllFeature: Int? = null,
    val unitFormat: Int? = null,
    val distanceUnit: Int? = null,
    val timeFormat: Int? = null,
    val dateFormat: Int? = null,
    val temperatureUnit: Int? = null,
    val dominantHand: Int? = null,
    val ringMac: ByteArray? = null,
    val shortcutGlassesApp: Int? = null,
    val shortcutRingApp: Int? = null,
    val shortcutRingDisplayOff: Boolean? = null
)

data class DeviceReport(
    val settingInfoType: Int? = null,
    val autoBrightnessLevel: Int? = null,
    val yCoordinateLevel: Int? = null,
    val xCoordinateLevel: Int? = null,
    val leftSoftwareVersion: String? = null,
    val rightSoftwareVersion: String? = null,
    val headUpSwitch: Int? = null,
    val headUpAngle: Int? = null,
    val headUpAngleCalibration: Int? = null,
    val wearDetectionSwitch: Int? = null,
    val deviceRunningStatus: Int? = null,
    val battery: Int? = null,
    val chargingStatus: Int? = null,
    val silentModeSwitch: Int? = null,
    val leftCalibration: Int? = null,
    val rightCalibration: Int? = null,
    val headUpRecalibrationSuccess: Int? = null,
    val autoBrightnessSwitch: Int? = null,
    val unreadMessageCount: Int? = null
)

data class DeviceSendInfo(val currentRecalibrationStatus: Int? = null, val silentModeSwitch: Int? = null)
data class DeviceRespond(val packageId: Int, val receiveFlag: Int)
data class AppRespond(val packageId: Int, val receiveFlag: Int)

data class G2SettingEvent(
    val commandId: Int,
    val magic: Int,
    val info: InfoState? = null,
    val report: DeviceReport? = null,
    val sendInfo: DeviceSendInfo? = null,
    val deviceRespond: DeviceRespond? = null,
    val appRespond: AppRespond? = null
)

object G2SettingProto {
    fun packageWith(commandId: Int, magic: Int, payloadField: Int? = null, payload: ByteArray? = null): ByteArray {
        val w = ProtoWriter()
        w.intAlways(1, commandId)
        w.intAlways(2, magic)
        if (payloadField != null && payload != null) w.message(payloadField, payload)
        return w.toByteArray()
    }

    fun infoPackage(magic: Int, info: ByteArray): ByteArray =
        packageWith(G2SettingCommand.DEVICE_RECEIVE_INFO, magic, 3, info)

    fun requestPackage(magic: Int, settingInfoType: Int): ByteArray {
        val req = ProtoWriter().apply { intAlways(1, settingInfoType) }.toByteArray()
        return packageWith(G2SettingCommand.DEVICE_RECEIVE_REQUEST, magic, 4, req)
    }

    fun parse(payload: ByteArray): G2SettingEvent {
        val r = ProtoReader(payload)
        val commandId = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        val info = r.message(3)?.let { parseInfo(it) }
        val report = r.message(4)?.let { parseReport(it) }
        val sendInfo = r.message(5)?.let {
            DeviceSendInfo(currentRecalibrationStatus = optInt(it, 1), silentModeSwitch = optInt(it, 2))
        }
        val respond = r.message(6)?.let {
            DeviceRespond(packageId = optInt(it, 1) ?: 0, receiveFlag = optInt(it, 2) ?: 0)
        }
        val appRespond = r.message(7)?.let {
            AppRespond(packageId = optInt(it, 1) ?: 0, receiveFlag = optInt(it, 2) ?: 0)
        }
        return G2SettingEvent(commandId, magic, info, report, sendInfo, respond, appRespond)
    }

    private fun optInt(r: ProtoReader, field: Int): Int? = if (r.has(field)) (r.int(field) ?: 0) else null

    private fun parseInfo(r: ProtoReader): InfoState {
        val b = r.message(1)
        val y = r.message(2)
        val x = r.message(3)
        val h = r.message(4)
        val w = r.message(5)
        val s = r.message(6)
        val p = r.message(7)
        val a = r.message(8)
        val u = r.message(9)
        val hand = r.message(11)
        val shortcut = r.message(13)
        val scGlasses = shortcut?.message(1)
        val scRing = shortcut?.message(2)
        return InfoState(
            autoAdjust = b?.let { optInt(it, 1) },
            brightnessLevel = b?.let { optInt(it, 2) },
            leftCalibration = b?.let { optInt(it, 3) },
            rightCalibration = b?.let { optInt(it, 4) },
            yCoordinate = y?.let { optInt(it, 1) },
            xCoordinate = x?.let { optInt(it, 1) },
            headUpSwitch = h?.let { optInt(it, 1) },
            headUpAngle = h?.let { optInt(it, 2) },
            headUpCalibrationSwitch = h?.let { optInt(it, 3) },
            headUpCalibration = h?.let { optInt(it, 4) },
            wearDetection = w?.let { optInt(it, 1) },
            silentMode = s?.let { optInt(it, 1) },
            appPage = p?.let { optInt(it, 1) },
            killAllFeature = a?.let { optInt(it, 1) },
            unitFormat = u?.let { optInt(it, 1) },
            distanceUnit = u?.let { optInt(it, 2) },
            timeFormat = u?.let { optInt(it, 3) },
            dateFormat = u?.let { optInt(it, 4) },
            temperatureUnit = u?.let { optInt(it, 5) },
            dominantHand = hand?.let { optInt(it, 1) },
            ringMac = hand?.bytes(2),
            shortcutGlassesApp = scGlasses?.let { optInt(it, 2) },
            shortcutRingApp = scRing?.let { optInt(it, 1) },
            shortcutRingDisplayOff = scRing?.let { if (it.has(2)) it.bool(2) else null }
        )
    }

    private fun parseReport(r: ProtoReader): DeviceReport = DeviceReport(
        settingInfoType = optInt(r, 1),
        autoBrightnessLevel = optInt(r, 2),
        yCoordinateLevel = optInt(r, 3),
        xCoordinateLevel = optInt(r, 4),
        leftSoftwareVersion = if (r.has(5)) r.string(5) else null,
        rightSoftwareVersion = if (r.has(6)) r.string(6) else null,
        headUpSwitch = optInt(r, 7),
        headUpAngle = optInt(r, 8),
        headUpAngleCalibration = optInt(r, 9),
        wearDetectionSwitch = optInt(r, 10),
        deviceRunningStatus = optInt(r, 11),
        battery = optInt(r, 12),
        chargingStatus = optInt(r, 13),
        silentModeSwitch = optInt(r, 14),
        leftCalibration = optInt(r, 15),
        rightCalibration = optInt(r, 16),
        headUpRecalibrationSuccess = optInt(r, 17),
        autoBrightnessSwitch = optInt(r, 18),
        unreadMessageCount = optInt(r, 19)
    )
}
