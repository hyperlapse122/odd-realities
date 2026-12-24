package com.even.kotlin.protocol

/**
 * G2 subsystem packages other than EvenHub / EvenAI / DevCfg / G2Setting / RingRelay.
 *
 * Every Even service shares the wrapper shape:
 *   DataPackage { 1 commandId, 2 magicRandom, 3.. oneof payload fields }
 * Field numbers and enum values come from the official 2.5.0 schema dump
 * (archived externally, see knowledge/specs/proto/README.md) and the
 * g2-kit-unofficial generated protobuf schemas (see knowledge/docs/reference/external-repos.md).
 */
object G2ServiceCatalog {
    val entries: List<Pair<Int, String>> = listOf(
        0x01 to "Dashboard/app launch",
        0x03 to "Menu",
        0x04 to "Notifications",
        0x05 to "Translation (Translate)",
        0x06 to "Teleprompter (Teleprompt)",
        0x07 to "Even AI",
        0x08 to "Navigation",
        0x09 to "Settings (G2Setting)",
        0x0A to "Transcribe",
        0x0B to "Conversation (Conversate)",
        0x0C to "Quicklist",
        0x0D to "Sync info (SyncInfo)",
        0x0E to "Health",
        0x0F to "Logger",
        0x10 to "Onboarding",
        0x11 to "Tracepoint",
        0x12 to "Notes",
        0x13 to "Audio report",
        0x1F to "Dashboard extension",
        0x20 to "Module settings",
        0x30 to "Terminal",
        0x80 to "DevCfg (auth/heartbeat/time)",
        0x81 to "Glasses case",
        0x91 to "R1 ring data relay",
        0xC0 to "OTA command",
        0xC1 to "OTA raw data",
        0xC4 to "File service command",
        0xC5 to "File service data",
        0xC6 to "File service export",
        0xE0 to "EvenHub"
    )
}

/** Generic `{1: commandId, 2: magic, [field]: body}` wrapper shared by all G2 packages. */
object G2Package {
    fun build(commandId: Int, magic: Int, magicField: Int? = null, payload: ByteArray? = null): ByteArray =
        ProtoWriter().apply {
            intAlways(1, commandId)
            intAlways(2, magic)
            if (magicField != null && payload != null) message(magicField, payload)
        }.toByteArray()

    fun commandId(payload: ByteArray): Int = ProtoReader(payload).int(1) ?: 0
    fun magic(payload: ByteArray): Int = ProtoReader(payload).int(2) ?: 0

    /** Builds a package with multiple top-level payload fields (e.g. oneof wrappers with several nested fields). */
    fun buildWithFields(commandId: Int, magic: Int, fields: Map<Int, ByteArray>): ByteArray =
        ProtoWriter().apply {
            intAlways(1, commandId)
            intAlways(2, magic)
            for ((tag, body) in fields) message(tag, body)
        }.toByteArray()
}

// ---------------- Translate (0x05) ----------------

object TranslateProto {
    object Cmd {
        const val CTRL = 1; const val RESULT = 2; const val NOTIFY = 161
        const val MODE_SWITCH = 163; const val LANG_SWITCH_REQ = 164
        const val LANG_SWITCH_RSP = 165; const val HEARTBEAT = 255
    }
    object Ctrl { const val NONE = 0; const val OPEN = 1; const val CLOSE = 2; const val PAUSE = 3; const val RESUME = 4 }
    object ErrorCode { const val SUCCESS = 0; const val FAIL = 1; const val NETWORK = 2; const val NOT_SUPPORT = 3; const val FALLBACK_FAIL = 4 }

    data class LangItem(val key: String, val text: String)
    data class TranslateControl(
        val cmd: Int, val languagePair: ByteArray?, val useAudio: Int?,
        val errorCode: Int?, val langList: List<LangItem>, val srcKey: String?, val dstKey: String?
    )
    data class TranslateResult(
        val srcText: String, val dstText: String, val errorCode: Int, val endFlag: Int,
        val speaker: String = ""
    )
    data class TranslateNotify(val cmd: Int, val errorCode: Int)
    data class TranslateResp(val errorCode: Int)
    data class TranslatePacket(
        val cmd: Int, val magic: Int, val control: TranslateControl?, val result: TranslateResult?,
        val notify: TranslateNotify?, val mode: Int?, val resp: TranslateResp?,
        val langSwitchKey: String?, val langSwitchError: Int?
    )

    private fun body(build: ProtoWriter.() -> Unit): ByteArray = ProtoWriter().apply(build).toByteArray()

    fun ctrl(magic: Int, cmd: Int, languagePair: ByteArray? = null, useAudio: Boolean? = null): ByteArray =
        ctrlFull(magic, cmd, languagePair, useAudio, null, null, null)

    fun ctrlFull(
        magic: Int, cmd: Int, languagePair: ByteArray? = null, useAudio: Boolean? = null,
        langList: List<LangItem>? = null, srcKey: String? = null, dstKey: String? = null
    ): ByteArray {
        val c = body {
            intAlways(1, cmd)
            if (languagePair != null && languagePair.isNotEmpty()) bytesAlways(2, languagePair)
            if (useAudio != null) intAlways(3, if (useAudio) 1 else 0)
            langList?.forEach { item ->
                message(5, body {
                    if (item.key.isNotEmpty()) bytesAlways(1, item.key.toByteArray(Charsets.UTF_8))
                    if (item.text.isNotEmpty()) bytesAlways(2, item.text.toByteArray(Charsets.UTF_8))
                })
            }
            if (srcKey != null) bytesAlways(6, srcKey.toByteArray(Charsets.UTF_8))
            if (dstKey != null) bytesAlways(7, dstKey.toByteArray(Charsets.UTF_8))
        }
        return G2Package.build(Cmd.CTRL, magic, 3, c)
    }

    fun open(magic: Int, languagePair: String, useAudio: Boolean = true): ByteArray =
        ctrl(magic, Ctrl.OPEN, languagePair.toByteArray(Charsets.UTF_8), useAudio)
    fun close(magic: Int): ByteArray = ctrl(magic, Ctrl.CLOSE)
    fun pause(magic: Int): ByteArray = ctrl(magic, Ctrl.PAUSE)
    fun resume(magic: Int): ByteArray = ctrl(magic, Ctrl.RESUME)

    fun modeSwitch(magic: Int, mode: Int): ByteArray =
        G2Package.build(Cmd.MODE_SWITCH, magic, 6, body { intAlways(1, mode) })

