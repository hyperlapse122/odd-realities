package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class G2ProtoTest {
    @Test
    fun protoVarintHandlesNegativeLong() {
        val w = ProtoWriter().apply { int64(2, -20L) }.toByteArray()
        // field 2, wire 0 -> 0x10; -20 as 10-byte varint
        assertEquals(0x10, w[0].toInt() and 0xFF)
        assertEquals(11, w.size)
        val r = ProtoReader(w)
        assertEquals(-20L, r.varint(2))
    }

    @Test
    fun devCfgAuthPackageRoundTrip() {
        val payload = DevCfgProto.packageWith(
            DevCfgCmd.AUTH, 7, DevCfgCmd.FIELD_AUTH,
            DevCfgProto.authMgr(secAuth = true, phoneType = DeviceKind.PHONE_ANDROID)
        )
        val ev = DevCfgProto.parse(payload)
        assertEquals(DevCfgCmd.AUTH, ev.commandId)
        assertEquals(7, ev.magic)
        assertNotNull(ev.authMgr)
        assertTrue(ev.authMgr!!.secAuth)
        assertEquals(DeviceKind.PHONE_ANDROID, ev.authMgr!!.phoneType)
    }

    @Test
    fun devCfgTimeSyncAndHeartbeatReport() {
        val ts = DevCfgProto.packageWith(
            DevCfgCmd.TIME_SYNC, 3, DevCfgCmd.FIELD_TIME_SYNC,
            DevCfgProto.timeSync(1760000000L, -20L)
        )
        val ev = DevCfgProto.parse(ts)
        assertEquals(DevCfgCmd.TIME_SYNC, ev.commandId)
        assertEquals(1760000000L, ev.timeSync!!.timestamp)
        assertEquals(-20L, ev.timeSync!!.timezone)
        val hbBytes = ProtoWriter().apply { int(1, 123456L.toInt()); int(2, 88); int(3, 81) }.toByteArray()
        val hb = DevCfgProto.packageWith(DevCfgCmd.HEARTBEAT_REPORT, 4, DevCfgCmd.FIELD_HEARTBEAT_REPORT, hbBytes)
        val hbEv = DevCfgProto.parse(hb)
        assertEquals(DevCfgCmd.HEARTBEAT_REPORT, hbEv.commandId)
        assertEquals(88, hbEv.heartbeatReport!!.rightSoc)
        assertEquals(81, hbEv.heartbeatReport!!.leftSoc)
    }

    @Test
    fun settingInfoBrightnessRoundTrip() {
        val info = InfoFromAppBuilder().brightness(autoAdjust = 0, brightnessLevel = 73).build()
        val pkg = G2SettingProto.infoPackage(magic = 9, info = info)
        val ev = G2SettingProto.parse(pkg)
        assertEquals(G2SettingCommand.DEVICE_RECEIVE_INFO, ev.commandId)
        assertEquals(9, ev.magic)
        assertNotNull(ev.info)
        assertEquals(73, ev.info!!.brightnessLevel)
        assertEquals(0, ev.info!!.autoAdjust)
    }

    @Test
    fun settingInfoNestedFields() {
        val info = InfoFromAppBuilder()
            .headUp(switch = 1, angle = 30, calibrationSwitch = 0, calibration = 1)
            .silentMode(true)
            .wearDetection(false)
            .xCoordinate(4)
            .yCoordinate(2)
            .dominantHand(1)
            .shortcutGlasses(ShortcutApp.EVEN_AI)
            .build()
        val ev = G2SettingProto.parse(G2SettingProto.infoPackage(5, info))
        val i = ev.info!!
        assertEquals(1, i.headUpSwitch)
        assertEquals(30, i.headUpAngle)
        assertEquals(0, i.headUpCalibrationSwitch)
        assertEquals(1, i.headUpCalibration)
        assertEquals(1, i.silentMode)
        assertEquals(0, i.wearDetection)
        assertEquals(4, i.xCoordinate)
        assertEquals(2, i.yCoordinate)
    }

    @Test
    fun settingRequestAndReportParsing() {
        val req = G2SettingProto.requestPackage(11, 1)
        val reqEv = G2SettingProto.parse(req)
        assertEquals(G2SettingCommand.DEVICE_RECEIVE_REQUEST, reqEv.commandId)
        assertEquals(11, reqEv.magic)

        // Build a device report as the glasses send it: field 4 = DeviceReceiveRequestFromAPP
        val report = ProtoWriter().apply {
            intAlways(1, 1)
            intAlways(2, 35)
            intAlways(3, 2)
            intAlways(4, 4)
            string(5, "2.2.2.20")
            string(6, "2.2.2.21")
            intAlways(7, 1)
            intAlways(8, 30)
            intAlways(10, 1)
            intAlways(12, 90)
            intAlways(13, 1)
            intAlways(14, 0)
            intAlways(18, 1)
            intAlways(19, 3)
        }.toByteArray()
        val pkg = G2SettingProto.packageWith(G2SettingCommand.DEVICE_RECEIVE_REQUEST, 12, 4, report)
        val ev = G2SettingProto.parse(pkg)
        assertEquals(12, ev.magic)
        val r = ev.report!!
        assertEquals(90, r.battery)
        assertEquals(1, r.chargingStatus)
        assertEquals("2.2.2.20", r.leftSoftwareVersion)
        assertEquals("2.2.2.21", r.rightSoftwareVersion)
        assertEquals(35, r.autoBrightnessLevel)
        assertEquals(1, r.autoBrightnessSwitch)
        assertEquals(1, r.headUpSwitch)
        assertEquals(30, r.headUpAngle)
        assertEquals(1, r.wearDetectionSwitch)
        assertEquals(0, r.silentModeSwitch)
        assertEquals(3, r.unreadMessageCount)
    }

    @Test
    fun deviceRespondParsed() {
        val resp = ProtoWriter().apply { intAlways(1, 42); intAlways(2, 0) }.toByteArray()
        val pkg = G2SettingProto.packageWith(G2SettingCommand.DEVICE_RESPOND_TO_APP, 1, 6, resp)
        val ev = G2SettingProto.parse(pkg)
        assertEquals(42, ev.deviceRespond!!.packageId)
        assertEquals(0, ev.deviceRespond!!.receiveFlag)
        assertNull(ev.report)
    }

    @Test
    fun ringInfoAndUnpairInfoEncodeExplicitValues() {
        val ringInfo = DevCfgProto.packageWith(
            DevCfgCmd.RING_INFO, 9, DevCfgCmd.FIELD_RING_INFO,
            DevCfgProto.ringInfo(true, byteArrayOf(0x11, 0x22, 0x33, 0x44, 0x55, 0x66), "EVEN R1_445566")
        )
        val ev = DevCfgProto.parse(ringInfo)
        assertEquals(DevCfgCmd.RING_INFO, ev.commandId)
        assertTrue(ev.ringInfo!!.connectRing)
        assertEquals("112233445566", Hex.encode(ev.ringInfo!!.ringMac))
        assertEquals("EVEN R1_445566", ev.ringInfo!!.ringName)

        // UnpairInfo with dev=RING(0) must encode the explicit zero field.
        val unpair = DevCfgProto.packageWith(
            DevCfgCmd.UNPAIR, 10, DevCfgCmd.FIELD_UNPAIR,
            DevCfgProto.unpairInfo(DeviceKind.RING, byteArrayOf(0x11, 0x22, 0x33, 0x44, 0x55, 0x66))
        )
        val rawUnpair = ProtoReader(unpair).message(DevCfgCmd.FIELD_UNPAIR)!!
        assertTrue(rawUnpair.has(1))
        assertEquals(DeviceKind.RING, rawUnpair.int(1))
        assertEquals("112233445566", Hex.encode(rawUnpair.bytes(2)!!))
    }

    @Test
    fun dominantHandAndInfoEchoParse() {
        val mac = byteArrayOf(0x66, 0x55, 0x44, 0x33, 0x22, 0x11)
        val info = InfoFromAppBuilder()
            .dominantHand(1, mac)
            .universe(1, 2, 0, 1, 2)
            .shortcutRing(7, displayOffEnable = true)
            .build()
        val handMsg = ProtoReader(info).message(11)!!
        assertEquals(1, handMsg.int(1))
        assertArrayEquals(mac, handMsg.bytes(2))

        val payload = G2SettingProto.infoPackage(3, info)
        val ev = G2SettingProto.parse(payload)
        val parsed = ev.info!!
        assertEquals(1, parsed.dominantHand)
        assertArrayEquals(mac, parsed.ringMac)
        assertEquals(1, parsed.unitFormat)
        assertEquals(2, parsed.distanceUnit)
        assertEquals(0, parsed.timeFormat)
        assertEquals(1, parsed.dateFormat)
        assertEquals(2, parsed.temperatureUnit)
        assertEquals(7, parsed.shortcutRingApp)
        assertEquals(true, parsed.shortcutRingDisplayOff)
    }
}
