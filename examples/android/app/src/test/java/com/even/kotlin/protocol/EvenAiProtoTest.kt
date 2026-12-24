package com.even.kotlin.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EvenAiProtoTest {
    @Test
    fun historyPageRequestRoundTrip() {
        val raw = EvenAiProto.historyPageRequest(7, 3, 12, EvenAiHistoryDirection.OLDER, 1_700_000_000L, 15)
        val p = EvenAiProto.parse(raw)
        assertEquals(EvenAiCmd.HISTORY, p.commandId)
        assertEquals(7, p.magic)
        assertEquals(3, p.sessionId)
        val h = p.history!!
        assertEquals(EvenAiHistoryPacketType.PAGE_REQUEST, h.packetType)
        val req = h.pageRequest!!
        assertEquals(12, req.requestId)
        assertEquals(EvenAiHistoryDirection.OLDER, req.direction)
        assertEquals(1_700_000_000L, req.anchorId)
        assertEquals(15, req.maxRecords)
    }

    @Test
    fun historyPageItemAndEndRoundTripWithTopicAndRecord() {
        val topic = EvenAiHistoryTopic(1, 99, "Conversation topic", 1000, 2000, 2, "12-15 10:00")
        val rec = EvenAiHistoryRecord(
            createdAtUtcS = 1500,
            ask = EvenAiAskInfo(text = "How's the weather?", turnId = 5, id = 1),
            reply = EvenAiReplyInfo(text = "It's sunny", fTextEnd = 1, turnId = 5, id = 2),
            skill = EvenAiSkillInfo(skillId = EvenAiSkill.BRIGHTNESS, skillInstanceId = 77, text = "Brightness")
        )
        val itemRaw = EvenAiProto.historyPageItem(1, 1, 4, EvenAiHistoryDirection.LATEST, 0, rec, topic)
        val item = EvenAiProto.parse(itemRaw).history!!.pageItem!!
        assertEquals(4, item.requestId)
        assertEquals(EvenAiHistoryDirection.LATEST, item.direction)
        assertEquals(0, item.itemIndex)
        assertEquals("Conversation topic", item.topic!!.title)
        assertEquals(99L, item.topic!!.anchorId)
        assertEquals("How's the weather?", item.record!!.ask!!.text)
        assertEquals("It's sunny", item.record!!.reply!!.text)
        assertEquals(EvenAiSkill.BRIGHTNESS, item.record!!.skill!!.skillId)

        val endRaw = EvenAiProto.historyPageEnd(1, 1, 4, EvenAiHistoryDirection.LATEST, itemCount = 1, hasOlder = true, hasNewer = false)
        val end = EvenAiProto.parse(endRaw).history!!.pageEnd!!
        assertEquals(4, end.requestId)
        assertEquals(1, end.itemCount)
        assertTrue(end.hasOlder)
        assertFalse(end.hasNewer)
        assertEquals(EvenAiHistoryStatus.OK, end.status)
    }

    @Test
    fun skillInfoAllUiModelsRoundTrip() {
        val info = EvenAiSkillInfo(
            streamEnable = 1, skillId = EvenAiSkill.CALENDAR, skillParam = 2,
            text = "Calendar", errorCode = 0, fTextEnd = 1, skillInstanceId = 555,
            actionUi = EvenAiSkillActionUI(
                primaryText = "Check calendar", secondaryText = "Today",
                actions = listOf(EvenAiSkillActionItem(1, "Open"), EvenAiSkillActionItem(2, "Cancel")),
                focusedActionId = 1, selectionMode = 0, selectedActionIds = listOf(1),
                minSelectionCount = 1, maxSelectionCount = 1
            ),
            itemListUi = EvenAiSkillItemListUI(
                resultText = "2 events today",
                textList = EvenAiSkillTextList(listOf("Meeting", "Lunch"), listOf("10:00", "12:30")),
                todoList = listOf(EvenAiSkillTodoItem("Drink water", "Today", false)),
                calendarList = listOf(EvenAiSkillCalendarItem("Design review", "10:00-11:00", "Room A"))
            ),
            valueUi = EvenAiSkillValueUI(brightnessPercent = 70, distance = 0, heightLevel = 2, resultText = "Brightness 70%"),
            featureUi = EvenAiSkillFeatureUI(EvenAiSkillFeature.TRANSLATE, "Translate", "Real-time"),
            turnId = 9, id = 10
        )
        val raw = EvenAiProto.skill(42, 2, info)
        val p = EvenAiProto.parse(raw)
        assertEquals(EvenAiCmd.SKILL, p.commandId)
        val s = p.skill!!
        assertEquals(EvenAiSkill.CALENDAR, s.skillId)
        assertEquals(555, s.skillInstanceId)
        assertEquals("Check calendar", s.actionUi!!.primaryText)
        assertEquals(listOf(1), s.actionUi!!.selectedActionIds)
        assertEquals(listOf("Meeting", "Lunch"), s.itemListUi!!.textList!!.items)
        assertEquals(listOf("10:00", "12:30"), s.itemListUi!!.textList!!.secondaryTexts)
        assertEquals("Drink water", s.itemListUi!!.todoList.single().title)
        assertFalse(s.itemListUi!!.todoList.single().completed)
        assertEquals("Room A", s.itemListUi!!.calendarList.single().locationText)
        assertEquals(70, s.valueUi!!.brightnessPercent)
        assertEquals(EvenAiSkillFeature.TRANSLATE, s.featureUi!!.feature)
        assertEquals(2, s.valueUi!!.heightLevel)
        assertEquals(9L, s.turnId)
        assertEquals(10L, s.id)
    }

    @Test
    fun skillActionEventsRoundTrip() {
        val confirm = EvenAiProto.parse(EvenAiProto.skillActionConfirm(1, 2, 777, listOf(1, 3)))
        assertEquals(EvenAiCmd.EVENT, confirm.commandId)
        assertEquals(EvenAiEventType.SKILL_ACTION_CONFIRM, confirm.event!!.event)
        assertEquals(777, confirm.event!!.skillAction!!.skillInstanceId)
        assertEquals(listOf(1, 3), confirm.event!!.skillAction!!.selectedActionIds)

        val timeout = EvenAiProto.parse(EvenAiProto.skillActionConfirmTimeout(1, 2, 777))
        assertEquals(EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT, timeout.event!!.event)
        assertEquals(777, timeout.event!!.skillActionConfirmTimeout!!.skillInstanceId)

        val cancel = EvenAiProto.parse(EvenAiProto.skillActionCancel(1, 2, 777))
        assertEquals(EvenAiEventType.SKILL_ACTION_CANCEL, cancel.event!!.event)
        assertEquals(777, cancel.event!!.skillActionCancel!!.skillInstanceId)

        val sugg = EvenAiProto.parse(EvenAiProto.suggestionConfirm(1, 2, 9))
        assertEquals(EvenAiEventType.SUGGESTION_CONFIRM, sugg.event!!.event)
        assertEquals(9, sugg.event!!.suggestionConfirm!!.suggestionId)
    }

    @Test
    fun existingEventAndAskStillParse() {
        val ev = EvenAiProto.parse(EvenAiProto.event(5, 1, EvenAiEventType.LONG_PRESS, longPressDurationType = 2))
        assertEquals(EvenAiEventType.LONG_PRESS, ev.event!!.event)
        assertEquals(2, ev.event!!.longPressDurationType)
        assertNotNull(EvenAiProto.parse(EvenAiProto.ask(1, 1, "hello", 0, 0, 0, 0, 3, 4)).ask)
    }
}