    fun heartbeat(magic: Int): ByteArray =
        G2Package.build(Cmd.HEARTBEAT, magic, 8, ByteArray(0))

    fun langSwitchRequest(magic: Int, langKey: String): ByteArray =
        G2Package.build(Cmd.LANG_SWITCH_REQ, magic, 9,
            body { bytesAlways(1, langKey.toByteArray(Charsets.UTF_8)) })

    fun langSwitchResponse(magic: Int, errorCode: Int): ByteArray =
        G2Package.build(Cmd.LANG_SWITCH_RSP, magic, 10, body { intAlways(1, errorCode) })

    fun response(magic: Int, errorCode: Int): ByteArray =
        G2Package.build(2, magic, 7, body { intAlways(1, errorCode) })

    fun parseControl(payload: ByteArray): TranslateControl? {
        val m = ProtoReader(payload).message(3) ?: return null
        return TranslateControl(
            cmd = m.int(1) ?: 0,
            languagePair = m.bytes(2),
            useAudio = if (m.has(3)) m.int(3) else null,
            errorCode = if (m.has(4)) m.int(4) else null,
            langList = m.messages(5).map {
                LangItem(
                    key = it.string(1) ?: it.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                    text = it.string(2) ?: it.bytes(2)?.toString(Charsets.UTF_8) ?: ""
                )
            },
            srcKey = m.bytes(6)?.toString(Charsets.UTF_8),
            dstKey = m.bytes(7)?.toString(Charsets.UTF_8)
        )
    }

    fun parseResult(payload: ByteArray): TranslateResult? {
        val r = ProtoReader(payload).message(4) ?: return null
        return TranslateResult(
            srcText = r.bytes(1)?.toString(Charsets.UTF_8) ?: r.string(1) ?: "",
            dstText = r.bytes(2)?.toString(Charsets.UTF_8) ?: r.string(2) ?: "",
            errorCode = r.int(3) ?: 0,
            endFlag = r.int(4) ?: 0,
            speaker = r.bytes(5)?.toString(Charsets.UTF_8) ?: r.string(5) ?: ""
        )
    }

    fun parseNotify(payload: ByteArray): TranslateNotify? {
        val m = ProtoReader(payload).message(5) ?: return null
        return TranslateNotify(m.int(1) ?: 0, m.int(2) ?: 0)
    }

    fun parse(payload: ByteArray): TranslatePacket {
        val r = ProtoReader(payload)
        val mode = r.message(6)?.int(1)
        val resp = r.message(7)?.let { TranslateResp(it.int(1) ?: 0) }
        val langReq = r.message(9)?.bytes(1)?.toString(Charsets.UTF_8)
        val langRsp = r.message(10)?.int(1)
        return TranslatePacket(
            cmd = r.int(1) ?: 0,
            magic = r.int(2) ?: 0,
            control = parseControl(payload),
            result = parseResult(payload),
            notify = parseNotify(payload),
            mode = mode,
            resp = resp,
            langSwitchKey = langReq,
            langSwitchError = langRsp
        )
    }
}

// ---------------- AudioReport (0x13) ----------------

object AudioReportProto {
    object Cmd { const val CONTROL = 1; const val STATUS_NOTIFY = 161 }
    object Ctrl { const val NONE = 0; const val START = 1; const val STOP = 2 }
    object Result { const val NONE = 0; const val COMPLETED = 1; const val CANCELED = 2 }

    data class AudioReportNotify(val result: Int)
    data class AudioReportPacket(
        val cmd: Int, val magic: Int, val ctrlCmd: Int?, val promptText: String?,
        val notify: AudioReportNotify?, val commError: Int?
    )

    fun control(magic: Int, cmd: Int, promptText: String = ""): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, cmd)
            if (promptText.isNotEmpty()) bytesAlways(2, promptText.toByteArray(Charsets.UTF_8))
        }.toByteArray()
        return G2Package.build(Cmd.CONTROL, magic, 3, body)
    }

    fun start(magic: Int, promptText: String = "Even audio report"): ByteArray =
        control(magic, Ctrl.START, promptText)
    fun stop(magic: Int): ByteArray = control(magic, Ctrl.STOP)

    fun parseStatusNotify(payload: ByteArray): AudioReportNotify? {
        val m = ProtoReader(payload).message(4) ?: return null
        return AudioReportNotify(m.int(1) ?: 0)
    }
    fun parseCommError(payload: ByteArray): Int? =
        ProtoReader(payload).message(5)?.let { it.int(1) ?: 0 }

    fun parse(payload: ByteArray): AudioReportPacket {
        val r = ProtoReader(payload)
        val c = r.message(3)
        return AudioReportPacket(
            cmd = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            ctrlCmd = c?.int(1),
            promptText = c?.bytes(2)?.toString(Charsets.UTF_8),
            notify = parseStatusNotify(payload),
            commError = parseCommError(payload)
        )
    }
}

// ---------------- Notes (0x12) ----------------

object NoteProto {
    /** App -> glasses command ids (confirmed, proto_note_ex.dart). */
    object AppCmd {
        const val LIST_ITEM = 1        // field 3
        const val DETAIL_META = 2      // field 4
        const val DETAIL_PAGE = 3      // field 5
        const val CONTROL = 4          // field 6
        const val DRAFT_ASR_RESULT = 5 // field 13
        const val COMM_RESP = 166      // field 12
    }
    /** Glasses -> app command ids (confirmed, NoteOsCommand mirror). */
    object OsCmd {
        const val STATUS_NOTIFY = 161       // field 11
        const val LIST_REQUEST = 162        // field 7
        const val DETAIL_REQUEST = 163      // field 8
        const val PAGE_REQUEST = 164        // field 9
        const val PAGE_LOAD_DONE = 165      // field 10
        const val COMM_RESP = 166           // field 12
        const val DRAFT_CONTROL = 167       // field 14
        const val DRAFT_VOICE_CONTROL = 168 // field 15
    }
    object UpdateType { const val FULL = 1; const val MODIFY = 2 }
    object Ctrl { const val NONE = 0; const val CLOSE = 2; const val REFRESH = 4; const val DETAIL_INVALID = 5 }
    object DraftAction { const val NONE = 0; const val CREATE = 1; const val UNDO = 2; const val SAVE = 3; const val DISCARD = 4 }
    object DraftVoiceAction { const val NONE = 0; const val START = 1; const val STOP_MANUAL = 2; const val STOP_TIMEOUT = 3 }
    object BatchDir { const val INIT = 0; const val UP = 1; const val DOWN = 2 }
    object BatchStatus { const val OK = 0; const val NO_MORE = 1; const val FAILED = 2 }
    object Entry { const val NONE = 0; const val SHORTCUT_FOREGROUND = 1; const val BACKGROUND = 2 }
    const val SID = 0x12

