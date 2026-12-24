package com.even.kotlin.protocol

/**
 * Even AI protocol (service 0x07, `EvenAIDataPackage`).
 *
 * Field numbers are taken from `even_ai.pb.dart` (blutter schema dump).
 * Command IDs confirmed from `proto_ai_ext.dart` asm:
 *   sendExit -> CTRL(1) field3, sendAsr -> ASK_INFO(3) field5,
 *   sendAnalyzeLoading -> ANALYSE_INFO(4) field6, sendAIReplay -> REPLY_INFO(5) field7,
 *   sendSkillUi -> SKILL(6) field8, sendEvenHeartbeat -> HEARTBEAT(9) field11,
 *   sendAiConfig -> CONFIG(10) field13, HOME(11) field15, HISTORY(12) field16,
 *   AGENT_SYNC(13)..AGENT_SWITCH_INFO(17) fields 17..21.
 * The remaining IDs 2(VAD)/7(PROMPT) are derived from the field ordering and the
 * enum's _byValue list (19 values total in pp.txt).
 */
object EvenAiCmd {
    const val NONE = 0
    const val CTRL = 1
    const val VAD_INFO = 2
    const val ASK_INFO = 3
    const val ANALYSE_INFO = 4
    const val REPLY_INFO = 5
    const val SKILL = 6
    const val PROMPT_INFO = 7
    const val EVENT = 8
    const val HEARTBEAT = 9
    const val CONFIG = 10
    const val HOME = 11
    const val HISTORY = 12
    const val AGENT_SYNC = 13
    const val AGENT_MENU_REQUEST = 14
    const val AGENT_SWITCH_REQUEST = 15
    const val AGENT_SWITCH_RESPONSE = 16
    const val AGENT_SWITCH_INFO = 17
}

object EvenAiStatus {
    const val UNKNOWN = 0
    const val WAKE_UP = 1
    const val EXIT = 3
    const val STANDBY = 4
}

object EvenAiEventType {
    const val NONE = 0
    const val SCROLL = 1
    const val STREAM_COMPLETE = 2
    const val DOUBLE_CLICK = 4
    const val LONG_PRESS = 5
    const val SKILL_ACTION_CONFIRM = 6
    const val SKILL_ACTION_CONFIRM_TIMEOUT = 7
    const val SKILL_ACTION_CANCEL = 8
    const val SUGGESTION_CONFIRM = 9
    const val HOME_REQUEST = 10
}

object EvenAiVad {
    const val UNKNOWN = 0
    const val START = 1
    const val END = 2
    const val TIMEOUT = 3
}

data class EvenAiControl(
    val status: Int,
    val errorCode: Int = 0,
    val triggerSource: Int? = null,
    val displayLayer: Int? = null
)

data class EvenAiConfig(
    val voiceSwitch: Int = 0,
    val streamSpeed: Int = 0,
    val errorCode: Int = 0,
    val duplexMode: Int = 0,
    val streamEnable: Int = 0,
    val autoExitTimeoutS: Int = 0
)

data class EvenAiVadInfo(val vadStatus: Int, val errorCode: Int = 0)
data class EvenAiAskInfo(
    val cmdCnt: Int = 0, val streamEnable: Int = 0, val textMode: Int = 0,
    val text: String = "", val errorCode: Int = 0, val replaceFrom: Int = 0,
    val turnId: Long = 0, val id: Long = 0
)

data class EvenAiReplyInfo(
    val cmdCnt: Int = 0, val streamEnable: Int = 0, val textMode: Int = 0,
    val text: String = "", val errorCode: Int = 0, val fTextEnd: Int = 0,
    val turnId: Long = 0, val id: Long = 0
)

data class EvenAiEventInfo(
    val event: Int, val errorCode: Int = 0, val longPressDurationType: Int? = null,
    val skillAction: EvenAiSkillActionEvent? = null,
    val skillActionConfirmTimeout: EvenAiSkillInstanceEvent? = null,
    val skillActionCancel: EvenAiSkillInstanceEvent? = null,
    val suggestionConfirm: EvenAiSuggestionConfirmEvent? = null
)

data class EvenAiHeartbeat(val hbCnt: Int = 0, val errorCode: Int = 0)
data class EvenAiPromptInfo(
    val promptType: Int = 0, val errorCode: Int = 0,
    val turnId: Long = 0, val id: Long = 0, val text: String = ""
)

data class EvenAiHomeInfo(val greeting: String = "", val suggestions: List<Pair<Int, String>> = emptyList())

data class EvenAiAgentItem(val agentId: Int, val name: String)
data class EvenAiAgentMenuInfo(
    val revision: Int = 0, val currentAgentId: Int = 0, val items: List<EvenAiAgentItem> = emptyList()
)
data class EvenAiAgentMenuRequest(val raw: Boolean = true)
data class EvenAiAgentSwitchRequest(val requestId: Int = 0, val revision: Int = 0, val agentId: Int = 0)
data class EvenAiAgentSwitchResponse(
    val requestId: Int = 0, val result: Int = 0, val revision: Int = 0, val currentAgentId: Int = 0
)
data class EvenAiAgentSwitchInfo(
    val id: Long = 0, val primaryText: String = "", val secondaryText: String = "", val anchorId: Long = 0
)

