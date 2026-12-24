package com.even.kotlin.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EvenHubTest {
    @Test
    fun createPageEnvelope() {
        val payload = EvenHubProto.createPage("Title", "Hello", 21)
        val ev = EvenHubProto.parse(payload)
        assertEquals(EvenHubCmd.CREATE_PAGE, ev.cmd)
        assertEquals(21, ev.magic)
        val r = ProtoReader(payload)
        val create = r.message(3)
        assertNotNull(create)
        assertEquals(2, create!!.int(1))
        val texts = create.messages(3)
        assertEquals(2, texts.size)
        assertEquals("nav", texts[0].string(10))
        assertEquals("Title", texts[0].string(12))
        assertEquals(0, texts[0].int(11))
        assertEquals("body", texts[1].string(10))
        assertEquals("Hello", texts[1].string(12))
        assertEquals(1, texts[1].int(11))
        assertEquals(EvenHubProto.PAGE_WIDGET_ID, create.int(5))
    }

    @Test
    fun textUpdateAndShutdown() {
        val update = EvenHubProto.textUpdate("world", 22)
        val ev = EvenHubProto.parse(update)
        assertEquals(EvenHubCmd.TEXT_UPDATE, ev.cmd)
        assertEquals(22, ev.magic)
        val up = ProtoReader(update).message(9)!!
        assertEquals(2, up.int(1))
        assertEquals("body", up.string(2))
        assertEquals("world", up.string(5))

        val sd = EvenHubProto.shutdown(23, 0)
        assertEquals(EvenHubCmd.SHUTDOWN, EvenHubProto.parse(sd).cmd)
        assertNotNull(ProtoReader(sd).message(11))
    }

    @Test
    fun parseSysInputEvent() {
        val sysEvent = ProtoWriter().apply { int(1, 3); int(2, 2) }.toByteArray()
        val devEvent = ProtoWriter().apply { message(3, sysEvent) }.toByteArray()
        val payload = ProtoWriter().apply {
            int(1, EvenHubCmd.DEVICE_EVENT)
            int(2, 5)
            message(13, devEvent)
        }.toByteArray()
        val ev = EvenHubProto.parse(payload)
        assertEquals(EvenHubCmd.DEVICE_EVENT, ev.cmd)
        assertEquals(5, ev.magic)
        assertNotNull(ev.sysEvent)
        assertEquals(3, ev.sysEvent!!.eventType)
        assertEquals(2, ev.sysEvent!!.eventSource)
        assertNull(ev.responseField)
        assertEquals("Input: Double tap (Ring touch)", EvenHubProto.describeEvent(ev))
    }

    @Test
    fun parseListInputEvent() {
        val list = ProtoWriter().apply {
            int(1, 2); string(2, "menu"); string(3, "item4"); int(4, 4)
        }.toByteArray()
        val devEvent = ProtoWriter().apply { message(1, list) }.toByteArray()
        val payload = ProtoWriter().apply { int(1, 2); int(2, 6); message(13, devEvent) }.toByteArray()
        val ev = EvenHubProto.parse(payload)
        assertEquals(2, ev.listEvent!!.containerId)
        assertEquals("menu", ev.listEvent!!.containerName)
        assertEquals(4, ev.listEvent!!.selectedIndex)
    }

    @Test
    fun parseResponseError() {
        val resp = ProtoWriter().apply { int(1, 1) }.toByteArray()
        val payload = ProtoWriter().apply {
            int(1, EvenHubCmd.CREATE_PAGE_ACK)
            int(2, 21)
            message(4, resp)
        }.toByteArray()
        val ev = EvenHubProto.parse(payload)
        assertEquals(EvenHubCmd.CREATE_PAGE_ACK, ev.cmd)
        assertEquals(4, ev.responseField)
        assertEquals(1, ev.responseError)
    }

    @Test
    fun responseSuccessCodesPerField() {
        // Text ack: field 10, ResCmdMsg = 8 (TEXT_DATA_SUCCESS)
        val textAck = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.TEXT_UPDATE_ACK); intAlways(2, 5)
            message(10, ProtoWriter().apply { intAlways(1, 8) }.toByteArray())
        }.toByteArray()
        val te = EvenHubProto.parse(textAck)
        assertEquals(10, te.responseField)
        assertEquals(8, te.responseError)
        assertTrue(te.isSuccess)
        assertEquals(8, EvenHubProto.successCodeForField(10))

        // Shutdown ack: field 12, code 10
        val sdAck = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.SHUTDOWN_ACK); intAlways(2, 6)
            message(12, ProtoWriter().apply { intAlways(1, 10) }.toByteArray())
        }.toByteArray()
        assertTrue(EvenHubProto.parse(sdAck).isSuccess)

        // Image ack uses ErrorCode field 8 inside field 6, success code 4
        val imgAck = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.IMAGE_RAW_DATA_ACK); intAlways(2, 7)
            message(6, ProtoWriter().apply { intAlways(8, 4) }.toByteArray())
        }.toByteArray()
        val ie = EvenHubProto.parse(imgAck)
        assertEquals(6, ie.responseField)
        assertEquals(4, ie.responseError)
        assertTrue(ie.isSuccess)

        // Wrong success code must not be treated as success
        val badAck = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.TEXT_UPDATE_ACK); intAlways(2, 5)
            message(10, ProtoWriter().apply { intAlways(1, 0) }.toByteArray())
        }.toByteArray()
        assertFalse(EvenHubProto.parse(badAck).isSuccess)
    }

    @Test
    fun audioCtrCommandAndResponse() {
        val cmd = EvenHubProto.audioCtr(true, 9)
        val r = ProtoReader(cmd)
        assertEquals(EvenHubCmd.AUDIO_CTR, r.int(1))
        assertEquals(9, r.int(2))
        assertEquals(1, r.message(18)!!.int(1))

        val ack = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.AUDIO_CTR_ACK); intAlways(2, 9)
            message(19, ProtoWriter().apply { intAlways(1, 1) }.toByteArray())
        }.toByteArray()
        val ev = EvenHubProto.parse(ack)
        assertEquals(19, ev.responseField)
        assertEquals(1, ev.audioEnabled)
        assertTrue(ev.isSuccess)
    }

    @Test
    fun imuAndMenuSubItemMessages() {
        val imu = EvenHubProto.imuCtrl(true, 10, 3)
        val ir = ProtoReader(imu)
        assertEquals(EvenHubCmd.OPEN_IMU, ir.int(1))
        assertEquals(1, ir.message(22)!!.int(1))
        assertEquals(10, ir.message(22)!!.int(2))
        val imuAck = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.IMU_ACK); intAlways(2, 3)
            message(23, ProtoWriter().apply { intAlways(1, 1) }.toByteArray())
        }.toByteArray()
        assertTrue(EvenHubProto.parse(imuAck).isSuccess)

        val subResp = EvenHubProto.menuSubItemSwitchResponse(10, 11, 0, 4)
        val sr = ProtoReader(subResp)
        assertEquals(EvenHubCmd.MENU_SUBITEM_SWITCH_RESPONSE, sr.int(1))
        assertEquals(0, sr.message(26)!!.int(3))
        val subReq = ProtoWriter().apply {
            intAlways(1, EvenHubCmd.MENU_SUBITEM_SWITCH_REQUEST); intAlways(2, 3)
            message(25, ProtoWriter().apply { intAlways(1, 10); intAlways(2, 11); intAlways(3, 2) }.toByteArray())
        }.toByteArray()
        val reqEv = EvenHubProto.parse(subReq)
        assertEquals(10, reqEv.menuSubParentId)
        assertEquals(11, reqEv.menuSubItemId)
        assertEquals(2, reqEv.menuSubIndex)
        val subAck = ProtoWriter().apply {
            intAlways(1, 23); intAlways(2, 4)
            message(26, ProtoWriter().apply { intAlways(1, 10); intAlways(2, 11); intAlways(3, 0) }.toByteArray())
        }.toByteArray()
        assertTrue(EvenHubProto.parse(subAck).isSuccess)
    }
}