    data class NoteItem(
        val noteId: ByteArray, val displayTime: String, val isPinned: Boolean,
        val title: String, val summary: String
    )
    data class NoteListItem(
        val sessionId: Int, val updateType: Int, val dir: Int, val batchStatus: Int,
        val items: List<NoteItem>, val errorCode: Int?, val fromNoteId: ByteArray?, val requestId: Int?
    )
    data class NoteDetailMeta(
        val noteId: ByteArray, val title: String, val displayTime: String, val isPinned: Boolean,
        val totalPages: Int, val totalLines: Int, val errorCode: Int?, val requestId: Int?
    )
    data class NoteDetailPage(
        val noteId: ByteArray, val pageId: Int, val pageLineCount: Int, val pageText: String,
        val startLine: Int, val requestId: Int?, val errorCode: Int?
    )
    data class NoteControl(val cmd: Int, val entry: Int?, val errorCode: Int?, val noteId: ByteArray?)
    data class NoteListRequest(val dir: Int?, val fromNoteId: ByteArray?, val requestId: Int?)
    data class NoteDetailRequest(val noteId: ByteArray, val requestId: Int?)
    data class NotePageRequest(val noteId: ByteArray, val pageId: Int, val requestId: Int?)
    data class NotePageLoadDone(val noteId: ByteArray, val startPageId: Int, val endPageId: Int)
    data class NoteCommResp(val ackedCommand: Int, val errorCode: Int)
    data class NoteStatusNotify(val cmd: Int, val entry: Int?, val errorCode: Int?)
    data class NoteDraftAsr(val replaceFrom: Int, val text: String, val lineCount: Int, val isFinal: Boolean)
    data class NoteDraftControl(val action: Int, val entry: Int?)
    data class NoteDraftVoiceControl(val action: Int)
    data class NotePacket(
        val cmd: Int, val magic: Int, val text: String?, val errorCode: Int?,
        val listItem: NoteListItem? = null,
        val detailMeta: NoteDetailMeta? = null,
        val detailPage: NoteDetailPage? = null,
        val control: NoteControl? = null,
        val listReq: NoteListRequest? = null,
        val detailReq: NoteDetailRequest? = null,
        val pageReq: NotePageRequest? = null,
        val loadDone: NotePageLoadDone? = null,
        val commResp: NoteCommResp? = null,
        val statusNotify: NoteStatusNotify? = null,
        val draftAsr: NoteDraftAsr? = null,
        val draftControl: NoteDraftControl? = null,
        val draftVoice: NoteDraftVoiceControl? = null,
        val networkDisconnected: Boolean? = null
    )

    private fun noteItemBody(item: NoteItem): ByteArray = ProtoWriter().apply {
        bytesAlways(1, item.noteId)
        if (item.displayTime.isNotEmpty()) stringAlways(2, item.displayTime)
        if (item.isPinned) boolAlways(3, true)
        if (item.title.isNotEmpty()) bytesAlways(4, item.title.toByteArray(Charsets.UTF_8))
        if (item.summary.isNotEmpty()) bytesAlways(5, item.summary.toByteArray(Charsets.UTF_8))
    }.toByteArray()