data class EvenAiPacket(
    val commandId: Int,
    val magic: Int,
    val sessionId: Int,
    val ctrl: EvenAiControl? = null,
    val vad: EvenAiVadInfo? = null,
    val ask: EvenAiAskInfo? = null,
    val analyseError: Int? = null,
    val reply: EvenAiReplyInfo? = null,
    val event: EvenAiEventInfo? = null,
    val heartbeat: EvenAiHeartbeat? = null,
    val prompt: EvenAiPromptInfo? = null,
    val home: EvenAiHomeInfo? = null,
    val commError: Int? = null,
    val config: EvenAiConfig? = null,
    val agentMenu: EvenAiAgentMenuInfo? = null,
    val agentMenuReq: Boolean = false,
    val agentSwitchReq: EvenAiAgentSwitchRequest? = null,
    val agentSwitchRsp: EvenAiAgentSwitchResponse? = null,
    val agentSwitchInfo: EvenAiAgentSwitchInfo? = null,
    val skill: EvenAiSkillInfo? = null,
    val history: EvenAiHistory? = null,
    val raw: ByteArray = ByteArray(0)
)


// ---- 2.5.0 Even AI HISTORY (field 16) / SKILL (field 8) ----

object EvenAiHistoryPacketType {
    const val UNKNOWN = 0
    const val PAGE_REQUEST = 1
    const val PAGE_ITEM = 2
    const val PAGE_END = 3
}

object EvenAiHistoryDirection {
    const val UNKNOWN = 0
    const val LATEST = 1
    const val OLDER = 2
    const val NEWER = 3
}

object EvenAiHistoryStatus {
    const val OK = 0
    const val ERROR = 1
}

object EvenAiSkill {
    const val NONE = 0
    const val BRIGHTNESS = 1
    const val TRANSLATE_CTRL = 2
    const val NOTIFICATION = 3
    const val TELEPROMPT = 4
    const val NAVIGATE = 5
    const val CONVERSATE = 6
    const val QUICKLIST = 7
    const val AUTO_BRIGHTNESS = 8
    const val NOTE = 9
    const val CALENDAR = 10
    const val EVENHUB = 11
    const val TERMINAL = 12
    const val EVEN_AI = 13

    fun name(id: Int): String = when (id) {
        NONE -> "None"; BRIGHTNESS -> "Brightness"; TRANSLATE_CTRL -> "Translate"; NOTIFICATION -> "Notifications"
        TELEPROMPT -> "Teleprompt"; NAVIGATE -> "Navigation"; CONVERSATE -> "Conversation"
        QUICKLIST -> "Quicklist"; AUTO_BRIGHTNESS -> "Auto brightness"; NOTE -> "Note"
        CALENDAR -> "Calendar"; EVENHUB -> "EvenHub"; TERMINAL -> "Terminal"; EVEN_AI -> "Even AI"
        else -> "Skill $id"
    }
}

object EvenAiSkillFeature {
    const val NONE = 0
    const val CONVERSATE = 1
    const val TRANSLATE = 2
    const val NAVIGATE = 3
    const val TELEPROMPT = 4
    const val EVENHUB = 5
    const val TERMINAL = 6
    const val EVEN_AI = 7

    fun name(id: Int): String = when (id) {
        NONE -> "None"; CONVERSATE -> "Conversation"; TRANSLATE -> "Translate"; NAVIGATE -> "Navigation"
        TELEPROMPT -> "Teleprompt"; EVENHUB -> "EvenHub"; TERMINAL -> "Terminal"; EVEN_AI -> "Even AI"
        else -> "Feature $id"
    }
}

data class EvenAiSkillActionItem(val actionId: Int = 0, val text: String = "")
data class EvenAiSkillActionUI(
    val primaryText: String = "",
    val secondaryText: String = "",
    val actions: List<EvenAiSkillActionItem> = emptyList(),
    val focusedActionId: Int = 0,
    val selectionMode: Int = 0,
    val selectedActionIds: List<Int> = emptyList(),
    val minSelectionCount: Int = 0,
    val maxSelectionCount: Int = 0
)
data class EvenAiSkillTextList(val items: List<String> = emptyList(), val secondaryTexts: List<String> = emptyList())
data class EvenAiSkillTodoItem(val title: String = "", val dueTimeText: String = "", val completed: Boolean = false)
data class EvenAiSkillCalendarItem(val title: String = "", val timeText: String = "", val locationText: String = "")
data class EvenAiSkillItemListUI(
    val resultText: String = "",
    val textList: EvenAiSkillTextList? = null,
    val todoList: List<EvenAiSkillTodoItem> = emptyList(),
    val calendarList: List<EvenAiSkillCalendarItem> = emptyList()
)
data class EvenAiSkillValueUI(
    val brightnessPercent: Int? = null,
    val distance: Int? = null,
    val heightLevel: Int? = null,
    val resultText: String = ""
)
data class EvenAiSkillFeatureUI(
    val feature: Int = EvenAiSkillFeature.NONE,
    val primaryText: String = "",
    val secondaryText: String = ""
)
data class EvenAiSkillInfo(
    val streamEnable: Int = 0,
    val skillId: Int = EvenAiSkill.NONE,
    val skillParam: Int = 0,
    val text: String = "",
    val errorCode: Int = 0,
    val fTextEnd: Int = 0,
    val skillInstanceId: Int = 0,
    val actionUi: EvenAiSkillActionUI? = null,
    val itemListUi: EvenAiSkillItemListUI? = null,
    val valueUi: EvenAiSkillValueUI? = null,
    val featureUi: EvenAiSkillFeatureUI? = null,
    val turnId: Long = 0,
    val id: Long = 0
)

