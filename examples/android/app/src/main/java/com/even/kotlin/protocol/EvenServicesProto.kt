package com.even.kotlin.protocol

/**
 * G2 mini-app protocols for services not covered by EvenProtocols.kt:
 * Teleprompt(0x06), Navigation(0x08), Transcribe(0x0A), Conversate(0x0B),
 * Dashboard(0x01), Menu(0x03), Terminal(0x30), Onboarding(0x10),
 * Logger(0x0F), Tracepoint(0x11), DashboardExt(0x1F).
 *
 * Field numbers come from the official 2.5.0 schema dump / appendix tree.
 * Several command-id enums were dead-code-eliminated in the AOT snapshot; the
 * package builders accept an explicit commandId (default 0). Per the analysis
 * report the glasses dispatches on the payload oneof field, so commandId=0
 * with the right field is a working fallback where ids are unknown.
 */

// ---------------- Teleprompt (0x06) ----------------

object TelepromptProto {
    object Ctrl { const val NONE = 0; const val START = 1; const val PAUSE = 2; const val RESUME = 3; const val CLOSE = 4 }
    object Mode { const val AI = 0; const val MANUAL = 1; const val AUTO = 2 }
    object ScrollMode { const val UNKNOWN = 0 }
    object Err { const val SUCCESS = 0; const val FAIL = 7 }
    const val SID = 0x06

    data class TelepromptSetting(
        val mode: Int = Mode.MANUAL, val startPageId: Int = 0, val startLineId: Int = 0,
        val totalPages: Int = 0, val totalLines: Int = 0, val displayWidth: Int = 0,
        val scrollIntervalMs: Int = 0, val countdownSeconds: Int = 0,
        val displayLines: Int = 0, val scrollMode: Int = 0
    )
    data class FileInfo(val fileId: String, val filename: String)
    data class PageData(val pageId: Int, val pageLineCount: Int, val pageText: String)
    data class HeartBeat(val appPageId: Int, val appLineId: Int, val osPageId: Int, val osLineId: Int)
    data class FileList(val files: List<FileInfo>, val menuMode: Int?)
    data class StatusNotify(val cmd: Int, val errCode: Int)
    data class ScrollSync(val pageId: Int, val lineId: Int)
    data class PageReq(val pageId: Int)
    data class AiSync(val pageId: Int, val lineId: Int, val charId: Int)

    data class TelepromptPacket(
        val cmdId: Int, val magic: Int,
        val ctrlCmd: Int?, val ctrlErr: Int?, val startSettings: TelepromptSetting?,
        val fileList: FileList?, val pageData: PageData?, val aiSync: AiSync?,
        val statusNotify: StatusNotify?, val fileListReq: Boolean,
        val fileSelect: String?, val pageDataReq: PageReq?,
        val scrollSync: ScrollSync?, val commErr: Int?, val heartBeat: HeartBeat?,
        val loadDoneStart: Int?, val loadDoneEnd: Int?,
        val modeSwitchReq: Int?, val modeSwitchRspErr: Int?,
        val endSessionReq: Boolean, val globalMode: Int?
    )

    private fun settingBody(s: TelepromptSetting): ByteArray = ProtoWriter().apply {
        intAlways(1, s.mode); intAlways(2, s.startPageId); intAlways(3, s.startLineId)
        intAlways(4, s.totalPages); intAlways(5, s.totalLines); intAlways(6, s.displayWidth)
        intAlways(7, s.scrollIntervalMs); intAlways(8, s.countdownSeconds)
        intAlways(9, s.displayLines); intAlways(10, s.scrollMode)
    }.toByteArray()