    /** App -> glasses cmd 1, field 3 NoteListItem. */
    fun listItem(
        magic: Int, sessionId: Int, updateType: Int, dir: Int, batchStatus: Int,
        items: List<NoteItem>, errorCode: Int = 0, fromNoteId: ByteArray? = null, requestId: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, sessionId)
            intAlways(2, updateType)
            intAlways(3, dir)
            intAlways(4, batchStatus)
            items.forEach { message(7, noteItemBody(it)) }
            if (errorCode != 0) intAlways(8, errorCode)
            if (fromNoteId != null) bytesAlways(9, fromNoteId)
            if (requestId != 0) intAlways(10, requestId)
        }.toByteArray()
        return G2Package.build(AppCmd.LIST_ITEM, magic, 3, body)
    }

    /** App -> glasses cmd 2, field 4 NoteDetailMeta. */
    fun detailMeta(
        magic: Int, noteId: ByteArray, title: String, displayTime: String, isPinned: Boolean,
        totalPages: Int, totalLines: Int, errorCode: Int = 0, requestId: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            bytesAlways(1, noteId)
            bytesAlways(2, title.toByteArray(Charsets.UTF_8))
            if (displayTime.isNotEmpty()) stringAlways(3, displayTime)
            if (isPinned) boolAlways(4, true)
            intAlways(5, totalPages)
            intAlways(6, totalLines)
            if (errorCode != 0) intAlways(7, errorCode)
            if (requestId != 0) intAlways(8, requestId)
        }.toByteArray()
        return G2Package.build(AppCmd.DETAIL_META, magic, 4, body)
    }

    /** App -> glasses cmd 3, field 5 NoteDetailPage. */
    fun detailPage(
        magic: Int, noteId: ByteArray, pageId: Int, pageLineCount: Int, pageText: String,
        startLine: Int, requestId: Int = 0, errorCode: Int = 0
    ): ByteArray {
        val body = ProtoWriter().apply {
            bytesAlways(1, noteId)
            intAlways(2, pageId)
            intAlways(3, pageLineCount)
            bytesAlways(4, pageText.toByteArray(Charsets.UTF_8))
            intAlways(5, startLine)
            if (requestId != 0) intAlways(6, requestId)
            if (errorCode != 0) intAlways(7, errorCode)
        }.toByteArray()
        return G2Package.build(AppCmd.DETAIL_PAGE, magic, 5, body)
    }

    /** App -> glasses cmd 4, field 6 NoteControl. */
    fun ctrl(magic: Int, cmd: Int, entry: Int? = null, errorCode: Int = 0, noteId: ByteArray? = null): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, cmd)
            if (entry != null) intAlways(2, entry)
            if (errorCode != 0) intAlways(3, errorCode)
            if (noteId != null) bytesAlways(4, noteId)
        }.toByteArray()
        return G2Package.build(AppCmd.CONTROL, magic, 6, body)
    }
    fun close(magic: Int, noteId: ByteArray? = null): ByteArray = ctrl(magic, Ctrl.CLOSE, noteId = noteId)
    fun refresh(magic: Int, noteId: ByteArray? = null): ByteArray = ctrl(magic, Ctrl.REFRESH, noteId = noteId)
    fun detailInvalid(magic: Int, noteId: ByteArray): ByteArray = ctrl(magic, Ctrl.DETAIL_INVALID, noteId = noteId)

    /** App -> glasses cmd 5, field 13 NoteDraftAsrResult. */
    fun draftAsrResult(magic: Int, replaceFrom: Int, text: String, lineCount: Int, isFinal: Boolean): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, replaceFrom)
            bytesAlways(2, text.toByteArray(Charsets.UTF_8))
            intAlways(3, lineCount)
            boolAlways(4, isFinal)
        }.toByteArray()
        return G2Package.build(AppCmd.DRAFT_ASR_RESULT, magic, 13, body)
    }

    /** App -> glasses cmd 166, field 12 NoteCommResp. */
    fun commResp(magic: Int, ackedCommand: Int, errorCode: Int = 0): ByteArray =
        G2Package.build(AppCmd.COMM_RESP, magic, 12, ProtoWriter().apply {
            intAlways(1, ackedCommand); intAlways(2, errorCode)
        }.toByteArray())

    private fun item(r: ProtoReader): NoteItem = NoteItem(
        noteId = r.bytes(1) ?: ByteArray(0),
        displayTime = r.string(2) ?: r.bytes(2)?.toString(Charsets.UTF_8) ?: "",
        isPinned = r.bool(3) ?: false,
        title = r.bytes(4)?.toString(Charsets.UTF_8) ?: r.string(4) ?: "",
        summary = r.bytes(5)?.toString(Charsets.UTF_8) ?: r.string(5) ?: ""
    )

    fun parse(payload: ByteArray): NotePacket {
        val r = ProtoReader(payload)
        val cmd = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        val listItem = r.message(3)?.let { m ->
            NoteListItem(
                sessionId = m.int(1) ?: 0,
                updateType = m.int(2) ?: 0,
                dir = m.int(3) ?: 0,
                batchStatus = m.int(4) ?: 0,
                items = m.messages(7).map { item(it) },
                errorCode = if (m.has(8)) m.int(8) else null,
                fromNoteId = m.bytes(9),
                requestId = if (m.has(10)) m.int(10) else null
            )
        }
        val detailMeta = r.message(4)?.let { m ->
            NoteDetailMeta(
                noteId = m.bytes(1) ?: ByteArray(0),
                title = m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "",
                displayTime = m.string(3) ?: m.bytes(3)?.toString(Charsets.UTF_8) ?: "",
                isPinned = m.bool(4) ?: false,
                totalPages = m.int(5) ?: 0,
                totalLines = m.int(6) ?: 0,
                errorCode = if (m.has(7)) m.int(7) else null,
                requestId = if (m.has(8)) m.int(8) else null
            )
        }
        val detailPage = r.message(5)?.let { m ->
            NoteDetailPage(
                noteId = m.bytes(1) ?: ByteArray(0),
                pageId = m.int(2) ?: 0,
                pageLineCount = m.int(3) ?: 0,
                pageText = m.bytes(4)?.toString(Charsets.UTF_8) ?: m.string(4) ?: "",
                startLine = m.int(5) ?: 0,
                requestId = if (m.has(6)) m.int(6) else null,
                errorCode = if (m.has(7)) m.int(7) else null
            )
        }
        val control = r.message(6)?.let { m ->
            NoteControl(
                cmd = m.int(1) ?: 0, entry = if (m.has(2)) m.int(2) else null,
                errorCode = if (m.has(3)) m.int(3) else null, noteId = m.bytes(4)
            )
        }
        val listReq = r.message(7)?.let { m ->
            NoteListRequest(
                dir = if (m.has(1)) m.int(1) else null,
                fromNoteId = m.bytes(2),
                requestId = if (m.has(3)) m.int(3) else null
            )
        }
        val detailReq = r.message(8)?.let { m ->
            NoteDetailRequest(m.bytes(1) ?: ByteArray(0), if (m.has(2)) m.int(2) else null)
        }
        val pageReq = r.message(9)?.let { m ->
            NotePageRequest(m.bytes(1) ?: ByteArray(0), m.int(2) ?: 0, if (m.has(3)) m.int(3) else null)
        }
        val loadDone = r.message(10)?.let { m ->
            NotePageLoadDone(m.bytes(1) ?: ByteArray(0), m.int(2) ?: 0, m.int(3) ?: 0)
        }
        val statusNotify = r.message(11)?.let { m ->
            NoteStatusNotify(
                cmd = m.int(1) ?: 0, entry = if (m.has(2)) m.int(2) else null,
                errorCode = if (m.has(3)) m.int(3) else null
            )
        }
        val commResp = r.message(12)?.let { NoteCommResp(it.int(1) ?: 0, it.int(2) ?: 0) }
        val draftAsr = r.message(13)?.let { m ->
            NoteDraftAsr(
                replaceFrom = m.int(1) ?: 0,
                text = m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "",
                lineCount = m.int(3) ?: 0,
                isFinal = m.bool(4) ?: false
            )
        }
        val draftControl = r.message(14)?.let { m ->
            NoteDraftControl(m.int(1) ?: 0, if (m.has(2)) m.int(2) else null)
        }
        val draftVoice = r.message(15)?.let { NoteDraftVoiceControl(it.int(1) ?: 0) }
        val network = r.message(16)?.bool(1)
        val text = detailPage?.pageText
            ?: listItem?.items?.firstOrNull()?.title
            ?: detailMeta?.title
            ?: draftAsr?.text
            ?: detailReq?.noteId?.let { Hex.encode(it) }
            ?: listReq?.let { "dir=${it.dir}" }
            ?: pageReq?.let { "page=${it.pageId}" }
        val err = commResp?.errorCode?.takeIf { it != 0 }
            ?: detailMeta?.errorCode?.takeIf { it != 0 }
            ?: detailPage?.errorCode?.takeIf { it != 0 }
            ?: listItem?.errorCode?.takeIf { it != 0 }
            ?: statusNotify?.errorCode?.takeIf { it != 0 }
        return NotePacket(
            cmd = cmd, magic = magic, text = text, errorCode = err,
            listItem = listItem, detailMeta = detailMeta, detailPage = detailPage,
            control = control, listReq = listReq, detailReq = detailReq, pageReq = pageReq,
            loadDone = loadDone, commResp = commResp, statusNotify = statusNotify,
            draftAsr = draftAsr, draftControl = draftControl, draftVoice = draftVoice,
            networkDisconnected = network
        )
    }
}