data class EvenAiHistoryPageRequest(
    val requestId: Int = 0, val direction: Int = EvenAiHistoryDirection.LATEST,
    val anchorId: Long = 0, val maxRecords: Int = 0
)
data class EvenAiHistoryTopic(
    val topicId: Long = 0, val anchorId: Long = 0, val title: String = "",
    val startAtUtcS: Long = 0, val endAtUtcS: Long = 0,
    val recordCount: Int = 0, val timeText: String = ""
)
data class EvenAiHistoryRecord(
    val createdAtUtcS: Long = 0,
    val ask: EvenAiAskInfo? = null,
    val reply: EvenAiReplyInfo? = null,
    val skill: EvenAiSkillInfo? = null,
    val prompt: EvenAiPromptInfo? = null,
    val agentSwitchInfo: EvenAiAgentSwitchInfo? = null
)
data class EvenAiHistoryPageItem(
    val requestId: Int = 0, val direction: Int = 0, val itemIndex: Int = 0,
    val topic: EvenAiHistoryTopic? = null, val record: EvenAiHistoryRecord? = null
)
data class EvenAiHistoryPageEnd(
    val requestId: Int = 0, val direction: Int = 0, val status: Int = 0,
    val itemCount: Int = 0, val hasOlder: Boolean = false, val hasNewer: Boolean = false
)
data class EvenAiHistoryDeleteTopic(
    val topicId: Long = 0, val anchorId: Long = 0, val startAtUtcS: Long = 0,
    val endAtUtcS: Long = 0, val recordCount: Int = 0
)
data class EvenAiHistoryDeleteRecord(val id: Long = 0, val createdAtUtcS: Long = 0)
data class EvenAiHistory(
    val packetType: Int = 0,
    val pageRequest: EvenAiHistoryPageRequest? = null,
    val pageItem: EvenAiHistoryPageItem? = null,
    val pageEnd: EvenAiHistoryPageEnd? = null,
    val topic: EvenAiHistoryTopic? = null,
    val deleteRecord: EvenAiHistoryDeleteRecord? = null,
    val errorCode: Int = 0,
    val deleteTopic: EvenAiHistoryDeleteTopic? = null
)
data class EvenAiSkillActionEvent(val skillInstanceId: Int = 0, val selectedActionIds: List<Int> = emptyList())
data class EvenAiSkillInstanceEvent(val skillInstanceId: Int = 0)
data class EvenAiSuggestionConfirmEvent(val suggestionId: Int = 0)

object EvenAiProto {
    private fun packageWith(
        commandId: Int, magic: Int, field: Int, body: ByteArray, sessionId: Int
    ): ByteArray = ProtoWriter().apply {
        intAlways(1, commandId)
        intAlways(2, magic)
        message(field, body)
        intAlways(14, sessionId)
    }.toByteArray()

