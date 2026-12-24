package com.even.kotlin.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DashboardExtLayoutTest {
    @Test
    fun layoutFileRoundTripAndHash() {
        val file = DashboardExtLayout.LayoutFile(
            pbFileVersion = "2.5.0.14",
            pos = DashboardExtLayout.POS_RIGHT,
            widgetSeq = listOf(
                DashboardExtLayout.WIDGET_NEWS,
                DashboardExtLayout.WIDGET_SCHEDULE,
                DashboardExtLayout.WIDGET_HEALTH,
                DashboardExtLayout.WIDGET_USER_EXT
            ),
            userExtCfg = listOf(
                DashboardExtLayout.UserExtWidget(
                    name = "Weather card", widgetPositionIndex = 3, userExtIndex = 0, mini = false,
                    layoutX = 8, layoutY = 16, layoutHeight = 64, layoutLength = 144
                )
            )
        )
        val bytes = DashboardExtLayout.encode(file)
        val parsed = DashboardExtLayout.parse(bytes)
        assertEquals("2.5.0.14", parsed.version)
        assertEquals(64, parsed.hash.length)
        assertEquals(DashboardExtLayout.POS_RIGHT, parsed.pos)
        assertEquals(4, parsed.widgetCount)
        assertEquals(file.widgetSeq, parsed.widgetSeq)
        val rawReader = ProtoReader(bytes)
        assertEquals(file.widgetSeq, rawReader.repeatedInts(6))
        assertTrue(rawReader.repeatedInts(5).isEmpty())
        assertEquals(listOf("Weather card"), parsed.userExtNames)
        assertTrue(parsed.watchfacePresent)
        // Hash embedded in the file is sha256 of the unhashed serialization.
        assertEquals(DashboardExtLayout.sha256Hex(DashboardExtLayout.encodeWithoutHash(file)), parsed.hash)
        assertTrue(DashboardExtLayout.encode(file).contentEquals(bytes))
    }

    @Test
    fun fragmentingUses4094ByteChunks() {
        val data = ByteArray(4094 * 2 + 100) { (it and 0xFF).toByte() }
        val frags = DashboardExtLayout.fragments(data)
        assertEquals(3, frags.size)
        assertEquals(4094, frags[0].size)
        assertEquals(4094, frags[1].size)
        assertEquals(100, frags[2].size)
        assertArrayEquals(data.copyOfRange(0, 4094), frags[0])
        assertArrayEquals(data.copyOfRange(8188, 8288), frags[2])
        assertTrue(DashboardExtLayout.fragments(ByteArray(0)).isEmpty())
    }

    @Test
    fun dashboardExtPacketsRoundTrip() {
        val infoReq = DashboardExtProto.parse(DashboardExtProto.requestPbInfo(10))
        assertEquals(DashboardExtLayout.CMD_REQUEST_INFO, infoReq.cmdId)
        assertEquals(10, infoReq.magic)
        assertEquals(1, infoReq.reqPbInfoCmd)

        val upReq = DashboardExtProto.parse(DashboardExtProto.requestUpgrade(11))
        assertEquals(DashboardExtLayout.CMD_REQUEST_UPGRADE, upReq.cmdId)
        assertEquals(0, upReq.reqUpgradeCmd)
        assertNotNull(upReq)

        val data = byteArrayOf(1, 2, 3, 4, 5)
        val send = DashboardExtProto.parse(DashboardExtProto.sendPbFileData(12, 7, 1000, 2, 4094, data))
        assertEquals(DashboardExtLayout.CMD_SEND_PB_FILE_DATA, send.cmdId)
        val sf = send.sendFile!!
        assertEquals(7, sf.sessionId)
        assertEquals(1000, sf.totalSize)
        assertEquals(2, sf.fragmentIndex)
        assertEquals(4094, sf.fragmentPacketSize)

        // Simulated OS response packet using the official DashboardExtPackage schema (idx 106)
        val resPacket = G2Package.build(
            DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA, 13, 9,
            ProtoWriter().apply {
                intAlways(1, 7); intAlways(2, 1000); intAlways(3, 0)
                intAlways(4, 2); intAlways(5, 4094); intAlways(6, 0)
            }.toByteArray()
        )
        val res = DashboardExtProto.parse(resPacket)
        assertEquals(DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA, res.cmdId)
        assertEquals(0, res.resFile!!.osStatus)
        assertEquals(2, res.resFile!!.fragmentIndex)

        val info = DashboardExtProto.parse(G2Package.build(
            DashboardExtLayout.CMD_RESPONSE_INFO, 14, 4,
            ProtoWriter().apply {
                intAlways(1, 1)
                bytesAlways(2, "1.0.0".toByteArray())
                bytesAlways(3, "abc123".toByteArray())
            }.toByteArray()
        )).pbInfo!!
        assertEquals(1, info.exists)
        assertEquals("1.0.0", info.version)
        assertEquals("abc123", info.hash)

        val upRes = DashboardExtProto.parse(G2Package.build(
            DashboardExtLayout.CMD_RESPONSE_UPGRADE, 15, 6,
            ProtoWriter().apply { intAlways(1, 0) }.toByteArray()
        ))
        assertEquals(DashboardExtLayout.CMD_RESPONSE_UPGRADE, upRes.cmdId)
        assertEquals(0, upRes.upgradeStatus)

        val start = DashboardExtProto.parse(G2Package.build(
            DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START, 16, 7,
            ProtoWriter().apply { intAlways(1, 0) }.toByteArray()
        ))
        assertEquals(0, start.transmitStartCmd)

        val update = DashboardExtProto.parse(G2Package.build(
            DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS, 17, 10,
            ProtoWriter().apply { intAlways(1, 0) }.toByteArray()
        ))
        assertEquals(0, update.updateNotify)

        val ctx = DashboardExtProto.parse(G2Package.build(
            DashboardExtLayout.CMD_WIDGET_CTX_RESPONSE, 18, 12,
            ProtoWriter().apply {
                intAlways(1, 1); intAlways(2, 0); intAlways(3, 2); intAlways(4, 0)
                intAlways(5, 55); intAlways(6, 3)
            }.toByteArray()
        )).widgetCtx!!
        assertEquals(0, ctx.status)
        assertEquals(2, ctx.widgetPositionIndex)
        assertEquals(55, ctx.mapSessionId)
        assertEquals(3, ctx.mapFragmentIndex)

        // mini + expand userExt object decoding from layout file (not parsed into UI; verify wire tags)
        val extFile = DashboardExtLayout.LayoutFile(
            userExtCfg = listOf(
                DashboardExtLayout.UserExtWidget("mini", mini = true, iconRawData = byteArrayOf(9, 8)),
                DashboardExtLayout.UserExtWidget("exp", mini = false, layoutX = 5)
            )
        )
        val extBytes = DashboardExtLayout.encode(extFile)
        val extReader = ProtoReader(extBytes)
        val extMsgs = extReader.messages(8)
        assertEquals(2, extMsgs.size)
        assertTrue(extMsgs[0].has(2) && !extMsgs[0].has(3))
        assertTrue(extMsgs[1].has(3) && !extMsgs[1].has(2))
        assertEquals(2, extMsgs[0].bytes(4)?.size)
    }
}