// ---------------- Quicklist (0x0C) ----------------

object QuicklistProto {
    object Cmd { const val ITEM = 1; const val MULT_ITEMS = 2; const val EVENT = 3 }
    // eQuicklistDataType (official schema): 0 UNKNOWN_TYPE, 1 FULL_UPDATE, 2 ADD.
    object DataType { const val UNKNOWN = 0; const val FULL_UPDATE = 1; const val ADD = 2 }
    object TsType { const val DATETIME = 0; const val DATE = 1; const val TIME = 2 }
    object EventType { const val NONE = 0; const val UPDATE_DATA_UP = 1; const val UPDATE_DATA_DOWN = 2 }
    const val SID = 0x0C

    data class QuicklistItem(
        val uid: Int, val index: Int, val isCompleted: Boolean, val timestamp: Long,
        val title: String, val errorCode: Int?, val tsType: Int
    )
    data class QuicklistMultItems(
        val dataType: Int, val totalCount: Int, val items: List<QuicklistItem>, val errorCode: Int?
    )
    data class QuicklistEvent(val event: Int, val uid: Int, val errorCode: Int?)
    data class QuicklistForegroundResult(
        val createdCount: Int, val outcome: Int, val previewTitles: List<String>,
        val resultText: String, val errorCode: Int?
    )
    data class QuicklistForegroundAsr(val replaceFrom: Int, val text: String, val isFinal: Boolean)
    data class QuicklistPacket(
        val cmd: Int, val magic: Int, val item: QuicklistItem?,
        val multItems: QuicklistMultItems?, val event: QuicklistEvent?,
        val foregroundResult: QuicklistForegroundResult?, val foregroundAsr: QuicklistForegroundAsr?,
        val commRespAcked: Int?, val commRespError: Int?
    )

    private fun itemBody(item: QuicklistItem): ByteArray = ProtoWriter().apply {
        intAlways(1, item.uid)
        intAlways(2, item.index)
        intAlways(3, if (item.isCompleted) 1 else 0)
        if (item.timestamp != 0L) int64(4, item.timestamp)
        if (item.title.isNotEmpty()) bytesAlways(5, item.title.toByteArray(Charsets.UTF_8))
        if (item.errorCode != null) intAlways(6, item.errorCode)
        when (item.tsType) {
            TsType.DATETIME -> {}
            else -> intAlways(7, item.tsType)
        }
    }.toByteArray()

    fun item(magic: Int, item: QuicklistItem): ByteArray =
        G2Package.build(Cmd.ITEM, magic, 3, itemBody(item))

    fun multItems(magic: Int, dataType: Int, items: List<QuicklistItem>): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, dataType)
            intAlways(2, items.size)
            items.forEach { message(3, itemBody(it)) }
        }.toByteArray()
        return G2Package.build(Cmd.MULT_ITEMS, magic, 4, body)
    }

    fun fullUpdate(magic: Int, items: List<QuicklistItem>): ByteArray =
        multItems(magic, DataType.FULL_UPDATE, items)

    /** App -> glasses commResp (field 9). The package command id is the event id being acked. */
    fun commResp(magic: Int, ackedCommand: Int, errorCode: Int = 0): ByteArray =
        G2Package.build(Cmd.EVENT, magic, 9, ProtoWriter().apply {
            intAlways(1, ackedCommand); intAlways(2, errorCode)
        }.toByteArray())

    fun addItem(magic: Int, item: QuicklistItem): ByteArray =
        item(magic, item.copy(index = 0))

    fun parseItem(r: ProtoReader): QuicklistItem = QuicklistItem(
        uid = r.int(1) ?: 0,
        index = r.int(2) ?: 0,
        isCompleted = (r.int(3) ?: 0) != 0,
        timestamp = r.varint(4) ?: 0L,
        title = r.bytes(5)?.toString(Charsets.UTF_8) ?: r.string(5) ?: "",
        errorCode = if (r.has(6)) r.int(6) else null,
        tsType = r.int(7) ?: 0
    )

    fun parse(payload: ByteArray): QuicklistPacket {
        val r = ProtoReader(payload)
        val item = r.message(3)?.let { parseItem(it) }
        val mult = r.message(4)?.let { m ->
            QuicklistMultItems(
                dataType = m.int(1) ?: 0,
                totalCount = m.int(2) ?: 0,
                items = m.messages(3).map { parseItem(it) },
                errorCode = if (m.has(4)) m.int(4) else null
            )
        }
        val event = r.message(5)?.let { m ->
            QuicklistEvent(
                event = m.int(1) ?: 0, uid = m.int(2) ?: 0,
                errorCode = if (m.has(3)) m.int(3) else null
            )
        }
        val foregroundResult = r.message(8)?.let { m ->
            QuicklistForegroundResult(
                createdCount = m.int(1) ?: 0,
                outcome = m.int(2) ?: 0,
                previewTitles = m.messages(3).map { p ->
                    p.bytes(1)?.toString(Charsets.UTF_8) ?: p.string(1) ?: ""
                },
                resultText = m.bytes(4)?.toString(Charsets.UTF_8) ?: m.string(4) ?: "",
                errorCode = if (m.has(5)) m.int(5) else null
            )
        }
        val foregroundAsr = r.message(7)?.let { m ->
            QuicklistForegroundAsr(
                replaceFrom = m.int(1) ?: 0,
                text = m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "",
                isFinal = m.bool(3) ?: false
            )
        }
        val comm = r.message(9)
        return QuicklistPacket(
            cmd = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            item = item, multItems = mult, event = event,
            foregroundResult = foregroundResult, foregroundAsr = foregroundAsr,
            commRespAcked = comm?.int(1), commRespError = comm?.int(2)
        )
    }

    fun parseText(payload: ByteArray): String? {
        val p = parse(payload)
        return p.item?.title
            ?: p.multItems?.items?.firstOrNull()?.title
            ?: p.foregroundResult?.resultText
            ?: p.foregroundAsr?.text
    }
}