    fun ctrl(
        magic: Int, status: Int, sessionId: Int,
        triggerSource: Int? = null, displayLayer: Int? = null, errorCode: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, status)
            if (errorCode != 0) intAlways(2, errorCode)
            if (triggerSource != null || displayLayer != null) {
                val t = ProtoWriter().apply {
                    if (triggerSource != null) intAlways(1, triggerSource)
                    if (displayLayer != null) intAlways(2, displayLayer)
                }.toByteArray()
                message(3, t)
            }
        }.toByteArray()
        return packageWith(EvenAiCmd.CTRL, magic, 3, body, sessionId)
    }

    fun config(
        magic: Int, voiceSwitch: Int, streamSpeed: Int, duplexMode: Int,
        streamEnable: Int, autoExitTimeoutS: Int, sessionId: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, voiceSwitch)
            intAlways(2, streamSpeed)
            intAlways(4, duplexMode)
            intAlways(5, streamEnable)
            intAlways(6, autoExitTimeoutS)
        }.toByteArray()
        return packageWith(EvenAiCmd.CONFIG, magic, 13, body, sessionId)
    }

    fun ask(
        magic: Int, sessionId: Int, text: String, cmdCnt: Int = 0,
        streamEnable: Int = 0, textMode: Int = 0, replaceFrom: Int = 0,
        turnId: Long = 0, id: Long = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, cmdCnt)
            intAlways(2, streamEnable)
            intAlways(3, textMode)
            bytesAlways(4, text.toByteArray(Charsets.UTF_8))
            if (replaceFrom != 0) intAlways(6, replaceFrom)
            if (turnId != 0L) int64Always(7, turnId)
            if (id != 0L) int64Always(8, id)
        }.toByteArray()
        return packageWith(EvenAiCmd.ASK_INFO, magic, 5, body, sessionId)
    }

    fun analyse(magic: Int, sessionId: Int, errorCode: Int = 0): ByteArray {
        val body = ProtoWriter().apply { intAlways(1, errorCode) }.toByteArray()
        return packageWith(EvenAiCmd.ANALYSE_INFO, magic, 6, body, sessionId)
    }

    fun reply(
        magic: Int, sessionId: Int, text: String, cmdCnt: Int = 0,
        streamEnable: Int = 0, textMode: Int = 0, fTextEnd: Int = 0,
        turnId: Long = 0, id: Long = 0, errorCode: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, cmdCnt)
            intAlways(2, streamEnable)
            intAlways(3, textMode)
            bytesAlways(4, text.toByteArray(Charsets.UTF_8))
            if (errorCode != 0) intAlways(5, errorCode)
            intAlways(6, fTextEnd)
            if (turnId != 0L) int64Always(8, turnId)
            if (id != 0L) int64Always(9, id)
        }.toByteArray()
        return packageWith(EvenAiCmd.REPLY_INFO, magic, 7, body, sessionId)
    }

    fun event(
        magic: Int, sessionId: Int, event: Int, errorCode: Int = 0,
        longPressDurationType: Int? = null
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, event)
            if (errorCode != 0) intAlways(2, errorCode)
            if (longPressDurationType != null) {
                message(3, ProtoWriter().apply { intAlways(1, longPressDurationType) }.toByteArray())
            }
        }.toByteArray()
        return packageWith(EvenAiCmd.EVENT, magic, 10, body, sessionId)
    }

    fun heartbeat(magic: Int, sessionId: Int, hbCnt: Int): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, hbCnt)
        }.toByteArray()
        return packageWith(EvenAiCmd.HEARTBEAT, magic, 11, body, sessionId)
    }

    fun prompt(
        magic: Int, sessionId: Int, promptType: Int, turnId: Long = 0,
        id: Long = 0, text: String = ""
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, promptType)
            if (turnId != 0L) int64Always(3, turnId)
            if (id != 0L) int64Always(4, id)
            if (text.isNotEmpty()) bytesAlways(5, text.toByteArray(Charsets.UTF_8))
        }.toByteArray()
        return packageWith(EvenAiCmd.PROMPT_INFO, magic, 9, body, sessionId)
    }

    fun home(
        magic: Int, sessionId: Int, greeting: String, suggestions: List<Pair<Int, String>>, errorCode: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            bytesAlways(1, greeting.toByteArray(Charsets.UTF_8))
            suggestions.forEach { (id, text) ->
                message(2, ProtoWriter().apply {
                    intAlways(1, id); bytesAlways(2, text.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
            if (errorCode != 0) intAlways(3, errorCode)
        }.toByteArray()
        return packageWith(EvenAiCmd.HOME, magic, 15, body, sessionId)
    }

    fun agentMenu(magic: Int, sessionId: Int, menu: EvenAiAgentMenuInfo, commandId: Int = EvenAiCmd.AGENT_SYNC): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, menu.revision)
            intAlways(2, menu.currentAgentId)
            menu.items.forEach { item ->
                message(3, ProtoWriter().apply {
                    intAlways(1, item.agentId)
                    bytesAlways(2, item.name.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
        }.toByteArray()
        return packageWith(commandId, magic, 17, body, sessionId)
    }

    fun agentSwitchRequest(magic: Int, sessionId: Int, req: EvenAiAgentSwitchRequest): ByteArray =
        packageWith(EvenAiCmd.AGENT_SWITCH_REQUEST, magic, 19, ProtoWriter().apply {
            intAlways(1, req.requestId); intAlways(2, req.revision); intAlways(3, req.agentId)
        }.toByteArray(), sessionId)

    fun agentSwitchResponse(magic: Int, sessionId: Int, rsp: EvenAiAgentSwitchResponse): ByteArray =
        packageWith(EvenAiCmd.AGENT_SWITCH_RESPONSE, magic, 20, ProtoWriter().apply {
            intAlways(1, rsp.requestId); intAlways(2, rsp.result)
            intAlways(3, rsp.revision); intAlways(4, rsp.currentAgentId)
        }.toByteArray(), sessionId)

    fun agentSwitchInfo(magic: Int, sessionId: Int, info: EvenAiAgentSwitchInfo): ByteArray =
        packageWith(EvenAiCmd.AGENT_SWITCH_INFO, magic, 21, ProtoWriter().apply {
            int64Always(1, info.id)
            bytesAlways(2, info.primaryText.toByteArray(Charsets.UTF_8))
            bytesAlways(3, info.secondaryText.toByteArray(Charsets.UTF_8))
            int64Always(4, info.anchorId)
        }.toByteArray(), sessionId)

    /** Split UTF-8 text into chunks that each fit maxBytes without breaking a code point. */
    fun splitText(text: String, maxBytes: Int = 512): List<String> {
        if (text.isEmpty()) return listOf("")
        if (text.toByteArray(Charsets.UTF_8).size <= maxBytes) return listOf(text)
        val out = mutableListOf<String>()
        val sb = StringBuilder()
        var bytes = 0
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            val chars = Character.charCount(cp)
            val piece = text.substring(i, i + chars)
            val len = piece.toByteArray(Charsets.UTF_8).size
            if (bytes + len > maxBytes && sb.isNotEmpty()) {
                out.add(sb.toString())
                sb.clear()
                bytes = 0
            }
            sb.append(piece)
            bytes += len
            i += chars
        }
        if (sb.isNotEmpty()) out.add(sb.toString())
        return out
    }

    // ---- HISTORY builders (command 12, field 16) ----

    fun historyPageRequest(
        magic: Int, sessionId: Int, requestId: Int, direction: Int,
        anchorId: Long = 0, maxRecords: Int = 20
    ): ByteArray {
        val req = ProtoWriter().apply {
            intAlways(1, requestId)
            intAlways(2, direction)
            int64(3, anchorId)
            intAlways(4, maxRecords)
        }.toByteArray()
        val hist = ProtoWriter().apply {
            intAlways(1, EvenAiHistoryPacketType.PAGE_REQUEST)
            message(2, req)
        }.toByteArray()
        return packageWith(EvenAiCmd.HISTORY, magic, 16, hist, sessionId)
    }

    fun historyPageItem(
        magic: Int, sessionId: Int, requestId: Int, direction: Int, itemIndex: Int,
        record: EvenAiHistoryRecord, topic: EvenAiHistoryTopic? = null
    ): ByteArray {
        val item = ProtoWriter().apply {
            intAlways(1, requestId)
            intAlways(2, direction)
            intAlways(3, itemIndex)
            topic?.let { message(4, encodeHistoryTopic(it)) }
            message(5, encodeHistoryRecord(record))
        }.toByteArray()
        val hist = ProtoWriter().apply {
            intAlways(1, EvenAiHistoryPacketType.PAGE_ITEM)
            message(3, item)
        }.toByteArray()
        return packageWith(EvenAiCmd.HISTORY, magic, 16, hist, sessionId)
    }

    fun historyPageEnd(
        magic: Int, sessionId: Int, requestId: Int, direction: Int,
        status: Int = EvenAiHistoryStatus.OK, itemCount: Int,
        hasOlder: Boolean, hasNewer: Boolean
    ): ByteArray {
        val end = ProtoWriter().apply {
            intAlways(1, requestId)
            intAlways(2, direction)
            intAlways(3, status)
            intAlways(4, itemCount)
            bool(5, hasOlder)
            bool(6, hasNewer)
        }.toByteArray()
        val hist = ProtoWriter().apply {
            intAlways(1, EvenAiHistoryPacketType.PAGE_END)
            message(4, end)
        }.toByteArray()
        return packageWith(EvenAiCmd.HISTORY, magic, 16, hist, sessionId)
    }

    private fun encodeHistoryTopic(t: EvenAiHistoryTopic): ByteArray = ProtoWriter().apply {
        int64(1, t.topicId); int64(2, t.anchorId)
        bytesAlways(3, t.title.toByteArray(Charsets.UTF_8))
        int64(4, t.startAtUtcS); int64(5, t.endAtUtcS)
        intAlways(6, t.recordCount)
        bytesAlways(7, t.timeText.toByteArray(Charsets.UTF_8))
    }.toByteArray()

    private fun encodeHistoryRecord(r: EvenAiHistoryRecord): ByteArray = ProtoWriter().apply {
        int64(1, r.createdAtUtcS)
        r.ask?.let { a ->
            message(2, ProtoWriter().apply {
                intAlways(1, a.cmdCnt); intAlways(2, a.streamEnable); intAlways(3, a.textMode)
                bytesAlways(4, a.text.toByteArray(Charsets.UTF_8))
                intAlways(5, a.errorCode); intAlways(6, a.replaceFrom)
                int64(7, a.turnId); int64(8, a.id)
            }.toByteArray())
        }
        r.reply?.let { rp ->
            message(3, ProtoWriter().apply {
                intAlways(1, rp.cmdCnt); intAlways(2, rp.streamEnable); intAlways(3, rp.textMode)
                bytesAlways(4, rp.text.toByteArray(Charsets.UTF_8))
                intAlways(5, rp.errorCode); intAlways(6, rp.fTextEnd)
                int64(8, rp.turnId); int64(9, rp.id)
            }.toByteArray())
        }
        r.skill?.let { message(4, encodeSkillInfo(it)) }
        r.prompt?.let { p ->
            message(5, ProtoWriter().apply {
                intAlways(1, p.promptType); intAlways(2, p.errorCode)
                int64(3, p.turnId); int64(4, p.id)
                bytesAlways(5, p.text.toByteArray(Charsets.UTF_8))
            }.toByteArray())
        }
        r.agentSwitchInfo?.let { a ->
            message(6, ProtoWriter().apply {
                int64Always(1, a.id)
                bytesAlways(2, a.primaryText.toByteArray(Charsets.UTF_8))
                bytesAlways(3, a.secondaryText.toByteArray(Charsets.UTF_8))
                int64Always(4, a.anchorId)
            }.toByteArray())
        }
    }.toByteArray()

    // ---- SKILL builders (command 6, field 8) ----

    fun encodeSkillActionUi(ui: EvenAiSkillActionUI): ByteArray = ProtoWriter().apply {
        bytesAlways(1, ui.primaryText.toByteArray(Charsets.UTF_8))
        bytesAlways(2, ui.secondaryText.toByteArray(Charsets.UTF_8))
        ui.actions.forEach { a ->
            message(3, ProtoWriter().apply {
                intAlways(1, a.actionId); bytesAlways(2, a.text.toByteArray(Charsets.UTF_8))
            }.toByteArray())
        }
        intAlways(4, ui.focusedActionId)
        intAlways(5, ui.selectionMode)
        ui.selectedActionIds.forEach { intAlways(6, it) }
        intAlways(7, ui.minSelectionCount); intAlways(8, ui.maxSelectionCount)
    }.toByteArray()

    fun encodeSkillInfo(s: EvenAiSkillInfo): ByteArray = ProtoWriter().apply {
        intAlways(1, s.streamEnable)
        intAlways(2, s.skillId)
        intAlways(3, s.skillParam)
        bytesAlways(4, s.text.toByteArray(Charsets.UTF_8))
        intAlways(5, s.errorCode)
        intAlways(6, s.fTextEnd)
        intAlways(7, s.skillInstanceId)
        s.actionUi?.let { message(8, encodeSkillActionUi(it)) }
        s.itemListUi?.let { ui ->
            message(9, ProtoWriter().apply {
                bytesAlways(1, ui.resultText.toByteArray(Charsets.UTF_8))
                ui.textList?.let { tl ->
                    message(2, ProtoWriter().apply {
                        tl.items.forEach { bytesAlways(1, it.toByteArray(Charsets.UTF_8)) }
                        tl.secondaryTexts.forEach { bytesAlways(2, it.toByteArray(Charsets.UTF_8)) }
                    }.toByteArray())
                }
                if (ui.todoList.isNotEmpty()) {
                    message(3, ProtoWriter().apply {
                        ui.todoList.forEach { t ->
                            message(1, ProtoWriter().apply {
                                bytesAlways(1, t.title.toByteArray(Charsets.UTF_8))
                                bytesAlways(2, t.dueTimeText.toByteArray(Charsets.UTF_8))
                                boolAlways(3, t.completed)
                            }.toByteArray())
                        }
                    }.toByteArray())
                }
                if (ui.calendarList.isNotEmpty()) {
                    message(4, ProtoWriter().apply {
                        ui.calendarList.forEach { c ->
                            message(1, ProtoWriter().apply {
                                bytesAlways(1, c.title.toByteArray(Charsets.UTF_8))
                                bytesAlways(2, c.timeText.toByteArray(Charsets.UTF_8))
                                bytesAlways(3, c.locationText.toByteArray(Charsets.UTF_8))
                            }.toByteArray())
                        }
                    }.toByteArray())
                }
            }.toByteArray())
        }
        s.valueUi?.let { ui ->
            message(10, ProtoWriter().apply {
                ui.brightnessPercent?.let { intAlways(1, it) }
                ui.distance?.let { intAlways(2, it) }
                ui.heightLevel?.let { intAlways(3, it) }
                bytesAlways(4, ui.resultText.toByteArray(Charsets.UTF_8))
            }.toByteArray())
        }
        s.featureUi?.let { ui ->
            message(11, ProtoWriter().apply {
                intAlways(1, ui.feature)
                bytesAlways(2, ui.primaryText.toByteArray(Charsets.UTF_8))
                bytesAlways(3, ui.secondaryText.toByteArray(Charsets.UTF_8))
            }.toByteArray())
        }
        int64(13, s.turnId)
        int64(14, s.id)
    }.toByteArray()

    fun skill(magic: Int, sessionId: Int, info: EvenAiSkillInfo): ByteArray =
        packageWith(EvenAiCmd.SKILL, magic, 8, encodeSkillInfo(info), sessionId)

    fun skillActionConfirm(
        magic: Int, sessionId: Int, skillInstanceId: Int, selectedActionIds: List<Int>, errorCode: Int = 0
    ): ByteArray {
        val ev = ProtoWriter().apply {
            intAlways(1, EvenAiEventType.SKILL_ACTION_CONFIRM)
            if (errorCode != 0) intAlways(2, errorCode)
            message(4, ProtoWriter().apply {
                intAlways(1, skillInstanceId)
                selectedActionIds.forEach { intAlways(2, it) }
            }.toByteArray())
        }.toByteArray()
        return packageWith(EvenAiCmd.EVENT, magic, 10, ev, sessionId)
    }

    fun skillActionConfirmTimeout(magic: Int, sessionId: Int, skillInstanceId: Int): ByteArray {
        val ev = ProtoWriter().apply {
            intAlways(1, EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT)
            message(5, ProtoWriter().apply { intAlways(1, skillInstanceId) }.toByteArray())
        }.toByteArray()
        return packageWith(EvenAiCmd.EVENT, magic, 10, ev, sessionId)
    }

    fun skillActionCancel(magic: Int, sessionId: Int, skillInstanceId: Int): ByteArray {
        val ev = ProtoWriter().apply {
            intAlways(1, EvenAiEventType.SKILL_ACTION_CANCEL)
            message(6, ProtoWriter().apply { intAlways(1, skillInstanceId) }.toByteArray())
        }.toByteArray()
        return packageWith(EvenAiCmd.EVENT, magic, 10, ev, sessionId)
    }

    fun suggestionConfirm(magic: Int, sessionId: Int, suggestionId: Int): ByteArray {
        val ev = ProtoWriter().apply {
            intAlways(1, EvenAiEventType.SUGGESTION_CONFIRM)
            message(7, ProtoWriter().apply { intAlways(1, suggestionId) }.toByteArray())
        }.toByteArray()
        return packageWith(EvenAiCmd.EVENT, magic, 10, ev, sessionId)
    }

    // ---- Skill/history parsers ----

    internal fun parseSkillInfo(m: ProtoReader): EvenAiSkillInfo {
        val actionUi = m.message(8)?.let { a ->
            EvenAiSkillActionUI(
                primaryText = a.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                secondaryText = a.bytes(2)?.toString(Charsets.UTF_8) ?: "",
                actions = a.messages(3).map { EvenAiSkillActionItem(it.int(1) ?: 0, it.bytes(2)?.toString(Charsets.UTF_8) ?: "") },
                focusedActionId = a.int(4) ?: 0,
                selectionMode = a.int(5) ?: 0,
                selectedActionIds = a.repeatedInts(6),
                minSelectionCount = a.int(7) ?: 0,
                maxSelectionCount = a.int(8) ?: 0
            )
        }
        val itemListUi = m.message(9)?.let { il ->
            val textList = il.message(2)?.let { tl ->
                EvenAiSkillTextList(
                    items = tl.all().filter { it.number == 1 && it.wireType == 2 }
                        .mapNotNull { it.bytes?.toString(Charsets.UTF_8) },
                    secondaryTexts = tl.all().filter { it.number == 2 && it.wireType == 2 }
                        .mapNotNull { it.bytes?.toString(Charsets.UTF_8) }
                )
            }
            EvenAiSkillItemListUI(
                resultText = il.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                textList = textList,
                todoList = il.message(3)?.messages(1)?.map { t ->
                    EvenAiSkillTodoItem(
                        title = t.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                        dueTimeText = t.bytes(2)?.toString(Charsets.UTF_8) ?: "",
                        completed = t.bool(3) ?: false
                    )
                } ?: emptyList(),
                calendarList = il.message(4)?.messages(1)?.map { c ->
                    EvenAiSkillCalendarItem(
                        title = c.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                        timeText = c.bytes(2)?.toString(Charsets.UTF_8) ?: "",
                        locationText = c.bytes(3)?.toString(Charsets.UTF_8) ?: ""
                    )
                } ?: emptyList()
            )
        }
        val valueUi = m.message(10)?.let { v ->
            EvenAiSkillValueUI(
                brightnessPercent = if (v.has(1)) (v.int(1) ?: 0) else null,
                distance = if (v.has(2)) (v.int(2) ?: 0) else null,
                heightLevel = if (v.has(3)) (v.int(3) ?: 0) else null,
                resultText = v.bytes(4)?.toString(Charsets.UTF_8) ?: ""
            )
        }
        val featureUi = m.message(11)?.let { f ->
            EvenAiSkillFeatureUI(
                feature = f.int(1) ?: 0,
                primaryText = f.bytes(2)?.toString(Charsets.UTF_8) ?: "",
                secondaryText = f.bytes(3)?.toString(Charsets.UTF_8) ?: ""
            )
        }
        return EvenAiSkillInfo(
            streamEnable = m.int(1) ?: 0, skillId = m.int(2) ?: 0, skillParam = m.int(3) ?: 0,
            text = m.bytes(4)?.toString(Charsets.UTF_8) ?: "", errorCode = m.int(5) ?: 0,
            fTextEnd = m.int(6) ?: 0, skillInstanceId = m.int(7) ?: 0,
            actionUi = actionUi, itemListUi = itemListUi, valueUi = valueUi, featureUi = featureUi,
            turnId = m.varint(13) ?: 0, id = m.varint(14) ?: 0
        )
    }

    private fun parseAskInfo(m: ProtoReader) = EvenAiAskInfo(
        cmdCnt = m.int(1) ?: 0, streamEnable = m.int(2) ?: 0, textMode = m.int(3) ?: 0,
        text = m.bytes(4)?.toString(Charsets.UTF_8) ?: "", errorCode = m.int(5) ?: 0,
        replaceFrom = m.int(6) ?: 0, turnId = m.varint(7) ?: 0, id = m.varint(8) ?: 0
    )

    private fun parseReplyInfo(m: ProtoReader) = EvenAiReplyInfo(
        cmdCnt = m.int(1) ?: 0, streamEnable = m.int(2) ?: 0, textMode = m.int(3) ?: 0,
        text = m.bytes(4)?.toString(Charsets.UTF_8) ?: "", errorCode = m.int(5) ?: 0,
        fTextEnd = m.int(6) ?: 0, turnId = m.varint(8) ?: 0, id = m.varint(9) ?: 0
    )

    private fun parseHistoryTopic(m: ProtoReader) = EvenAiHistoryTopic(
        topicId = m.varint(1) ?: 0, anchorId = m.varint(2) ?: 0,
        title = m.bytes(3)?.toString(Charsets.UTF_8) ?: "",
        startAtUtcS = m.varint(4) ?: 0, endAtUtcS = m.varint(5) ?: 0,
        recordCount = m.int(6) ?: 0, timeText = m.bytes(7)?.toString(Charsets.UTF_8) ?: ""
    )

    private fun parseHistoryRecord(m: ProtoReader) = EvenAiHistoryRecord(
        createdAtUtcS = m.varint(1) ?: 0,
        ask = m.message(2)?.let { parseAskInfo(it) },
        reply = m.message(3)?.let { parseReplyInfo(it) },
        skill = m.message(4)?.let { parseSkillInfo(it) },
        prompt = m.message(5)?.let { p ->
            EvenAiPromptInfo(
                promptType = p.int(1) ?: 0, errorCode = p.int(2) ?: 0,
                turnId = p.varint(3) ?: 0, id = p.varint(4) ?: 0,
                text = p.bytes(5)?.toString(Charsets.UTF_8) ?: ""
            )
        },
        agentSwitchInfo = m.message(6)?.let { a ->
            EvenAiAgentSwitchInfo(
                id = a.varint(1) ?: 0,
                primaryText = a.bytes(2)?.toString(Charsets.UTF_8) ?: "",
                secondaryText = a.bytes(3)?.toString(Charsets.UTF_8) ?: "",
                anchorId = a.varint(4) ?: 0
            )
        }
    )

    private fun parseHistory(m: ProtoReader): EvenAiHistory = EvenAiHistory(
        packetType = m.int(1) ?: 0,
        pageRequest = m.message(2)?.let { r ->
            EvenAiHistoryPageRequest(
                requestId = r.int(1) ?: 0, direction = r.int(2) ?: 0,
                anchorId = r.varint(3) ?: 0, maxRecords = r.int(4) ?: 0
            )
        },
        pageItem = m.message(3)?.let { it2 ->
            EvenAiHistoryPageItem(
                requestId = it2.int(1) ?: 0, direction = it2.int(2) ?: 0, itemIndex = it2.int(3) ?: 0,
                topic = it2.message(4)?.let { parseHistoryTopic(it) },
                record = it2.message(5)?.let { parseHistoryRecord(it) }
            )
        },
        pageEnd = m.message(4)?.let { e ->
            EvenAiHistoryPageEnd(
                requestId = e.int(1) ?: 0, direction = e.int(2) ?: 0, status = e.int(3) ?: 0,
                itemCount = e.int(4) ?: 0, hasOlder = e.bool(5) ?: false, hasNewer = e.bool(6) ?: false
            )
        },
        topic = m.message(5)?.let { parseHistoryTopic(it) },
        deleteRecord = m.message(6)?.let { d -> EvenAiHistoryDeleteRecord(d.varint(1) ?: 0, d.varint(2) ?: 0) },
        errorCode = m.int(7) ?: 0,
        deleteTopic = m.message(8)?.let { d ->
            EvenAiHistoryDeleteTopic(
                topicId = d.varint(1) ?: 0, anchorId = d.varint(2) ?: 0,
                startAtUtcS = d.varint(3) ?: 0, endAtUtcS = d.varint(4) ?: 0,
                recordCount = d.int(5) ?: 0
            )
        }
    )

    fun parse(payload: ByteArray): EvenAiPacket {
        val r = ProtoReader(payload)
        val cmd = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        val sessionId = r.int(14) ?: 0
        var ctrl: EvenAiControl? = null
        r.message(3)?.let { m ->
            ctrl = EvenAiControl(
                status = m.int(1) ?: 0,
                errorCode = m.int(2) ?: 0,
                triggerSource = m.message(3)?.let { t -> if (t.has(1)) t.int(1) else null },
                displayLayer = m.message(3)?.let { t -> if (t.has(2)) t.int(2) else null }
            )
        }
        val vad = r.message(4)?.let { EvenAiVadInfo(it.int(1) ?: 0, it.int(2) ?: 0) }
        val ask = r.message(5)?.let { m ->
            EvenAiAskInfo(
                cmdCnt = m.int(1) ?: 0, streamEnable = m.int(2) ?: 0, textMode = m.int(3) ?: 0,
                text = m.bytes(4)?.toString(Charsets.UTF_8) ?: "",
                errorCode = m.int(5) ?: 0, replaceFrom = m.int(6) ?: 0,
                turnId = m.varint(7) ?: 0, id = m.varint(8) ?: 0
            )
        }
        val analyseError = r.message(6)?.let { it.int(1) ?: 0 }
        val reply = r.message(7)?.let { m ->
            EvenAiReplyInfo(
                cmdCnt = m.int(1) ?: 0, streamEnable = m.int(2) ?: 0, textMode = m.int(3) ?: 0,
                text = m.bytes(4)?.toString(Charsets.UTF_8) ?: "",
                errorCode = m.int(5) ?: 0, fTextEnd = m.int(6) ?: 0,
                turnId = m.varint(8) ?: 0, id = m.varint(9) ?: 0
            )
        }
        val event = r.message(10)?.let { m ->
            EvenAiEventInfo(
                event = m.int(1) ?: 0, errorCode = m.int(2) ?: 0,
                longPressDurationType = m.message(3)?.let { lp -> if (lp.has(1)) lp.int(1) else null },
                skillAction = m.message(4)?.let { sa ->
                    EvenAiSkillActionEvent(sa.int(1) ?: 0, sa.repeatedInts(2))
                },
                skillActionConfirmTimeout = m.message(5)?.let { t -> EvenAiSkillInstanceEvent(t.int(1) ?: 0) },
                skillActionCancel = m.message(6)?.let { c -> EvenAiSkillInstanceEvent(c.int(1) ?: 0) },
                suggestionConfirm = m.message(7)?.let { sg -> EvenAiSuggestionConfirmEvent(sg.int(1) ?: 0) }
            )
        }
        val heartbeat = r.message(11)?.let { EvenAiHeartbeat(it.int(1) ?: 0, it.int(2) ?: 0) }
        val commError = r.message(12)?.let { it.int(1) ?: 0 }
        val config = r.message(13)?.let { m ->
            EvenAiConfig(
                voiceSwitch = m.int(1) ?: 0, streamSpeed = m.int(2) ?: 0,
                errorCode = m.int(3) ?: 0, duplexMode = m.int(4) ?: 0,
                streamEnable = m.int(5) ?: 0, autoExitTimeoutS = m.int(6) ?: 0
            )
        }
        val prompt = r.message(9)?.let { m ->
            EvenAiPromptInfo(
                promptType = m.int(1) ?: 0, errorCode = m.int(2) ?: 0,
                turnId = m.varint(3) ?: 0, id = m.varint(4) ?: 0,
                text = m.bytes(5)?.toString(Charsets.UTF_8) ?: ""
            )
        }
        val home = r.message(15)?.let { m ->
            EvenAiHomeInfo(
                greeting = m.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                suggestions = m.messages(2).map {
                    (it.int(1) ?: 0) to (it.bytes(2)?.toString(Charsets.UTF_8) ?: "")
                }
            )
        }
        val agentMenu = r.message(17)?.let { m ->
            EvenAiAgentMenuInfo(
                revision = m.int(1) ?: 0,
                currentAgentId = m.int(2) ?: 0,
                items = m.messages(3).map { item ->
                    EvenAiAgentItem(item.int(1) ?: 0, item.bytes(2)?.toString(Charsets.UTF_8) ?: item.string(2) ?: "")
                }
            )
        }
        val agentSwitchReq = r.message(19)?.let { m ->
            EvenAiAgentSwitchRequest(m.int(1) ?: 0, m.int(2) ?: 0, m.int(3) ?: 0)
        }
        val agentSwitchRsp = r.message(20)?.let { m ->
            EvenAiAgentSwitchResponse(m.int(1) ?: 0, m.int(2) ?: 0, m.int(3) ?: 0, m.int(4) ?: 0)
        }
        val agentSwitchInfo = r.message(21)?.let { m ->
            EvenAiAgentSwitchInfo(
                id = m.varint(1) ?: 0,
                primaryText = m.bytes(2)?.toString(Charsets.UTF_8) ?: "",
                secondaryText = m.bytes(3)?.toString(Charsets.UTF_8) ?: "",
                anchorId = m.varint(4) ?: 0
            )
        }
        val skillInfo = r.message(8)?.let { parseSkillInfo(it) }
        val history = r.message(16)?.let { parseHistory(it) }
        return EvenAiPacket(
            commandId = cmd, magic = magic, sessionId = sessionId, ctrl = ctrl, vad = vad,
            ask = ask, analyseError = analyseError, reply = reply, event = event,
            heartbeat = heartbeat, prompt = prompt, home = home, commError = commError,
            config = config, agentMenu = agentMenu, agentMenuReq = r.has(18),
            agentSwitchReq = agentSwitchReq, agentSwitchRsp = agentSwitchRsp,
            agentSwitchInfo = agentSwitchInfo, skill = skillInfo, history = history, raw = payload
        )
    }
}