    fun control(cmd: Int, magic: Int, setting: TelepromptSetting? = null, commandId: Int = 0): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, cmd)
            if (setting != null) message(2, settingBody(setting))
        }.toByteArray()
        return G2Package.build(commandId, magic, 3, body)
    }
    fun start(magic: Int, setting: TelepromptSetting, commandId: Int = 0): ByteArray =
        control(Ctrl.START, magic, setting, commandId)
    fun pause(magic: Int, commandId: Int = 0): ByteArray = control(Ctrl.PAUSE, magic, commandId = commandId)
    fun resume(magic: Int, commandId: Int = 0): ByteArray = control(Ctrl.RESUME, magic, commandId = commandId)
    fun close(magic: Int, commandId: Int = 0): ByteArray = control(Ctrl.CLOSE, magic, commandId = commandId)

    fun fileList(magic: Int, files: List<FileInfo>, menuMode: Int = Mode.MANUAL, commandId: Int = 0): ByteArray {
        val body = ProtoWriter().apply {
            files.forEach { f ->
                message(1, ProtoWriter().apply {
                    bytesAlways(1, f.fileId.toByteArray(Charsets.UTF_8))
                    bytesAlways(2, f.filename.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
            message(2, ProtoWriter().apply { intAlways(1, menuMode) }.toByteArray())
        }.toByteArray()
        return G2Package.build(commandId, magic, 4, body)
    }

    fun fileListRequest(magic: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 8, ByteArray(0))

    fun pageData(magic: Int, page: PageData, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 5, ProtoWriter().apply {
            intAlways(1, page.pageId)
            intAlways(2, page.pageLineCount)
            bytesAlways(3, page.pageText.toByteArray(Charsets.UTF_8))
        }.toByteArray())

    fun pageLoadDone(magic: Int, startPageId: Int, endPageId: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 14, ProtoWriter().apply {
            intAlways(1, startPageId); intAlways(2, endPageId)
        }.toByteArray())

    fun scrollSync(magic: Int, pageId: Int, lineId: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 11, ProtoWriter().apply {
            intAlways(1, pageId); intAlways(2, lineId)
        }.toByteArray())

    fun heartBeat(magic: Int, hb: HeartBeat, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 13, ProtoWriter().apply {
            intAlways(1, hb.appPageId); intAlways(2, hb.appLineId)
            intAlways(3, hb.osPageId); intAlways(4, hb.osLineId)
        }.toByteArray())

    fun commResp(magic: Int, errCode: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 12, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())

    fun modeSwitchResponse(magic: Int, errCode: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 16, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())

    fun aiSync(magic: Int, pageId: Int, lineId: Int, charId: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 6, ProtoWriter().apply {
            intAlways(1, pageId); intAlways(2, lineId); intAlways(3, charId)
        }.toByteArray())

    fun globalModeUpdate(magic: Int, mode: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 18, ProtoWriter().apply { intAlways(1, mode) }.toByteArray())

    private fun parseSetting(r: ProtoReader): TelepromptSetting = TelepromptSetting(
        mode = r.int(1) ?: 0, startPageId = r.int(2) ?: 0, startLineId = r.int(3) ?: 0,
        totalPages = r.int(4) ?: 0, totalLines = r.int(5) ?: 0, displayWidth = r.int(6) ?: 0,
        scrollIntervalMs = r.int(7) ?: 0, countdownSeconds = r.int(8) ?: 0,
        displayLines = r.int(9) ?: 0, scrollMode = r.int(10) ?: 0
    )

    fun parse(payload: ByteArray): TelepromptPacket {
        val r = ProtoReader(payload)
        val ctrl = r.message(3)
        val fileList = r.message(4)?.let { m ->
            FileList(
                files = m.messages(1).map { f ->
                    FileInfo(
                        f.bytes(1)?.toString(Charsets.UTF_8) ?: f.string(1) ?: "",
                        f.bytes(2)?.toString(Charsets.UTF_8) ?: f.string(2) ?: ""
                    )
                },
                menuMode = m.message(2)?.int(1)
            )
        }
        val page = r.message(5)?.let { m ->
            PageData(
                pageId = m.int(1) ?: 0, pageLineCount = m.int(2) ?: 0,
                pageText = m.bytes(3)?.toString(Charsets.UTF_8) ?: m.string(3) ?: ""
            )
        }
        val aiSync = r.message(6)?.let { m -> AiSync(m.int(1) ?: 0, m.int(2) ?: 0, m.int(3) ?: 0) }
        val status = r.message(7)?.let { m -> StatusNotify(m.int(1) ?: 0, m.int(2) ?: 0) }
        val pageReq = r.message(10)?.let { m -> PageReq(m.int(1) ?: 0) }
        val scroll = r.message(11)?.let { m -> ScrollSync(m.int(1) ?: 0, m.int(2) ?: 0) }
        val hb = r.message(13)?.let { m -> HeartBeat(m.int(1) ?: 0, m.int(2) ?: 0, m.int(3) ?: 0, m.int(4) ?: 0) }
        val ld = r.message(14)
        return TelepromptPacket(
            cmdId = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            ctrlCmd = ctrl?.int(1), ctrlErr = ctrl?.let { if (it.has(3)) it.int(3) else null },
            startSettings = ctrl?.message(2)?.let { parseSetting(it) },
            fileList = fileList, pageData = page, aiSync = aiSync, statusNotify = status,
            fileListReq = r.has(8),
            fileSelect = r.message(9)?.let { it.bytes(1)?.toString(Charsets.UTF_8) ?: it.string(1) },
            pageDataReq = pageReq, scrollSync = scroll,
            commErr = r.message(12)?.int(1),
            heartBeat = hb,
            loadDoneStart = ld?.int(1), loadDoneEnd = ld?.int(2),
            modeSwitchReq = r.message(15)?.int(1),
            modeSwitchRspErr = r.message(16)?.int(1),
            endSessionReq = r.has(17),
            globalMode = r.message(18)?.int(1)
        )
    }
}

// ---------------- Transcribe (0x0A) ----------------

object TranscribeProto {
    object Ctrl { const val NONE = 0; const val START = 1; const val PAUSE = 2; const val RESUME = 3; const val CLOSE = 4; const val STOP = 5 }
    const val SID = 0x0A

    data class TranscribePacket(
        val cmdId: Int, val magic: Int, val ctrlCmd: Int?, val noteIdx: Int?, val ctrlErr: Int?,
        val resultText: String?, val resultErr: Int?, val endFlag: Int?, val speaker: String?,
        val notify: Pair<Int, Int>?, val respErr: Int?, val hbErr: Int?
    )

    fun control(magic: Int, cmd: Int, noteIdx: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 3, ProtoWriter().apply {
            intAlways(1, cmd); intAlways(2, noteIdx)
        }.toByteArray())
    fun start(magic: Int, noteIdx: Int = 0, commandId: Int = 0): ByteArray = control(magic, Ctrl.START, noteIdx, commandId)
    fun stop(magic: Int, commandId: Int = 0): ByteArray = control(magic, Ctrl.CLOSE, commandId = commandId)
    fun pause(magic: Int, commandId: Int = 0): ByteArray = control(magic, Ctrl.PAUSE, commandId = commandId)
    fun resume(magic: Int, commandId: Int = 0): ByteArray = control(magic, Ctrl.RESUME, commandId = commandId)
    fun result(magic: Int, text: String, endFlag: Boolean, errorCode: Int = 0, speaker: String = "", commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 4, ProtoWriter().apply {
            bytesAlways(1, text.toByteArray(Charsets.UTF_8))
            if (errorCode != 0) intAlways(2, errorCode)
            intAlways(3, if (endFlag) 1 else 0)
            if (speaker.isNotEmpty()) bytesAlways(4, speaker.toByteArray(Charsets.UTF_8))
        }.toByteArray())
    fun heartbeat(magic: Int, errorCode: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 7, ProtoWriter().apply { intAlways(1, errorCode) }.toByteArray())

    fun parse(payload: ByteArray): TranscribePacket {
        val r = ProtoReader(payload)
        val c = r.message(3)
        val res = r.message(4)
        val n = r.message(5)
        return TranscribePacket(
            cmdId = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            ctrlCmd = c?.int(1), noteIdx = c?.let { if (it.has(2)) it.int(2) else null },
            ctrlErr = c?.let { if (it.has(3)) it.int(3) else null },
            resultText = res?.bytes(1)?.toString(Charsets.UTF_8) ?: res?.string(1),
            resultErr = res?.let { if (it.has(2)) it.int(2) else null },
            endFlag = res?.let { if (it.has(3)) it.int(3) else null },
            speaker = res?.bytes(4)?.toString(Charsets.UTF_8),
            notify = n?.let { Pair(it.int(1) ?: 0, it.int(2) ?: 0) },
            respErr = r.message(6)?.int(1),
            hbErr = r.message(7)?.int(1)
        )
    }
}

// ---------------- Conversate (0x0B) ----------------

object ConversateProto {
    object Ctrl { const val NONE = 0; const val START = 1; const val CLOSE = 2; const val PAUSE = 3; const val RESUME = 4; const val CONFIG = 5 }
    object Err { const val SUCCESS = 0; const val FAIL = 1; const val NETWORK = 2; const val FALLBACK_FAIL = 3 }
    const val SID = 0x0B

    data class Settings(
        val aiCue: Int = 1, val transcribe: Int = 1, val autoPopEn: Int = 0,
        val useAudio: Int = 1, val cueDuration: Int = 0
    )
    data class MenuConfig(val transcribe: Int, val aiCue: Int, val curLangKey: String?, val langKeys: List<Pair<String, String>>)
    data class PrepNoteItem(val id: Int, val title: String)
    data class PrepNoteList(val items: List<PrepNoteItem>, val selectId: Int, val menuConfig: MenuConfig?)
    data class TagData(val tagType: Int, val tagText: String, val tagId: Int)
    data class TranscribeData(val text: String, val endFlag: Int)
    data class InterfaceSwitch(val transcribe: Int, val aiCue: Int)
    data class ConversatePacket(
        val cmdId: Int, val magic: Int, val ctrlCmd: Int?, val errCode: Int?,
        val settings: Settings?, val prepNoteListReq: Boolean, val prepNoteList: PrepNoteList?,
        val prepNoteSelect: Pair<Int, Int>?, val tagData: TagData?, val transcribeData: TranscribeData?,
        val statusNotify: Pair<Int, Int>?, val commErr: Int?, val hb: Boolean,
        val tagTracking: List<Int>?, val prepNotePacket: Pair<Int, String>?,
        val ifaceReq: InterfaceSwitch?, val ifaceRsp: InterfaceSwitch?, val ifaceErr: Int?,
        val langSwitchKey: String?, val langSwitchErr: Int?, val endSessionReq: Boolean,
        val noteTitle: String?, val noteTotalPackets: Int?, val proStatus: Int?
    )

    private fun settingsBody(s: Settings): ByteArray = ProtoWriter().apply {
        intAlways(1, s.aiCue); intAlways(2, s.transcribe); intAlways(3, s.autoPopEn)
        intAlways(4, s.useAudio); intAlways(5, s.cueDuration)
    }.toByteArray()

    fun control(magic: Int, cmd: Int, settings: Settings? = null, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 3, ProtoWriter().apply {
            intAlways(1, cmd)
            if (settings != null) message(2, settingsBody(settings))
        }.toByteArray())
    fun start(magic: Int, settings: Settings, commandId: Int = 0): ByteArray = control(magic, Ctrl.START, settings, commandId)
    fun close(magic: Int, commandId: Int = 0): ByteArray = control(magic, Ctrl.CLOSE, commandId = commandId)
    fun pause(magic: Int, commandId: Int = 0): ByteArray = control(magic, Ctrl.PAUSE, commandId = commandId)
    fun resume(magic: Int, commandId: Int = 0): ByteArray = control(magic, Ctrl.RESUME, commandId = commandId)
    fun config(magic: Int, settings: Settings, commandId: Int = 0): ByteArray = control(magic, Ctrl.CONFIG, settings, commandId)
    fun commResp(magic: Int, errCode: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 10, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())
    fun heartbeat(magic: Int, commandId: Int = 0): ByteArray = G2Package.build(commandId, magic, 11, ByteArray(0))
    fun tagData(magic: Int, tag: TagData, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 7, ProtoWriter().apply {
            intAlways(1, tag.tagType)
            bytesAlways(2, tag.tagText.toByteArray(Charsets.UTF_8))
            if (tag.tagId != 0) intAlways(4, tag.tagId)
        }.toByteArray())
    fun transcribeData(magic: Int, text: String, endFlag: Boolean, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 8, ProtoWriter().apply {
            bytesAlways(1, text.toByteArray(Charsets.UTF_8))
            intAlways(2, if (endFlag) 1 else 0)
        }.toByteArray())
    fun prepNoteList(magic: Int, list: PrepNoteList, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 5, ProtoWriter().apply {
            list.items.forEach { item ->
                message(1, ProtoWriter().apply {
                    intAlways(1, item.id)
                    bytesAlways(2, item.title.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
            intAlways(2, list.selectId)
            list.menuConfig?.let { mc ->
                message(3, ProtoWriter().apply {
                    intAlways(1, mc.transcribe); intAlways(2, mc.aiCue)
                    mc.langKeys.forEach { (k, v) -> message(3, ProtoWriter().apply {
                        bytesAlways(1, k.toByteArray(Charsets.UTF_8)); bytesAlways(2, v.toByteArray(Charsets.UTF_8))
                    }.toByteArray()) }
                    if (mc.curLangKey != null) bytesAlways(4, mc.curLangKey.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
        }.toByteArray())
    fun prepNotePacket(magic: Int, index: Int, text: String, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 13, ProtoWriter().apply {
            intAlways(1, index); bytesAlways(2, text.toByteArray(Charsets.UTF_8))
        }.toByteArray())
    fun interfaceSwitchResponse(magic: Int, errCode: Int, transcribe: Int, aiCue: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 15, ProtoWriter().apply {
            intAlways(1, errCode); intAlways(2, transcribe); intAlways(3, aiCue)
        }.toByteArray())
    fun langSwitchResponse(magic: Int, errCode: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 17, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())

    fun parse(payload: ByteArray): ConversatePacket {
        val r = ProtoReader(payload)
        val c = r.message(3)
        val settings = c?.message(2)?.let { m ->
            Settings(m.int(1) ?: 0, m.int(2) ?: 0, m.int(3) ?: 0, m.int(4) ?: 0, m.int(5) ?: 0)
        }
        val prepList = r.message(5)?.let { m ->
            PrepNoteList(
                items = m.messages(1).map { i ->
                    PrepNoteItem(i.int(1) ?: 0, i.bytes(2)?.toString(Charsets.UTF_8) ?: i.string(2) ?: "")
                },
                selectId = m.int(2) ?: 0,
                menuConfig = m.message(3)?.let { mc ->
                    MenuConfig(
                        transcribe = mc.int(1) ?: 0, aiCue = mc.int(2) ?: 0,
                        curLangKey = mc.bytes(4)?.toString(Charsets.UTF_8),
                        langKeys = mc.messages(3).map { l ->
                            Pair(
                                l.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                                l.bytes(2)?.toString(Charsets.UTF_8) ?: ""
                            )
                        }
                    )
                }
            )
        }
        val select = r.message(6)?.let { m -> Pair(m.int(1) ?: 0, m.int(2) ?: 0) }
        val tag = r.message(7)?.let { m ->
            TagData(
                tagType = m.int(1) ?: 0,
                tagText = m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "",
                tagId = m.int(4) ?: 0
            )
        }
        val td = r.message(8)?.let { m ->
            TranscribeData(m.bytes(1)?.toString(Charsets.UTF_8) ?: m.string(1) ?: "", m.int(2) ?: 0)
        }
        val sn = r.message(9)?.let { m -> Pair(m.int(1) ?: 0, m.int(2) ?: 0) }
        val tracking = r.message(12)?.let { m -> listOf(m.int(1) ?: 0, m.int(2) ?: 0, m.int(3) ?: 0, m.int(4) ?: 0) }
        val prepPacket = r.message(13)?.let { m ->
            Pair(m.int(1) ?: 0, m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "")
        }
        val ifaceReq = r.message(14)?.let { m -> InterfaceSwitch(m.int(1) ?: 0, m.int(2) ?: 0) }
        val ifaceRspM = r.message(15)
        return ConversatePacket(
            cmdId = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            ctrlCmd = c?.int(1), errCode = c?.let { if (it.has(4)) it.int(4) else null },
            settings = settings,
            prepNoteListReq = r.has(4), prepNoteList = prepList, prepNoteSelect = select,
            tagData = tag, transcribeData = td, statusNotify = sn,
            commErr = r.message(10)?.int(1), hb = r.has(11), tagTracking = tracking,
            prepNotePacket = prepPacket, ifaceReq = ifaceReq,
            ifaceRsp = ifaceRspM?.let { InterfaceSwitch(it.int(2) ?: 0, it.int(3) ?: 0) },
            ifaceErr = ifaceRspM?.int(1),
            langSwitchKey = r.message(16)?.bytes(1)?.toString(Charsets.UTF_8),
            langSwitchErr = r.message(17)?.int(1),
            endSessionReq = r.has(18),
            noteTitle = c?.message(3)?.bytes(1)?.toString(Charsets.UTF_8),
            noteTotalPackets = c?.message(3)?.int(2),
            proStatus = c?.let { if (it.has(7)) it.int(7) else null }
        )
    }
}

// ---------------- Navigation (0x08) ----------------

object NavigationProto {
    const val SID = 0x08
    object Cmd {
        const val HEARTBEAT = 0
        const val START = 5
        const val START_ERROR = 6
        const val BASIC_INFO = 7
        const val OVERVIEW = 9
        const val RECALC = 10
        const val ARRIVE = 11
        const val STOP = 12
        const val SWITCH_TRANSPORT_RESPONSE = 19
    }
    data class Location(val name: String, val icon: Int)
    data class BasicInfo(
        val directionSignIndex: Int, val distance: String, val roadName: String,
        val spendTime: String, val remainDistance: String, val etaTime: String,
        val speed: String, val method: Int
    )

    fun heartbeat(magic: Int): ByteArray = G2Package.build(Cmd.HEARTBEAT, magic, null, null)
    fun start(magic: Int): ByteArray = G2Package.build(Cmd.START, magic, null, null)
    fun stop(magic: Int): ByteArray = G2Package.build(Cmd.STOP, magic, null, null)
    fun arrive(magic: Int): ByteArray = G2Package.build(Cmd.ARRIVE, magic, null, null)
    fun recalc(magic: Int): ByteArray = G2Package.build(Cmd.RECALC, magic, null, null)

    fun startError(magic: Int, errorCode: Int, message: String, errorIndex: Int = 0): ByteArray =
        G2Package.build(Cmd.START_ERROR, magic, 3, ProtoWriter().apply {
            intAlways(1, errorCode)
            if (message.isNotEmpty()) stringAlways(2, message)
            intAlways(3, errorIndex)
        }.toByteArray())

    /** LocationList_msg (field 4): 1 listNum, repeated 2 locationName, repeated 3 locationIconIndex, 4 errorCode. */
    fun favoriteList(magic: Int, locations: List<Location>, errorCode: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 4, ProtoWriter().apply {
            intAlways(1, locations.size)
            locations.forEach { stringAlways(2, it.name) }
            locations.forEach { intAlways(3, it.icon) }
            if (errorCode != 0) intAlways(4, errorCode)
        }.toByteArray())

    fun selectIndex(magic: Int, locationName: String, index: Int, navigateMethod: Int = 0, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 8, ProtoWriter().apply {
            if (locationName.isNotEmpty()) stringAlways(1, locationName)
            intAlways(3, index); intAlways(4, navigateMethod)
        }.toByteArray())

    fun viewMsg(magic: Int, viewIndex: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 9, ProtoWriter().apply { intAlways(1, viewIndex) }.toByteArray())
    fun compassMsg(magic: Int, compassIndex: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 10, ProtoWriter().apply { intAlways(1, compassIndex) }.toByteArray())
    fun switchTransport(magic: Int, method: Int, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 11, ProtoWriter().apply { intAlways(1, method) }.toByteArray())
    fun switchTransportResponse(magic: Int, status: Int): ByteArray =
        G2Package.build(Cmd.SWITCH_TRANSPORT_RESPONSE, magic, 12, ProtoWriter().apply { intAlways(1, status) }.toByteArray())

    fun basicInfo(magic: Int, info: BasicInfo, basicInfoIndex: Int = 0): ByteArray =
        G2Package.build(Cmd.BASIC_INFO, magic, 5, ProtoWriter().apply {
            intAlways(1, info.directionSignIndex)
            if (info.distance.isNotEmpty()) stringAlways(2, info.distance)
            if (info.roadName.isNotEmpty()) stringAlways(3, info.roadName)
            if (info.spendTime.isNotEmpty()) stringAlways(4, info.spendTime)
            if (info.remainDistance.isNotEmpty()) stringAlways(5, info.remainDistance)
            if (info.etaTime.isNotEmpty()) stringAlways(6, info.etaTime)
            if (info.speed.isNotEmpty()) stringAlways(7, info.speed)
            intAlways(8, info.method)
            intAlways(10, basicInfoIndex)
        }.toByteArray())

    /** max_map_msg (field 7): 1 sessionId, 2 totalSize, 3 compressMode, 4 fragmentIndex, 5 packetSize, 6 rawData. */
    fun overviewMap(
        magic: Int, sessionId: Int, totalSize: Int, fragmentIndex: Int, data: ByteArray,
        compressMode: Int = 0
    ): ByteArray = G2Package.build(Cmd.OVERVIEW, magic, 7, ProtoWriter().apply {
        intAlways(1, sessionId); intAlways(2, totalSize); intAlways(3, compressMode)
        intAlways(4, fragmentIndex); intAlways(5, data.size); bytesAlways(6, data)
    }.toByteArray())
}

// ---------------- Dashboard (0x01) ----------------

object DashboardProto {
    object Cmd { const val NONE = 0; const val RENDER = 2; const val APP_RECEIVE = 4; const val NEWS_UPGRADE = 11; const val NEWS_EVENT = 12 }
    const val SID = 0x01

    data class Weather(
        val temperature: Double, val unit: Int = 1, val type: Int = 1, val updateTime: Long = 0,
        val statusString: String, val rainIcon: Int = 0, val rainHint: String = "", val sunsetSelect: Int = 0,
        val sunsetHint: String = ""
    )
    data class Schedule(
        val scheduleId: Int, val title: String, val location: String, val time: String, val endTimestamp: Long = 0
    )
    data class News(val newsId: Int, val title: String, val reportTime: Long, val source: String, val content: String)
    data class StatusComponents(val unreadCount: Int?, val powerLeft: Int?, val powerRight: Int?)
    data class PageState(val currentPageType: Int?, val activeTileIndex: Int?, val activeWidgetType: Int?, val currentNewsIndex: Int?)
    data class DashboardPacket(
        val cmdId: Int, val magic: Int, val status: StatusComponents?, val pageState: PageState?,
        val hasAppReceive: Boolean, val flag: Int?
    )

    private fun weatherBody(w: Weather): ByteArray = ProtoWriter().apply {
        doubleAlways(1, w.temperature)
        intAlways(2, w.unit); intAlways(3, w.type)
        if (w.updateTime != 0L) int64Always(4, w.updateTime)
        if (w.statusString.isNotEmpty()) stringAlways(5, w.statusString)
        intAlways(6, w.rainIcon)
        if (w.rainHint.isNotEmpty()) stringAlways(7, w.rainHint)
        intAlways(8, w.sunsetSelect)
        if (w.sunsetHint.isNotEmpty()) stringAlways(9, w.sunsetHint)
    }.toByteArray()

    private fun scheduleBody(s: Schedule): ByteArray = ProtoWriter().apply {
        intAlways(1, s.scheduleId)
        stringAlways(2, s.title)
        if (s.location.isNotEmpty()) stringAlways(3, s.location)
        if (s.time.isNotEmpty()) stringAlways(4, s.time)
        if (s.endTimestamp != 0L) int64(5, s.endTimestamp)
    }.toByteArray()

    private fun dashboardReceiveBody(
        packageId: Int, displaySetting: ByteArray? = null, config: ByteArray? = null, appRequest: ByteArray? = null
    ): ByteArray = ProtoWriter().apply {
        intAlways(1, packageId)
        if (displaySetting != null) message(2, displaySetting)
        if (config != null) message(3, config)
        if (appRequest != null) message(4, appRequest)
    }.toByteArray()

    fun weather(magic: Int, w: Weather, commandId: Int = Cmd.APP_RECEIVE, packageId: Int = 1): ByteArray {
        val content = ProtoWriter().apply {
            message(1, ProtoWriter().apply { message(1, weatherBody(w)) }.toByteArray())
        }.toByteArray()
        return G2Package.build(commandId, magic, 4, dashboardReceiveBody(packageId, config = content))
    }

    fun schedules(magic: Int, schedules: List<Schedule>, commandId: Int = Cmd.APP_RECEIVE, packageId: Int = 2): ByteArray {
        val widget = ProtoWriter().apply {
            message(3, ProtoWriter().apply {
                intAlways(1, schedules.size)
                intAlways(2, schedules.size)
                schedules.forEach { message(3, scheduleBody(it)) }
            }.toByteArray())
        }.toByteArray()
        val content = ProtoWriter().apply { message(2, widget) }.toByteArray()
        return G2Package.build(commandId, magic, 4, dashboardReceiveBody(packageId, config = content))
    }

    fun newsWidget(magic: Int, items: List<News>, commandId: Int = Cmd.APP_RECEIVE, packageId: Int = 3): ByteArray {
        val newsWidget = ProtoWriter().apply {
            intAlways(1, items.size); intAlways(2, items.size)
            items.forEach { n ->
                message(3, ProtoWriter().apply {
                    intAlways(1, n.newsId); stringAlways(2, n.title)
                    if (n.reportTime != 0L) int64Always(3, n.reportTime)
                    if (n.source.isNotEmpty()) stringAlways(4, n.source)
                    if (n.content.isNotEmpty()) stringAlways(5, n.content)
                }.toByteArray())
            }
        }.toByteArray()
        val widget = ProtoWriter().apply { message(1, newsWidget) }.toByteArray()
        val content = ProtoWriter().apply { message(2, widget) }.toByteArray()
        return G2Package.build(commandId, magic, 4, dashboardReceiveBody(packageId, config = content))
    }

    fun appRequest(magic: Int, requestNewsInfo: Boolean = true, commandId: Int = Cmd.APP_RECEIVE): ByteArray {
        val req = if (requestNewsInfo) ProtoWriter().apply { intAlways(1, 1) }.toByteArray() else ByteArray(0)
        return G2Package.build(commandId, magic, 4, dashboardReceiveBody(0, appRequest = req))
    }

    fun parse(payload: ByteArray): DashboardPacket {
        val r = ProtoReader(payload)
        val appReceive = r.message(6)
        val status = appReceive?.message(3)?.let { sc ->
            StatusComponents(
                unreadCount = sc.message(1)?.let { n -> if (n.has(1)) n.int(1) else null },
                powerLeft = sc.message(2)?.let { p -> if (p.has(1)) p.double(1)?.toInt() else null },
                powerRight = sc.message(2)?.let { p -> if (p.has(2)) p.double(2)?.toInt() else null }
            )
        }
        val page = appReceive?.message(5)?.let { ps ->
            val main = ps.message(2)
            PageState(
                currentPageType = ps.int(1),
                activeTileIndex = main?.let { if (it.has(1)) it.int(1) else null },
                activeWidgetType = main?.let { if (it.has(2)) it.int(2) else null },
                currentNewsIndex = ps.message(3)?.int(1)
            )
        }
        val appResp = r.message(5)
        return DashboardPacket(
            cmdId = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            status = status, pageState = page,
            hasAppReceive = appReceive != null,
            flag = appResp?.int(2)
        )
    }
}

// ---------------- Menu (0x03) ----------------

object MenuProto {
    const val SID = 0x03
    data class MenuItem(val itemType: Int, val iconNum: Int, val itemName: String, val itemAppId: Int)
    data class MenuRes(val respValue: Int)
    data class MenuPacket(val cmd: Int, val magic: Int, val res: MenuRes?, val items: List<MenuItem>?)

    fun sendMenuInfo(magic: Int, items: List<MenuItem>, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 3, ProtoWriter().apply {
            intAlways(1, items.size)
            items.forEach { item ->
                message(2, ProtoWriter().apply {
                    intAlways(1, item.itemType)
                    intAlways(2, item.iconNum)
                    stringAlways(3, item.itemName)
                    intAlways(4, item.itemAppId)
                }.toByteArray())
            }
        }.toByteArray())

    fun parse(payload: ByteArray): MenuPacket {
        val r = ProtoReader(payload)
        val res = r.message(4)?.let { MenuRes(it.int(1) ?: 0) }
        val items = r.message(3)?.messages(2)?.map { m ->
            MenuItem(m.int(1) ?: 0, m.int(2) ?: 0, m.string(3) ?: "", m.int(4) ?: 0)
        }
        return MenuPacket(r.int(1) ?: 0, r.int(2) ?: 0, res, items)
    }
}

// ---------------- Terminal (0x30) ----------------

object TerminalProto {
    object Cmd {
        const val OPEN = 1; const val CLOSE = 2; const val ASR_RESULT = 3; const val SESSION_STATE_UPDATE = 4
        const val CONTENT_UPSERT = 5; const val QUERY = 6; const val ERROR_MSG = 7
        const val SESSION_LIST_UPDATE = 8; const val SESSION_SWITCH_RESULT = 9; const val SESSION_CHANGE = 10
        const val NEW_SESSION_RESULT = 11; const val CONTENT_SYNC = 12; const val NEW_SESSION_START = 13
        const val START_REQUEST = 161; const val VOICE_INPUT = 162; const val QUERY_REPLY = 163
        const val AGENT_INTERRUPT = 164; const val SESSION_SWITCH_REQUEST = 165; const val NEW_SESSION_REQUEST = 166
        const val DISPLAY_STATE_NOTIFY = 167; const val NEW_SESSION_CANCEL = 168; const val LIST_FOCUS = 169
        const val OVERLAY_FOCUS = 170; const val EXIT_NOTIFY = 171; const val AGENT_FILTER_SYNC = 172
        const val AWAIT_USER_DISMISS = 173; const val THINKING_WORD_SYNC = 174; const val COMM_RESP = 240
        const val HEART_BEAT = 255
    }
    object SessionState { const val UNKNOWN = 0; const val IDLE = 1; const val RUNNING = 2; const val WAITING = 3; const val DONE = 4; const val ERROR = 5 }
    object Err { const val SUCCESS = 0; const val FAIL = 1 }
    const val SID = 0x30

    data class Agent(val agentId: Int, val displayName: String)
    data class SessionItem(val sessionId: Int, val title: String, val agentId: Int, val state: Int)
    data class OpenContext(val agents: List<Agent>, val currentSessionId: Int, val sessions: List<SessionItem>)
    data class SessionList(val currentSessionId: Int, val sessions: List<SessionItem>)
    data class TerminalPacket(
        val cmdId: Int, val magic: Int, val open: OpenContext?, val closeErr: Int?,
        val asrText: String?, val asrSentenceFinal: Int?, val asrAllFinal: Int?,
        val sessionStateSession: Int?, val sessionState: Int?,
        val contentSession: Int?, val contentId: Int?, val contentKind: Int?, val contentText: String?,
        val queryId: Int?, val queryQuestion: String?, val queryOptions: List<Pair<Int, String>>?, val querySession: Int?,
        val sessionList: SessionList?, val operationResult: Int?, val sessionChange: Int?,
        val contentSyncSession: Int?, val contentSyncPhase: Int?,
        val errCode: Int?, val newSessionAgent: Int?, val startRequest: Boolean, val exitNotify: Boolean,
        val voiceCmd: Int?, val queryReply: Pair<Int, Int>?, val agentInterrupt: Int?,
        val switchReq: Pair<Int, Boolean>?, val newSessionReq: Int?, val newSessionCancel: Boolean,
        val displayState: Int?, val displayStateSession: Int?, val displayOverlay: Int?,
        val agentFilter: Int?, val listFocus: Int?, val awaitDismissSession: Int?, val thinkingSession: Int?,
        val commErr: Int?, val heartBeat: Boolean
    )

    private fun sessionItemBody(s: SessionItem): ByteArray = ProtoWriter().apply {
        intAlways(1, s.sessionId)
        bytesAlways(2, s.title.toByteArray(Charsets.UTF_8))
        intAlways(3, s.agentId)
        intAlways(4, s.state)
    }.toByteArray()

    private fun sessionListBody(l: SessionList): ByteArray = ProtoWriter().apply {
        intAlways(1, l.currentSessionId)
        l.sessions.forEach { message(2, sessionItemBody(it)) }
    }.toByteArray()

    fun open(magic: Int, ctx: OpenContext): ByteArray =
        G2Package.build(Cmd.OPEN, magic, 3, ProtoWriter().apply {
            ctx.agents.forEach { a ->
                message(1, ProtoWriter().apply {
                    intAlways(1, a.agentId)
                    bytesAlways(2, a.displayName.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
            message(2, sessionListBody(SessionList(ctx.currentSessionId, ctx.sessions)))
        }.toByteArray())

    fun close(magic: Int, errCode: Int = 0): ByteArray =
        G2Package.build(Cmd.CLOSE, magic, 4, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())

    fun asrResult(magic: Int, text: String, sentenceFinal: Boolean, allFinal: Boolean): ByteArray =
        G2Package.build(Cmd.ASR_RESULT, magic, 5, ProtoWriter().apply {
            bytesAlways(1, text.toByteArray(Charsets.UTF_8))
            intAlways(2, if (sentenceFinal) 1 else 0)
            intAlways(3, if (allFinal) 1 else 0)
        }.toByteArray())

    fun sessionState(magic: Int, sessionId: Int, state: Int): ByteArray =
        G2Package.build(Cmd.SESSION_STATE_UPDATE, magic, 6, ProtoWriter().apply {
            intAlways(1, sessionId); intAlways(2, state)
        }.toByteArray())

    fun contentUpsert(magic: Int, sessionId: Int, contentId: Int, kind: Int, text: String): ByteArray =
        G2Package.build(Cmd.CONTENT_UPSERT, magic, 7, ProtoWriter().apply {
            intAlways(1, sessionId); intAlways(2, contentId); intAlways(3, kind)
            bytesAlways(4, text.toByteArray(Charsets.UTF_8))
        }.toByteArray())

    fun query(
        magic: Int, queryId: Int, question: String, options: List<Pair<Int, String>>, sessionId: Int
    ): ByteArray =
        G2Package.build(Cmd.QUERY, magic, 8, ProtoWriter().apply {
            intAlways(1, queryId)
            bytesAlways(2, question.toByteArray(Charsets.UTF_8))
            options.forEach { (id, text) ->
                message(3, ProtoWriter().apply {
                    intAlways(1, id); bytesAlways(2, text.toByteArray(Charsets.UTF_8))
                }.toByteArray())
            }
            intAlways(4, sessionId)
        }.toByteArray())

    fun errorMsg(magic: Int, errCode: Int): ByteArray =
        G2Package.build(Cmd.ERROR_MSG, magic, 15, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())

    fun sessionListUpdate(magic: Int, list: SessionList): ByteArray =
        G2Package.build(Cmd.SESSION_LIST_UPDATE, magic, 10, sessionListBody(list))

    fun operationResult(magic: Int, cmd: Int, result: Int): ByteArray =
        G2Package.build(cmd, magic, if (cmd == Cmd.SESSION_SWITCH_RESULT) 11 else 13,
            ProtoWriter().apply { intAlways(1, result) }.toByteArray())

    fun sessionChange(magic: Int, sessionId: Int): ByteArray =
        G2Package.build(Cmd.SESSION_CHANGE, magic, 12, ProtoWriter().apply { intAlways(1, sessionId) }.toByteArray())

    fun contentSync(magic: Int, sessionId: Int, phase: Int): ByteArray =
        G2Package.build(Cmd.CONTENT_SYNC, magic, 14, ProtoWriter().apply {
            intAlways(1, sessionId); intAlways(2, phase)
        }.toByteArray())

    fun newSessionStart(magic: Int, agentId: Int): ByteArray =
        G2Package.build(Cmd.NEW_SESSION_START, magic, 16, ProtoWriter().apply { intAlways(1, agentId) }.toByteArray())

    fun commResp(magic: Int, errCode: Int = 0): ByteArray =
        G2Package.build(Cmd.COMM_RESP, magic, 40, ProtoWriter().apply { intAlways(1, errCode) }.toByteArray())

    fun heartBeat(magic: Int): ByteArray = G2Package.build(Cmd.HEART_BEAT, magic, 41, ByteArray(0))

    fun thinkingWord(magic: Int, sessionId: Int, text: String): ByteArray =
        G2Package.build(Cmd.THINKING_WORD_SYNC, magic, 33, ProtoWriter().apply {
            intAlways(1, sessionId); bytesAlways(2, text.toByteArray(Charsets.UTF_8))
        }.toByteArray())

    private fun parseSessionList(r: ProtoReader): SessionList = SessionList(
        currentSessionId = r.int(1) ?: 0,
        sessions = r.messages(2).map { m ->
            SessionItem(
                sessionId = m.int(1) ?: 0,
                title = m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "",
                agentId = m.int(3) ?: 0, state = m.int(4) ?: 0
            )
        }
    )

    fun parse(payload: ByteArray): TerminalPacket {
        val r = ProtoReader(payload)
        val openM = r.message(3)
        val open = openM?.let { m ->
            OpenContext(
                agents = m.messages(1).map { a ->
                    Agent(a.int(1) ?: 0, a.bytes(2)?.toString(Charsets.UTF_8) ?: a.string(2) ?: "")
                },
                currentSessionId = m.message(2)?.int(1) ?: 0,
                sessions = m.message(2)?.messages(2)?.map { s ->
                    SessionItem(
                        s.int(1) ?: 0,
                        s.bytes(2)?.toString(Charsets.UTF_8) ?: s.string(2) ?: "",
                        s.int(3) ?: 0, s.int(4) ?: 0
                    )
                } ?: emptyList()
            )
        }
        val asr = r.message(5)
        val state = r.message(6)
        val content = r.message(7)
        val query = r.message(8)
        val sl = r.message(10)?.let { parseSessionList(it) }
        val opRes = (r.message(11) ?: r.message(13))?.int(1)
        val sync = r.message(14)
        val display = r.message(28)
        val qReply = r.message(23)
        val swReq = r.message(25)
        return TerminalPacket(
            cmdId = r.int(1) ?: 0, magic = r.int(2) ?: 0, open = open,
            closeErr = r.message(4)?.int(1),
            asrText = asr?.bytes(1)?.toString(Charsets.UTF_8), asrSentenceFinal = asr?.int(2), asrAllFinal = asr?.int(3),
            sessionStateSession = state?.int(1), sessionState = state?.int(2),
            contentSession = content?.int(1), contentId = content?.int(2), contentKind = content?.int(3),
            contentText = content?.bytes(4)?.toString(Charsets.UTF_8),
            queryId = query?.int(1), queryQuestion = query?.bytes(2)?.toString(Charsets.UTF_8),
            queryOptions = query?.messages(3)?.map { o ->
                Pair(o.int(1) ?: 0, o.bytes(2)?.toString(Charsets.UTF_8) ?: "")
            }, querySession = query?.int(4),
            sessionList = sl, operationResult = opRes,
            sessionChange = r.message(12)?.int(1),
            contentSyncSession = sync?.int(1), contentSyncPhase = sync?.int(2),
            errCode = r.message(15)?.int(1), newSessionAgent = r.message(16)?.int(1),
            startRequest = r.has(20), exitNotify = r.has(21),
            voiceCmd = r.message(22)?.int(1), queryReply = qReply?.let { Pair(it.int(1) ?: 0, it.int(2) ?: 0) },
            agentInterrupt = r.message(24)?.int(1),
            switchReq = swReq?.let { Pair(it.int(1) ?: 0, it.bool(2) ?: false) },
            newSessionReq = r.message(26)?.int(1), newSessionCancel = r.has(27),
            displayState = display?.int(1), displayStateSession = display?.int(2), displayOverlay = display?.int(3),
            agentFilter = r.message(29)?.int(1), listFocus = r.message(30)?.int(1),
            awaitDismissSession = r.message(32)?.int(1), thinkingSession = r.message(33)?.int(1),
            commErr = r.message(40)?.int(1), heartBeat = r.has(41)
        )
    }
}

// ---------------- Onboarding (0x10) ----------------

object OnboardingProto {
    object Process { const val UNKNOWN = 0; const val START_UP = 1; const val TOUCH = 2; const val HEAD_UP = 3; const val FINISH = 4 }
    object Event { const val WEAR_STATUS = 1 }
    const val SID = 0x10
    data class OnboardingPacket(
        val cmdId: Int, val magic: Int, val processId: Int?, val subProcessId: Int?, val errCode: Int?,
        val event: Int?, val eventParam: Int?
    )
    fun config(magic: Int, processId: Int, subProcessId: Int? = null, commandId: Int = 0): ByteArray =
        G2Package.build(commandId, magic, 3, ProtoWriter().apply {
            intAlways(1, processId)
            if (subProcessId != null) message(3, ProtoWriter().apply { intAlways(1, subProcessId) }.toByteArray())
        }.toByteArray())
    fun parse(payload: ByteArray): OnboardingPacket {
        val r = ProtoReader(payload)
        val c = r.message(3)
        val ev = r.message(5)
        return OnboardingPacket(
            r.int(1) ?: 0, r.int(2) ?: 0,
            c?.int(1), c?.message(3)?.int(1), c?.int(2) ?: ev?.int(3),
            ev?.int(1), ev?.int(2)
        )
    }
}

// ---------------- Logger (0x0F) / Tracepoint (0x11) / DashboardExt (0x1F) ----------------

object LoggerProto {
    const val SID = 0x0F
    data class LogPacket(val cmdId: Int, val magic: Int, val bleTransEn: Int?, val level: Int?, val logStr: String?, val requestNames: List<String>, val deleteName: String?)
    fun connectHeartbeat(magic: Int, commandId: Int = 0): ByteArray = G2Package.build(commandId, magic, null, null)
    fun parse(payload: ByteArray): LogPacket {
        val r = ProtoReader(payload)
        return LogPacket(
            r.int(1) ?: 0, r.int(2) ?: 0,
            if (r.has(3)) r.int(3) else null,
            r.message(4)?.int(1), r.string(5),
            r.message(6)?.repeatedStrings(1) ?: emptyList(),
            r.message(7)?.string(1)
        )
    }
}

object TracepointProto {
    const val SID = 0x11
    data class TracePacket(val cmdId: Int, val magic: Int, val requestNames: List<String>, val deleteName: String?, val result: Int?)
    fun connectHeartbeat(magic: Int, commandId: Int = 0): ByteArray = G2Package.build(commandId, magic, null, null)
    fun parse(payload: ByteArray): TracePacket {
        val r = ProtoReader(payload)
        return TracePacket(
            r.int(1) ?: 0, r.int(2) ?: 0,
            r.message(3)?.repeatedStrings(1) ?: emptyList(),
            r.message(4)?.string(1), r.message(5)?.int(1)
        )
    }
}

object DashboardExtProto {
    const val SID = 0x1F

    data class PbFileInfo(val exists: Int, val version: String, val hash: String)
    data class FileData(
        val sessionId: Int, val totalSize: Int, val compressMode: Int,
        val fragmentIndex: Int, val fragmentPacketSize: Int, val osStatus: Int
    )
    data class WidgetCtxResp(
        val subCmd: Int, val status: Int, val widgetPositionIndex: Int,
        val userExtIndex: Int, val mapSessionId: Int, val mapFragmentIndex: Int
    )
    data class WidgetCtxUpdate(
        val textItems: Int, val imageWidgetPosition: Int?, val imageUserExtIndex: Int?,
        val imageMapSize: Int?, val imageCompressMode: Int?, val imageRawDataSize: Int,
        val imageSessionId: Int?, val imageFragmentIndex: Int?, val imageFragmentPacketSize: Int?,
        val setupWidgetPosition: Int?, val setupStatus: Int?, val setupVersion: String?, val setupHash: String?
    )
    data class DashboardExtPacket(
        val cmdId: Int, val magic: Int,
        val pbInfo: PbFileInfo?, val upgradeStatus: Int?,
        val transmitStartCmd: Int?, val fileStatus: Int?, val updateNotify: Int?, val widgetRes: Int?,
        val reqPbInfoCmd: Int? = null,
        val reqUpgradeCmd: Int? = null,
        val sendFile: FileData? = null,
        val resFile: FileData? = null,
        val widgetCtx: WidgetCtxResp? = null,
        val widgetCtxUpdate: WidgetCtxUpdate? = null
    )

    fun requestPbInfo(magic: Int, commandId: Int = DashboardExtLayout.CMD_REQUEST_INFO): ByteArray =
        G2Package.build(commandId, magic, 3, ProtoWriter().apply { intAlways(1, 1) }.toByteArray())

    fun requestUpgrade(magic: Int): ByteArray =
        G2Package.build(DashboardExtLayout.CMD_REQUEST_UPGRADE, magic, 5, ProtoWriter().apply { intAlways(1, 0) }.toByteArray())

    fun sendPbFileData(
        magic: Int, sessionId: Int, totalSize: Int, fragmentIndex: Int,
        fragmentPacketSize: Int, rawData: ByteArray, compressMode: Int = DashboardExtLayout.COMPRESS_NONE
    ): ByteArray = G2Package.build(
        DashboardExtLayout.CMD_SEND_PB_FILE_DATA, magic, 8,
        ProtoWriter().apply {
            intAlways(1, sessionId)
            intAlways(2, totalSize)
            intAlways(3, compressMode)
            intAlways(4, fragmentIndex)
            intAlways(5, fragmentPacketSize)
            bytesAlways(6, rawData)
        }.toByteArray()
    )

    fun widgetCtxResponse(
        magic: Int, subCmd: Int = 0, widgetPositionIndex: Int = 0, userExtIndex: Int = 0,
        mapSessionId: Int = 0, mapFragmentIndex: Int = 0
    ): ByteArray = G2Package.build(
        DashboardExtLayout.CMD_WIDGET_CTX_RESPONSE, magic, 12,
        ProtoWriter().apply {
            intAlways(1, subCmd)
            intAlways(2, 0) // WIDGET_CTX_OK
            intAlways(3, widgetPositionIndex)
            intAlways(4, userExtIndex)
            intAlways(5, mapSessionId)
            intAlways(6, mapFragmentIndex)
        }.toByteArray()
    )

    private fun parseFileData(m: ProtoReader): FileData = FileData(
        sessionId = m.int(1) ?: 0, totalSize = m.int(2) ?: 0, compressMode = m.int(3) ?: 0,
        fragmentIndex = m.int(4) ?: 0, fragmentPacketSize = m.int(5) ?: 0, osStatus = m.int(6) ?: 0
    )

    fun parse(payload: ByteArray): DashboardExtPacket {
        val r = ProtoReader(payload)
        val info = r.message(4)?.let { m ->
            PbFileInfo(m.int(1) ?: 0, m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "", m.bytes(3)?.toString(Charsets.UTF_8) ?: m.string(3) ?: "")
        }
        val resFile = r.message(9)?.let { parseFileData(it) }
        val sendFile = r.message(8)?.let { m ->
            FileData(
                sessionId = m.int(1) ?: 0, totalSize = m.int(2) ?: 0, compressMode = m.int(3) ?: 0,
                fragmentIndex = m.int(4) ?: 0, fragmentPacketSize = m.int(5) ?: 0,
                osStatus = 0
            )
        }
        val widgetCtx = r.message(12)?.let { m ->
            WidgetCtxResp(
                subCmd = m.int(1) ?: 0, status = m.int(2) ?: 0,
                widgetPositionIndex = m.int(3) ?: 0, userExtIndex = m.int(4) ?: 0,
                mapSessionId = m.int(5) ?: 0, mapFragmentIndex = m.int(6) ?: 0
            )
        }
        val ctxUpdate = r.message(11)?.let { m ->
            val img = m.message(2)
            val setup = m.message(3)
            val texts = m.message(1)?.messages(1)?.size ?: 0
            WidgetCtxUpdate(
                textItems = texts,
                imageWidgetPosition = img?.let { if (it.has(1)) it.int(1) ?: 0 else null },
                imageUserExtIndex = img?.let { if (it.has(2)) it.int(2) ?: 0 else null },
                imageMapSize = img?.let { if (it.has(3)) it.int(3) ?: 0 else null },
                imageCompressMode = img?.let { if (it.has(4)) it.int(4) ?: 0 else null },
                imageRawDataSize = img?.bytes(5)?.size ?: 0,
                imageSessionId = img?.let { if (it.has(6)) it.int(6) ?: 0 else null },
                imageFragmentIndex = img?.let { if (it.has(7)) it.int(7) ?: 0 else null },
                imageFragmentPacketSize = img?.let { if (it.has(8)) it.int(8) ?: 0 else null },
                setupWidgetPosition = setup?.let { if (it.has(1)) it.int(1) ?: 0 else null },
                setupStatus = setup?.let { if (it.has(2)) it.int(2) ?: 0 else null },
                setupVersion = setup?.bytes(3)?.toString(Charsets.UTF_8),
                setupHash = setup?.bytes(4)?.toString(Charsets.UTF_8)
            )
        }
        return DashboardExtPacket(
            cmdId = r.int(1) ?: 0, magic = r.int(2) ?: 0, pbInfo = info,
            upgradeStatus = r.message(6)?.let { it.int(1) ?: 0 },
            transmitStartCmd = r.message(7)?.let { it.int(1) ?: 0 },
            fileStatus = resFile?.osStatus,
            updateNotify = r.message(10)?.let { it.int(1) ?: 0 },
            widgetRes = r.message(12)?.let { it.int(2) },
            reqPbInfoCmd = r.message(3)?.let { if (it.has(1)) it.int(1) ?: 0 else null },
            reqUpgradeCmd = r.message(5)?.let { if (it.has(1)) it.int(1) ?: 0 else null },
            sendFile = sendFile,
            resFile = resFile,
            widgetCtx = widgetCtx,
            widgetCtxUpdate = ctxUpdate
        )
    }
}