// ---------------- Health (0x0E) ----------------

object HealthProto {
    object Cmd { const val SINGLE_DATA = 1; const val MULT_DATA = 2; const val SLEEP_DETAIL = 5 }
    object DataType {
        const val UNKNOWN = 0; const val ALL = 1; const val STEPS = 2; const val CALORIES = 3
        const val SLEEP = 4; const val HEART_RATE = 5; const val BLOOD_OXYGEN = 6
        const val TEMPERATURE = 7; const val HRV = 8; const val PRODUCTIVITY = 9
    }
    object SleepState { const val UNKNOWN = 0; const val AWAKE = 1; const val ASLEEP = 2 }
    const val SID = 0x0E

    data class SingleData(
        val dataType: Int, val goal: Int, val value: Double, val avgValue: Double?,
        val duration: Int, val errorCode: Int?, val trend: Int?, val minValue: Double?, val maxValue: Double?
    )
    data class MultData(
        val dataType: Int, val dataSet: List<SingleData>, val errorCode: Int?,
        val updatedAt: Int?, val historyState: Int?
    )
    data class SingleHighlight(val dataType: Int, val text: String, val errorCode: Int?)
    data class MultHighlight(val highlights: List<SingleHighlight>, val errorCode: Int?, val status: Int?)
    data class SleepSegment(val state: Int, val durationSec: Int)
    data class SleepDetail(
        val gradeText: String, val startAt: Long, val endAt: Long,
        val segments: List<SleepSegment>, val errorCode: Int?
    )
    data class HealthPacket(
        val cmd: Int, val magic: Int, val single: SingleData?, val mult: MultData?,
        val singleHighlight: SingleHighlight?, val multHighlight: MultHighlight?,
        val sleep: SleepDetail?
    )

    private fun singleBody(d: SingleData): ByteArray = ProtoWriter().apply {
        intAlways(1, d.dataType)
        if (d.goal != 0) intAlways(2, d.goal)
        if (d.value != 0.0) double(3, d.value)
        if (d.avgValue != null) doubleAlways(4, d.avgValue)
        if (d.duration != 0) intAlways(5, d.duration)
        if (d.errorCode != null) intAlways(6, d.errorCode)
        if (d.trend != null) intAlways(7, d.trend)
        if (d.minValue != null) doubleAlways(8, d.minValue)
        if (d.maxValue != null) doubleAlways(9, d.maxValue)
    }.toByteArray()

    private fun parseSingle(r: ProtoReader): SingleData = SingleData(
        dataType = r.int(1) ?: 0,
        goal = r.int(2) ?: 0,
        value = r.double(3) ?: 0.0,
        avgValue = if (r.has(4)) r.double(4) else null,
        duration = r.int(5) ?: 0,
        errorCode = if (r.has(6)) r.int(6) else null,
        trend = if (r.has(7)) r.int(7) else null,
        minValue = if (r.has(8)) r.double(8) else null,
        maxValue = if (r.has(9)) r.double(9) else null
    )

    fun single(magic: Int, data: SingleData): ByteArray =
        G2Package.build(Cmd.SINGLE_DATA, magic, 3, singleBody(data))

    fun mult(magic: Int, data: MultData): ByteArray {
        val body = ProtoWriter().apply {
            intAlways(1, data.dataType)
            data.dataSet.forEach { message(2, singleBody(it)) }
            if (data.errorCode != null) intAlways(3, data.errorCode)
            if (data.updatedAt != null) intAlways(4, data.updatedAt)
            if (data.historyState != null) intAlways(5, data.historyState)
        }.toByteArray()
        return G2Package.build(Cmd.MULT_DATA, magic, 4, body)
    }

    fun sleepDetail(magic: Int, detail: SleepDetail): ByteArray {
        val body = ProtoWriter().apply {
            if (detail.gradeText.isNotEmpty()) stringAlways(1, detail.gradeText)
            intAlways(2, detail.startAt.toInt())
            intAlways(3, detail.endAt.toInt())
            detail.segments.forEach { seg ->
                message(4, ProtoWriter().apply {
                    intAlways(1, seg.state)
                    intAlways(2, seg.durationSec)
                }.toByteArray())
            }
            if (detail.errorCode != null) intAlways(5, detail.errorCode)
        }.toByteArray()
        return G2Package.build(Cmd.SLEEP_DETAIL, magic, 7, body)
    }

    fun parse(payload: ByteArray): HealthPacket {
        val r = ProtoReader(payload)
        val single = r.message(3)?.let { parseSingle(it) }
        val mult = r.message(4)?.let { m ->
            MultData(
                dataType = m.int(1) ?: 0,
                dataSet = m.messages(2).map { parseSingle(it) },
                errorCode = if (m.has(3)) m.int(3) else null,
                updatedAt = if (m.has(4)) m.int(4) else null,
                historyState = if (m.has(5)) m.int(5) else null
            )
        }
        val singleHl = r.message(5)?.let { m ->
            SingleHighlight(
                dataType = m.int(1) ?: 0,
                text = m.bytes(2)?.toString(Charsets.UTF_8) ?: m.string(2) ?: "",
                errorCode = if (m.has(3)) m.int(3) else null
            )
        }
        val multHl = r.message(6)?.let { m ->
            MultHighlight(
                highlights = m.messages(1).map { hl ->
                    SingleHighlight(
                        dataType = hl.int(1) ?: 0,
                        text = hl.bytes(2)?.toString(Charsets.UTF_8) ?: hl.string(2) ?: "",
                        errorCode = if (hl.has(3)) hl.int(3) else null
                    )
                },
                errorCode = if (m.has(2)) m.int(2) else null,
                status = if (m.has(3)) m.int(3) else null
            )
        }
        val sleep = r.message(7)?.let { m ->
            SleepDetail(
                gradeText = m.string(1) ?: m.bytes(1)?.toString(Charsets.UTF_8) ?: "",
                startAt = m.varint(2) ?: 0L,
                endAt = m.varint(3) ?: 0L,
                segments = m.messages(4).map { s ->
                    SleepSegment(state = s.int(1) ?: 0, durationSec = s.int(2) ?: 0)
                },
                errorCode = if (m.has(5)) m.int(5) else null
            )
        }
        return HealthPacket(
            cmd = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            single = single, mult = mult, singleHighlight = singleHl,
            multHighlight = multHl, sleep = sleep
        )
    }

