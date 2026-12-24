package com.even.kotlin.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EvenServicesProtoTest {
    @Test
    fun noteDirectionsMatchOfficialSchema() {
        val item = NoteProto.NoteItem("n1".toByteArray(), "10:00", true, "Title", "Summary")
        val list = NoteProto.listItem(5, 1, NoteProto.UpdateType.FULL, NoteProto.BatchDir.INIT, NoteProto.BatchStatus.OK, listOf(item), requestId = 7)
        val r = ProtoReader(list)
        assertEquals(NoteProto.AppCmd.LIST_ITEM, r.int(1))
        assertEquals(5, r.int(2))
        val li = r.message(3)!!
        assertEquals("n1", li.message(7)!!.bytes(1)!!.toString(Charsets.UTF_8))
        assertEquals("Title", li.message(7)!!.bytes(4)!!.toString(Charsets.UTF_8))
        assertEquals(7, li.int(10))

        val req = NoteProto.parse(G2Package.build(NoteProto.OsCmd.LIST_REQUEST, 9, 7,
            ProtoWriter().apply { intAlways(1, 2); intAlways(3, 44) }.toByteArray()))
        assertEquals(NoteProto.OsCmd.LIST_REQUEST, req.cmd)
        assertEquals(2, req.listReq!!.dir)
        assertEquals(44, req.listReq!!.requestId)

        val meta = NoteProto.detailMeta(1, byteArrayOf(1), "Title", "10:00", false, 3, 12, requestId = 5)
        assertEquals(2, ProtoReader(meta).int(1))
        assertEquals(4, ProtoReader(meta).all().first { it.number == 4 }!!.number)
    }

    @Test
    fun quicklistAndHealthRoundTrip() {
        val q = QuicklistProto.fullUpdate(3, listOf(
            QuicklistProto.QuicklistItem(1, 0, false, 0, "Water", 0, 0)
        ))
        val qp = QuicklistProto.parse(q)
        assertEquals(QuicklistProto.Cmd.MULT_ITEMS, qp.cmd)
        assertEquals(1, qp.multItems!!.items.size)
        assertEquals("Water", qp.multItems!!.items[0].title)

        val single = HealthProto.SingleData(HealthProto.DataType.STEPS, 8000, 4321.5, 5000.0, 0, 0, 0, 100.0, 9000.0)
        val parsed = HealthProto.parse(HealthProto.single(4, single))
        assertEquals(HealthProto.Cmd.SINGLE_DATA, parsed.cmd)
        assertEquals(4321.5, parsed.single!!.value, 0.0001)
        assertEquals(8000, parsed.single!!.goal)
    }

    @Test
    fun telepromptTerminalAndDashboardShapes() {
        val tp = TelepromptProto.start(7, TelepromptProto.TelepromptSetting(totalPages = 3, totalLines = 12))
        val tr = ProtoReader(tp)
        assertEquals(3, tr.message(3)!!.message(2)!!.int(4))
        assertEquals(TelepromptProto.Ctrl.START, tr.message(3)!!.int(1))

        val term = TerminalProto.open(9, TerminalProto.OpenContext(
            listOf(TerminalProto.Agent(1, "Even AI")), 0, emptyList()
        ))
        val tpkt = TerminalProto.parse(term)
        assertEquals(TerminalProto.Cmd.OPEN, tpkt.cmdId)
        assertEquals("Even AI", tpkt.open!!.agents[0].displayName)

        val dash = DashboardProto.weather(2, DashboardProto.Weather(22.0, statusString = "Clear"))
        val dr = ProtoReader(dash)
        assertEquals(DashboardProto.Cmd.APP_RECEIVE, dr.int(1))
        assertTrue(dr.message(4)!!.message(3) != null)

        val menu = MenuProto.sendMenuInfo(4, listOf(MenuProto.MenuItem(0, 1, "Translate", 5)))
        assertEquals("Translate", ProtoReader(menu).message(3)!!.message(2)!!.string(3))
    }
}