    fun dataTypeLabel(type: Int): String = when (type) {
        DataType.STEPS -> "Steps"
        DataType.CALORIES -> "Calories"
        DataType.SLEEP -> "Sleep"
        DataType.HEART_RATE -> "Heart rate"
        DataType.BLOOD_OXYGEN -> "Blood oxygen"
        DataType.TEMPERATURE -> "Temperature"
        DataType.HRV -> "HRV"
        DataType.PRODUCTIVITY -> "Productivity"
        DataType.ALL -> "All"
        else -> "Type $type"
    }

    fun sleepStateLabel(state: Int): String = when (state) {
        SleepState.AWAKE -> "Awake"
        SleepState.ASLEEP -> "Asleep"
        else -> "Unknown"
    }

    fun describe(payload: ByteArray): String {
        val p = parse(payload)
        return when (p.cmd) {
            Cmd.SINGLE_DATA -> p.single?.let {
                "health single ${dataTypeLabel(it.dataType)} value=${it.value} goal=${it.goal} duration=${it.duration}"
            } ?: "health single (empty)"
            Cmd.MULT_DATA -> p.mult?.let { m ->
                "health mult ${dataTypeLabel(m.dataType)} sets=${m.dataSet.size} updated=${m.updatedAt} history=${m.historyState}"
            } ?: "health mult (empty)"
            Cmd.SLEEP_DETAIL -> p.sleep?.let { s ->
                "health sleep grade='${s.gradeText}' segments=${s.segments.size} " +
                    "asleep=${s.segments.filter { it.state == SleepState.ASLEEP }.sumOf { it.durationSec }}s"
            } ?: "health sleep (empty)"
            else -> "health cmd=${p.cmd} magic=${p.magic}"
        }
    }
}

// ---------------- SyncInfo (0x0D) ----------------

object SyncInfoProto {
    object Cmd { const val APP_REQUEST = 0; const val OS_NOTIFY = 1 }
    data class AppIds(val backgroundAppId: Int, val foregroundAppId: Int)
    fun request(magic: Int): ByteArray = G2Package.build(Cmd.APP_REQUEST, magic, null, null)
    fun notify(magic: Int, backgroundAppId: Int, foregroundAppId: Int): ByteArray =
        G2Package.build(Cmd.OS_NOTIFY, magic, 3, ProtoWriter().apply {
            intAlways(1, backgroundAppId); intAlways(2, foregroundAppId)
        }.toByteArray())
    fun parse(payload: ByteArray): AppIds? {
        val m = ProtoReader(payload).message(3) ?: return null
        return AppIds(m.int(1) ?: 0, m.int(2) ?: 0)
    }
}

// ---------------- ModuleConfig (0x20) ----------------

object ModuleConfigProto {
    const val CMD_SYSTEM_GENERAL_SETTING = 0
    const val SID = 0x20
    data class ModuleConfig(val cmd: Int, val magic: Int, val languageIndex: Int?, val autoCloseValue: Int?)
    fun systemGeneralSetting(magic: Int, languageIndex: Int): ByteArray =
        G2Package.build(CMD_SYSTEM_GENERAL_SETTING, magic, 3,
            ProtoWriter().apply { intAlways(1, languageIndex) }.toByteArray())
    fun dashboardAutoClose(magic: Int, autoCloseValue: Int): ByteArray =
        G2Package.build(CMD_SYSTEM_GENERAL_SETTING, magic, 4,
            ProtoWriter().apply { intAlways(1, autoCloseValue) }.toByteArray())
    fun parse(payload: ByteArray): ModuleConfig = ProtoReader(payload).let { r ->
        ModuleConfig(
            cmd = r.int(1) ?: 0, magic = r.int(2) ?: 0,
            languageIndex = r.message(3)?.int(1),
            autoCloseValue = r.message(4)?.int(1)
        )
    }
}

// ---------------- Notification (0x04) ----------------

object NotificationProto {
    const val SID = 0x04
    object Cmd {
        const val NONE = 0
        const val CTRL = 1
        const val IOS = 2
        const val WHITELIST_CTRL = 3
        const val WHITELIST_CHK = 4
        const val COMM_RSP = 161
    }
    object WhitelistCheck { const val UNKNOWN = 0; const val FILE_INEXIST = 1; const val SUCCESS = 2; const val FAIL = 3 }

    /** NotificationDataPackage fields: 1 cmd, 2 magic, 3 ctrl, 4 IOS, 5 resp, 6 whitelistCtrl, 7 whitelistChk. */
    data class NotificationCtrl(
        val enabled: Int?, val autoDisp: Int?, val dispTime: Int?,
        val avoidDisturb: Int?, val errorCode: Int?
    )
    data class WhitelistCheckResult(val crc: Int?, val status: Int?, val errorCode: Int?)
    data class NotificationPacket(
        val cmd: Int, val magic: Int, val ctrl: NotificationCtrl?,
        val commRespCmd: Int?, val commRespError: Int?,
        val whitelistCtrlDisable: Int?, val whitelistCtrlError: Int?,
        val whitelistCheck: WhitelistCheckResult?
    )

    fun parse(payload: ByteArray): NotificationCtrl? {
        val m = ProtoReader(payload).message(3) ?: return null
        return NotificationCtrl(
            enabled = if (m.has(1)) m.int(1) else null,
            autoDisp = if (m.has(2)) m.int(2) else null,
            dispTime = if (m.has(3)) m.int(3) else null,
            errorCode = if (m.has(4)) m.int(4) else null,
            avoidDisturb = if (m.has(5)) m.int(5) else null
        )
    }

    fun parsePacket(payload: ByteArray): NotificationPacket {
        val r = ProtoReader(payload)
        val ctrl = parse(payload)
        val resp = r.message(5)
        val wlCtrl = r.message(6)
        val wlChk = r.message(7)?.let { m ->
            WhitelistCheckResult(
                crc = if (m.has(1)) m.int(1) else null,
                status = if (m.has(2)) m.int(2) else null,
                errorCode = if (m.has(3)) m.int(3) else null
            )
        }
        return NotificationPacket(
            cmd = r.int(1) ?: 0, magic = r.int(2) ?: 0, ctrl = ctrl,
            commRespCmd = resp?.int(1), commRespError = resp?.int(2),
            whitelistCtrlDisable = wlCtrl?.let { if (it.has(1)) it.int(1) else null },
            whitelistCtrlError = wlCtrl?.let { if (it.has(2)) it.int(2) else null },
            whitelistCheck = wlChk
        )
    }

    fun whitelistCheck(magic: Int, crc: Int): ByteArray =
        G2Package.build(Cmd.WHITELIST_CHK, magic, 7, ProtoWriter().apply {
            intAlways(1, crc)
        }.toByteArray())

    fun control(
        magic: Int, notificationEnable: Boolean, autoDisplayEnable: Boolean,
        avoidDisturbEnable: Boolean, stayTimeSec: Int = 5
    ): ByteArray =
        G2Package.build(Cmd.CTRL, magic, 3, ProtoWriter().apply {
            intAlways(1, if (notificationEnable) 1 else 0)
            intAlways(2, if (autoDisplayEnable) 1 else 0)
            intAlways(3, stayTimeSec.coerceAtLeast(0))
            intAlways(5, if (avoidDisturbEnable) 1 else 0)
        }.toByteArray())

    fun whitelistCtrl(magic: Int, disable: Boolean): ByteArray =
        G2Package.build(Cmd.WHITELIST_CTRL, magic, 6, ProtoWriter().apply {
            intAlways(1, if (disable) 1 else 0)
        }.toByteArray())

    fun commResponse(magic: Int, cmdId: Int, errorCode: Int): ByteArray =
        G2Package.build(Cmd.COMM_RSP, magic, 5, ProtoWriter().apply {
            intAlways(1, cmdId)
            intAlways(2, errorCode)
        }.toByteArray())
}

// ---------------- Ring relay (0x91) ----------------

object RingRelayProto {
    const val SID = 0x91
    object Cmd { const val NONE = 0; const val EVENT = 1; const val RAW_DATA = 2 }
    data class RingEvent(val ringMac: ByteArray, val eventId: Int, val eventParam: Int, val errorCode: Int?)
    data class RingRawData(
        val battery: Int?, val chargeStates: Int?, val hr: Int?, val hrTs: Int?,
        val spo2: Int?, val spo2Ts: Int?, val hrv: Int?, val hrvTs: Int?,
        val temp: Int?, val steps: Int?, val actKcal: Int?, val allKcal: Int?,
        val tempTs: Int? = null, val stepsTs: Int? = null, val actKcalTs: Int? = null,
        val allKcalTs: Int? = null, val errorCode: Int? = null
    )
    data class RelayPacket(val cmd: Int, val magic: Int, val event: RingEvent?, val raw: RingRawData?)

    fun parse(payload: ByteArray): RelayPacket {
        val r = ProtoReader(payload)
        val cmd = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        val event = r.message(3)?.let { m ->
            RingEvent(
                ringMac = m.bytes(1) ?: ByteArray(0),
                eventId = m.int(2) ?: 0,
                eventParam = m.int(3) ?: 0,
                errorCode = if (m.has(4)) m.int(4) else null
            )
        }
        val raw = r.message(4)?.let { m ->
            fun oi(n: Int) = if (m.has(n)) m.int(n) else null
            RingRawData(
                battery = oi(1), chargeStates = oi(2), hr = oi(3), hrTs = oi(4),
                spo2 = oi(5), spo2Ts = oi(6), hrv = oi(7), hrvTs = oi(8),
                temp = oi(9), actKcal = oi(11), allKcal = oi(13),
                steps = oi(15), tempTs = oi(10), actKcalTs = oi(12),
                allKcalTs = oi(14), stepsTs = oi(16), errorCode = oi(17)
            )
        }
        return RelayPacket(cmd, magic, event, raw)
    }
}

// ---------------- GlassesCase (0x81) ----------------

object GlassesCaseProto {
    const val SID = 0x81
    data class CaseInfo(val soc: Int?, val chargeStatus: Int?, val lidStatus: Int?, val inCase: Int?, val errorCode: Int?)
    fun parse(payload: ByteArray): CaseInfo? {
        val m = ProtoReader(payload).message(3) ?: return null
        return CaseInfo(
            soc = if (m.has(1)) m.int(1) else null,
            chargeStatus = if (m.has(2)) m.int(2) else null,
            lidStatus = if (m.has(3)) m.int(3) else null,
            inCase = if (m.has(4)) m.int(4) else null,
            errorCode = if (m.has(5)) m.int(5) else null
        )
    }
}

/**
 * Layouts for services whose command flow is not fully wired yet. The parser
 * prints which top-level payload fields are present so debugging remains useful.
 */
object GenericDataPackage {
    data class Layout(val sid: Int, val fields: List<Pair<Int, String>>)
    val layouts: Map<Int, Layout> = mapOf(
        0x06 to Layout(0x06, listOf(3 to "ctrl", 4 to "fileList", 5 to "pageData", 6 to "aiSync", 7 to "statusNotify", 8 to "fileListReq", 9 to "fileSelect", 10 to "pageDataReq", 11 to "scrollSync", 12 to "commResp", 13 to "heartBeat", 14 to "loadDone", 15 to "modeSwitchReq")),
        0x0A to Layout(0x0A, listOf(3 to "ctrl", 4 to "result", 5 to "notify", 6 to "resp", 7 to "heartbeat")),
        0x0B to Layout(0x0B, listOf(3 to "ctrl", 4 to "prepNoteListRequest", 5 to "prepNoteList", 6 to "prepNoteSelect", 7 to "tagData", 8 to "transcribeData", 9 to "statusNotify", 10 to "commResp", 11 to "heartBeat", 12 to "tagTrackingData", 13 to "prepNotePacket", 14 to "interfaceSwitchReq", 15 to "interfaceSwitchRsp", 16 to "langSwitchReq", 17 to "langSwitchRsp", 18 to "endSessionReq")),
        0xC0 to Layout(0xC0, listOf(3 to "upgradeResp", 4 to "upgradeCmd")),
        0xC1 to Layout(0xC1, listOf(3 to "rawData", 4 to "upgradeData"))
    )
    fun parseLayout(sid: Int, payload: ByteArray): String {
        val layout = layouts[sid] ?: return "svc=0x${sid.toString(16)} ${payload.size}B"
        val r = ProtoReader(payload)
        val cmd = r.int(1) ?: 0
        val magic = r.int(2) ?: 0
        val present = layout.fields.filter { r.has(it.first) }.joinToString(",") { "${it.second}(f${it.first})" }
        return "cmd=$cmd magic=$magic [$present]"
    }
}
