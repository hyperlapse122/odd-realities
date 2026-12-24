package com.even.kotlin.ui.screens

import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.model.Side
import com.even.kotlin.protocol.AudioReportProto
import com.even.kotlin.protocol.EvenOta
import com.even.kotlin.protocol.R1DfuProto
import com.even.kotlin.protocol.TranslateProto
import com.even.kotlin.ui.components.ActionGrid
import com.even.kotlin.ui.components.ChoiceChips
import com.even.kotlin.ui.components.CodeBlock
import com.even.kotlin.ui.components.DividerLine
import com.even.kotlin.ui.components.InfoRow
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.PrimaryButton
import com.even.kotlin.ui.components.ScreenHeader
import com.even.kotlin.ui.components.SectionTitle
import com.even.kotlin.ui.components.SettingSlider
import com.even.kotlin.ui.components.SwitchRow
import com.even.kotlin.ui.theme.Amber
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.Sky
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary

private val SECTIONS = listOf(
    0 to "Translate", 1 to "Note", 2 to "Quicklist", 3 to "Teleprompt",
    4 to "Transcribe", 5 to "Conversate", 6 to "Navigation", 7 to "Terminal",
    8 to "Dashboard/Menu", 9 to "Image/HUB", 10 to "Health/Device", 11 to "Firmware"
)

@Composable
fun GlassAppsScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val apps = state.apps
    val g2Ready = state.g2.ready
    var section by rememberSaveable { mutableStateOf(0) }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "G2 Apps",
            subtitle = "Runs Even app-level features offline: Translate, Note, Quicklist, Teleprompt, Transcribe, Conversate, Navigation, Terminal, Dashboard, EvenHub, Health, and Firmware."
        )
        ChoiceChips(SECTIONS, section, enabled = true, onSelect = { section = it })
        if (!g2Ready) {
            Text("Commands only log until G2 is ready. Connect G2 in the Devices tab.", style = MaterialTheme.typography.bodySmall, color = Amber)
        }
        when (section) {
            0 -> TranslateSection(state, controller, g2Ready)
            1 -> NoteSection(state, controller, g2Ready)
            2 -> QuicklistSection(state, controller, g2Ready)
            3 -> TelepromptSection(state, controller, g2Ready)
            4 -> TranscribeSection(state, controller, g2Ready)
            5 -> ConversateSection(state, controller, g2Ready)
            6 -> NavigationSection(state, controller, g2Ready)
            7 -> TerminalSection(state, controller, g2Ready)
            8 -> DashboardMenuSection(state, controller, g2Ready)
            9 -> ImageHubSection(state, controller, g2Ready, context)
            10 -> HealthDeviceSection(state, controller, g2Ready)
            else -> FirmwareSection(state, controller)
        }
    }
}

@Composable
private fun TranslateSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val t = state.apps.translate
    var input by rememberSaveable { mutableStateOf("How is the weather today") }
    var pair by rememberSaveable { mutableStateOf(t.languagePair) }
    PanelCard(accent = Sky) {
        SectionTitle("Translate (Translate 0x05)", if (t.active) "Active" else "Idle")
        InfoRow("Glass connection", if (g2Ready) "Ready" else "Not connected", if (g2Ready) Mint else Amber)
        InfoRow("Session", t.status, if (t.active) Mint else TextMuted)
        InfoRow("Language pair", t.languagePair)
        InfoRow("Source", t.lastSrc ?: "-")
        InfoRow("Translation", t.lastDst ?: "-")
        t.lastError?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        ChoiceChips(
            options = listOf(0 to "en→ja", 1 to "en→zh", 2 to "en→en"),
            selected = when (pair) { "en-ja" -> 0; "en-zh" -> 1; else -> 2 },
            enabled = true,
            onSelect = {
                pair = when (it) { 0 -> "en-ja"; 1 -> "en-zh"; else -> "en-en" }
                controller.g2TranslateSetLanguagePair(pair)
            }
        )
        Spacer(Modifier.height(8.dp))
        ActionGrid(
            actions = listOf(
                "Start translation (OPEN)" to { controller.g2TranslateControl(TranslateProto.Ctrl.OPEN) },
                "Stop translation (CLOSE)" to { controller.g2TranslateControl(TranslateProto.Ctrl.CLOSE) },
                "Pause (PAUSE)" to { controller.g2TranslateControl(TranslateProto.Ctrl.PAUSE) },
                "Resume (RESUME)" to { controller.g2TranslateControl(TranslateProto.Ctrl.RESUME) },
                "Switch to mode 0" to { controller.g2TranslateModeSwitch(0) },
                "Switch to mode 1" to { controller.g2TranslateModeSwitch(1) }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(input, { input = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Source text (demo translation)") })
        Spacer(Modifier.height(6.dp))
        PrimaryButton("Send translation to glasses", Modifier.fillMaxWidth(), enabled = g2Ready) {
            controller.g2TranslateSendResult(input)
        }
        Text("Local in-app mock translation runs without an account or login. After OPEN, three mock sentences stream as result packets.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun NoteSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val n = state.apps.note
    var draft by rememberSaveable { mutableStateOf("") }
    PanelCard(accent = Mint) {
        SectionTitle("Note (Note 0x12)", if (n.active) "Active" else "Idle")
        InfoRow("Status", n.status)
        InfoRow("Selected note", n.selectedTitle ?: n.selectedNoteId ?: "-")
        InfoRow("Page", if (n.totalPages > 0) "${n.currentPage + 1}/${n.totalPages}" else "-")
        n.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        SectionTitle("Simulate glass request", "Server role")
        ActionGrid(
            actions = listOf(
                "Request list (162)" to { controller.g2NoteSimulateListRequest(0) },
                "First note detail (163)" to { controller.g2NoteSimulateDetailRequest(state.notes.firstOrNull()?.id ?: 1L) },
                "Request page 0 (164)" to { controller.g2NoteSimulatePageRequest(state.notes.firstOrNull()?.id ?: 1L, 0) },
                "Request page 1 (164)" to { controller.g2NoteSimulatePageRequest(state.notes.firstOrNull()?.id ?: 1L, 1) },
                "Close note (4)" to { controller.g2NoteClose() },
                "Refresh note (4)" to { controller.g2NoteRefresh() }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(8.dp))
        SectionTitle("Note list", "${state.notes.size} items")
        state.notes.take(5).forEach { note ->
            InfoRow("#${note.id} ${note.title}", note.body.replace('\n', ' ').take(36))
        }
        DividerLine()
        OutlinedTextField(draft, { draft = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Draft content (mock transcribe/save)") })
        Spacer(Modifier.height(6.dp))
        PrimaryButton("Save draft → refresh glass list", Modifier.fillMaxWidth(), enabled = g2Ready) {
            controller.g2NoteSimulateDraftSave(draft)
            draft = ""
        }
        if (n.currentText.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            CodeBlock("Current page\n${n.currentText}")
        }
        if (n.draft.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            CodeBlock("Draft\n${n.draft}")
        }
        Text("When the glass sends 162/163/164/167/168, the app responds with list, detail, page, and draft data. The simulation buttons here run the same paths.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun QuicklistSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val q = state.apps.quicklist
    var newItem by rememberSaveable { mutableStateOf("") }
    PanelCard(accent = Sky) {
        SectionTitle("Quicklist (0x0C)", if (q.active) "Active" else "Idle")
        InfoRow("Status", q.status)
        q.lastEvent?.let { InfoRow("Recent event", it) }
        q.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        state.quicklist.forEach { item ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("${if (item.done) "☑" else "☐"} ${item.text}", style = MaterialTheme.typography.bodyMedium, color = TextPrimary, modifier = Modifier.weight(1f))
                PrimaryButton("Toggle response", enabled = g2Ready) { controller.g2QuicklistToggle(item.id.toInt()) }
            }
        }
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(newItem, { newItem = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("New quicklist item") })
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "Sync all (MULT_ITEMS)" to { controller.g2QuicklistSync() },
                "Add item (ADD)" to {
                    if (newItem.isNotBlank()) { controller.g2QuicklistAdd(newItem); newItem = "" }
                },
                "Toggle item 1" to { state.quicklist.firstOrNull()?.let { controller.g2QuicklistToggle(it.id.toInt()) } },
                "Toggle item 2" to { state.quicklist.getOrNull(1)?.let { controller.g2QuicklistToggle(it.id.toInt()) } }
            ),
            enabled = g2Ready
        )
        Text("When the glass sends EVENT(UPDATE_DATA_UP/DOWN), the app toggles the item and replies with ITEM + commResp. When the glass foreground becomes 0x0C in SyncInfo, it sends a full sync automatically.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun TelepromptSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val tp = state.apps.teleprompt
    var title by rememberSaveable { mutableStateOf("Presentation script") }
    var text by rememberSaveable { mutableStateOf("Hello. This is Even Kotlin teleprompt.\nThis is the second line.\nThis is the third line.\nThis is the fourth line.\nThis is the fifth line.\nThis is the sixth line.") }
    PanelCard(accent = Mint) {
        SectionTitle("Teleprompt (0x06)", if (tp.active) (if (tp.playing) "Playing" else "Idle") else "Stopped")
        InfoRow("Status", tp.status)
        InfoRow("Title", tp.title.ifBlank { "-" })
        InfoRow("Page", if (tp.totalPages > 0) "${tp.page + 1}/${tp.totalPages}" else "-")
        tp.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        OutlinedTextField(title, { title = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("Script title") })
        Spacer(Modifier.height(6.dp))
        OutlinedTextField(text, { text = it }, modifier = Modifier.fillMaxWidth().height(110.dp), label = { Text("Script body (4-line pages)") })
        Spacer(Modifier.height(6.dp))
        PrimaryButton("Send file list + start selection", Modifier.fillMaxWidth(), enabled = g2Ready) {
            controller.g2TelepromptPresent(title, text)
        }
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "Respond to file list request" to { controller.g2TelepromptRequestFileList() },
                "Pause (2)" to { controller.g2TelepromptControl(2) },
                "Resume (3)" to { controller.g2TelepromptControl(3) },
                "Stop (4)" to { controller.g2TelepromptControl(4) },
                "Start (1)" to { controller.g2TelepromptControl(1) }
            ),
            enabled = g2Ready
        )
        InfoRow("File count", "${tp.files.size} items")
        Text("When the glass sends fileListReq → fileSelect → pageDataReq/scrollSync, the app handles page data, heartbeat (3s), and modeSwitch responses.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun TranscribeSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val tr = state.apps.transcribe
    PanelCard(accent = Sky) {
        SectionTitle("Transcribe (Transcribe 0x0A)", if (tr.active) "Receiving" else "Idle")
        InfoRow("Status", tr.status)
        InfoRow("Last event", tr.lastEvent ?: "-")
        tr.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        ActionGrid(
            actions = listOf(
                "Start + stream demo sentences" to { controller.g2TranscribeStart() },
                "Stop" to { controller.g2TranscribeStop() },
                "Pause" to { controller.g2TranscribeControl(2) },
                "Resume" to { controller.g2TranscribeControl(3) }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(8.dp))
        CodeBlock(if (tr.text.isBlank()) "No transcription results yet." else tr.text)
    }
}

@Composable
private fun ConversateSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val c = state.apps.conversate
    PanelCard(accent = Mint) {
        SectionTitle("Conversate (Conversate 0x0B)", if (c.active) (if (c.paused) "Paused" else "Active") else "Idle")
        InfoRow("Status", c.status)
        InfoRow("Mode", c.mode?.toString() ?: "-")
        c.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        ActionGrid(
            actions = listOf(
                "Start conversation + demo transcription" to { controller.g2ConversateStart() },
                "Pause" to { controller.g2ConversateControl(3) },
                "Resume" to { controller.g2ConversateControl(4) },
                "Send config (CONFIG)" to { controller.g2ConversateControl(5) },
                "Stop (CLOSE)" to { controller.g2ConversateControl(2) }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(8.dp))
        SectionTitle("Transcript", "${c.turns.size} turns")
        c.turns.takeLast(6).forEach { turn -> Text("${turn.speaker}: ${turn.text}", style = MaterialTheme.typography.bodyMedium, color = TextPrimary) }
        if (c.tags.isNotEmpty()) InfoRow("Tags", c.tags.takeLast(5).joinToString(", "))
        c.summary?.let { Spacer(Modifier.height(4.dp)); CodeBlock(it) }
        Text("When the glass sends prepNoteListRequest/prepNoteSelect/interfaceSwitchReq/langSwitchReq, the app returns demo note, language, and interface responses.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun NavigationSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val nav = state.apps.navigation
    var dest by rememberSaveable { mutableStateOf("Seoul Station") }
    var instruction by rememberSaveable { mutableStateOf("Go straight, then turn right") }
    PanelCard(accent = Sky) {
        SectionTitle("Navigation (0x08)", if (nav.active) "Navigating" else "Idle")
        InfoRow("Status", nav.status)
        InfoRow("Destination", nav.destination ?: "-")
        InfoRow("Instruction", nav.instruction ?: "-")
        InfoRow("Distance remaining", nav.distance ?: "-")
        InfoRow("Heading (compass)", nav.compass?.toString() ?: "-")
        nav.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        OutlinedTextField(dest, { dest = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("Destination") })
        Spacer(Modifier.height(6.dp))
        OutlinedTextField(instruction, { instruction = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("First instruction") })
        Spacer(Modifier.height(6.dp))
        PrimaryButton("Start navigation (send favorites, route, basic info)", Modifier.fillMaxWidth(), enabled = g2Ready) {
            controller.g2NavigationStart(dest, instruction, nav.transportMode ?: 1)
        }
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "Recalculate route (10)" to { controller.g2NavigationRecalc() },
                "Arrive (11)" to { controller.g2NavigationArrive() },
                "Transport 0" to { controller.g2NavigationSwitchTransport(0) },
                "Transport 1" to { controller.g2NavigationSwitchTransport(1) },
                "Transport 2" to { controller.g2NavigationSwitchTransport(2) },
                "Stop (12)" to { controller.g2NavigationStop() }
            ),
            enabled = g2Ready
        )
        Text("Sends heartbeat + basicInfo + compass every 2 seconds and sends arrive after 6 ticks. Uses a fixed in-app route instead of real road data.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun TerminalSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val term = state.apps.terminal
    var prompt by rememberSaveable { mutableStateOf("Show me today's schedule") }
    PanelCard(accent = Mint) {
        SectionTitle("Terminal (0x30)", if (term.open) "Open" else "Closed")
        InfoRow("Status", term.status)
        InfoRow("Session", term.sessionId ?: "-")
        InfoRow("Agents", term.agents.joinToString().ifBlank { "-" })
        term.error?.let { InfoRow("Error", it, Amber) }
        DividerLine()
        ActionGrid(
            actions = listOf(
                "Open terminal (OPEN context)" to { controller.g2TerminalOpenDemo() },
                "Close interactive" to { controller.g2TerminalClose() }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(6.dp))
        OutlinedTextField(prompt, { prompt = it }, modifier = Modifier.fillMaxWidth(), label = { Text("Question (demo agent)") })
        Spacer(Modifier.height(6.dp))
        PrimaryButton("Send question (ASR_RESULT + status + content upsert)", Modifier.fillMaxWidth(), enabled = g2Ready) {
            controller.g2TerminalAsk(prompt)
        }
        Spacer(Modifier.height(8.dp))
        SectionTitle("Conversation log", "${term.lines.size} items")
        term.lines.takeLast(10).forEach { line ->
            Text("[${line.kind}] ${line.text}", style = MaterialTheme.typography.bodySmall, color = if (line.kind == "user") Sky else TextPrimary)
            Spacer(Modifier.height(2.dp))
        }
        Text("When the glass sends TERMINAL_START_REQUEST/newSessionRequest/sessionSwitchRequest/queryReply/agentInterrupt, the app responds with OPEN context, session list, and content streams.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun DashboardMenuSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val dash = state.apps.dashboard
    val menu = state.apps.menu
    val sync = state.apps.syncInfo
    var lang by rememberSaveable { mutableStateOf(sync.languageIndex ?: 0) }
    var autoClose by rememberSaveable { mutableStateOf(sync.dashboardAutoClose ?: 0) }
    PanelCard(accent = Sky) {
        SectionTitle("Dashboard (0x01) & Menu (0x03)")
        InfoRow("Dashboard", dash.status)
        InfoRow("Glass state", dash.deviceState ?: "-")
        InfoRow("Last sync", dash.lastSync ?: "-")
        InfoRow("Menu", menu.status)
        InfoRow("Menu response", menu.lastResp?.toString() ?: "-")
        InfoRow("SyncInfo bg/fg", "${sync.backgroundAppId ?: "-"} / ${sync.foregroundAppId ?: "-"}")
        DividerLine()
        ActionGrid(
            actions = listOf(
                "Send weather & schedule" to { controller.g2PushDashboardDemo() },
                "Send health snapshot" to { controller.g2PushHealthSnapshot() },
                "Resend menu info" to { controller.g2PushMenuInfo() },
                "Request SyncInfo" to { controller.g2RequestSyncInfo() },
                "Module language 0" to { lang = 0; controller.g2SetLanguageIndex(0) },
                "Module language 1" to { lang = 1; controller.g2SetLanguageIndex(1) },
                "Auto-close 0" to { autoClose = 0; controller.g2SetDashboardAutoClose(0) },
                "Auto-close 1" to { autoClose = 1; controller.g2SetDashboardAutoClose(1) }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "Onboarding START_UP(1)" to { controller.g2SendOnboarding(1) },
                "Onboarding TOUCH(2)/access menu(5)" to { controller.g2SendOnboarding(2, 5) },
                "Onboarding HEAD_UP(3)" to { controller.g2SendOnboarding(3) },
                "Onboarding FINISH(4)" to { controller.g2SendOnboarding(4) }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(6.dp))
        SectionTitle("Dashboard widgets")
        dash.widgets.forEach { w ->
            InfoRow(w.title, w.lines.joinToString(" · "))
        }
        menu.items.take(5).forEach { item -> InfoRow("Menu #${item.appId} ${item.name}", "type=${item.itemType} icon=${item.iconNum}") }
        InfoRow("Onboarding", state.apps.onboarding.status)
        DividerLine()
        SectionTitle("DashboardExt widget editing / layout upload (0x1F)", dash.extUploadStatus ?: "Idle")
        InfoRow("File info request", dash.extInfoStatus ?: "-")
        InfoRow("Glass file exists", when (dash.extFileExists) { true -> "Present"; false -> "Absent"; null -> "-" })
        InfoRow("Version / SHA-256", "${dash.extVersion ?: "-"} / ${dash.extHash?.take(24) ?: "-"}")
        InfoRow("Last file", if (dash.extLastFileSize > 0) "${dash.extLastFileSize}B · ${dash.extFragments} fragments (4094B)" else "-")
        InfoRow("Upload session/progress", "${dash.extSessionId ?: "-"} · ${dash.extUploadProgress}%")
        if (dash.extLastFileSize > 0) {
            LinearProgressIndicator(progress = { dash.extUploadProgress.coerceIn(0, 100) / 100f }, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(6.dp))
        }
        ChoiceChips(
            options = listOf(
                com.even.kotlin.protocol.DashboardExtLayout.POS_LEFT to "Watchface LEFT",
                com.even.kotlin.protocol.DashboardExtLayout.POS_CENTER to "CENTER",
                com.even.kotlin.protocol.DashboardExtLayout.POS_RIGHT to "RIGHT"
            ),
            selected = dash.extPos,
            enabled = true,
            onSelect = { controller.g2DashboardExtSetPos(it) }
        )
        Spacer(Modifier.height(4.dp))
        Text("Widget order/composition (tap to include or exclude)", style = MaterialTheme.typography.labelMedium, color = TextMuted)
        val allWidgets = listOf(
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_NEWS,
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_STOCK,
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_SCHEDULE,
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_HEALTH,
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_QUICKLIST,
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_NOTE,
            com.even.kotlin.protocol.DashboardExtLayout.WIDGET_USER_EXT
        )
        ActionGrid(
            actions = allWidgets.map { seq ->
                val on = seq in dash.extWidgets
                ("${if (on) "✔" else "＋"} ${com.even.kotlin.protocol.DashboardExtLayout.widgetName(seq)}") to {
                    controller.g2DashboardExtToggleWidget(seq)
                }
            },
            enabled = true
        )
        InfoRow("Current order", dash.extWidgets.joinToString(" → ") { com.even.kotlin.protocol.DashboardExtLayout.widgetName(it) }.ifEmpty { "-" })
        if (dash.extWidgets.isNotEmpty()) {
            var moveSeq by rememberSaveable { mutableStateOf(dash.extWidgets.first()) }
            if (moveSeq !in dash.extWidgets) moveSeq = dash.extWidgets.first()
            ChoiceChips(
                options = dash.extWidgets.map { it to com.even.kotlin.protocol.DashboardExtLayout.widgetName(it) },
                selected = moveSeq,
                enabled = true,
                onSelect = { seq -> moveSeq = seq }
            )
            Spacer(Modifier.height(4.dp))
            ActionGrid(
                actions = listOf(
                    "◀ Move ${com.even.kotlin.protocol.DashboardExtLayout.widgetName(moveSeq)} forward" to {
                        controller.g2DashboardExtMoveWidget(moveSeq, forward = true)
                    },
                    "Move ${com.even.kotlin.protocol.DashboardExtLayout.widgetName(moveSeq)} backward ▶" to {
                        controller.g2DashboardExtMoveWidget(moveSeq, forward = false)
                    }
                ),
                enabled = true
            )
        }
        DividerLine()
        var ueName by rememberSaveable { mutableStateOf(dash.extUserExtName) }
        var ueIndex by rememberSaveable { mutableStateOf(dash.extUserExtIndex.toString()) }
        var ueMini by rememberSaveable { mutableStateOf(dash.extMini) }
        var ueX by rememberSaveable { mutableStateOf(dash.extLayoutX.toString()) }
        var ueY by rememberSaveable { mutableStateOf(dash.extLayoutY.toString()) }
        var ueH by rememberSaveable { mutableStateOf(dash.extLayoutHeight.toString()) }
        var ueL by rememberSaveable { mutableStateOf(dash.extLayoutLength.toString()) }
        LaunchedEffect(dash.extUserExtName, dash.extUserExtIndex, dash.extMini, dash.extLayoutX, dash.extLayoutY, dash.extLayoutHeight, dash.extLayoutLength) {
            ueName = dash.extUserExtName
            ueIndex = dash.extUserExtIndex.toString()
            ueMini = dash.extMini
            ueX = dash.extLayoutX.toString()
            ueY = dash.extLayoutY.toString()
            ueH = dash.extLayoutHeight.toString()
            ueL = dash.extLayoutLength.toString()
        }
        fun applyUserExt() {
            controller.g2DashboardExtSetUserExt(
                ueName, ueIndex.toIntOrNull() ?: 0, ueMini,
                ueX.toIntOrNull() ?: 0, ueY.toIntOrNull() ?: 0,
                ueH.toIntOrNull() ?: 32, ueL.toIntOrNull() ?: 144
            )
        }
        SectionTitle("User widget (userExtCfg)", if (ueMini) "mini widget" else "expand widget")
        OutlinedTextField(ueName, { ueName = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("userExtObjName") })
        Spacer(Modifier.height(4.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(ueIndex, { ueIndex = it.filter { c -> c.isDigit() } }, modifier = Modifier.weight(1f), singleLine = true, label = { Text("Position index") })
            OutlinedTextField(ueX, { ueX = it.filter { c -> c.isDigit() || c == '-' } }, modifier = Modifier.weight(1f), singleLine = true, label = { Text("layoutX") })
            OutlinedTextField(ueY, { ueY = it.filter { c -> c.isDigit() || c == '-' } }, modifier = Modifier.weight(1f), singleLine = true, label = { Text("layoutY") })
        }
        Spacer(Modifier.height(4.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(ueH, { ueH = it.filter { c -> c.isDigit() } }, modifier = Modifier.weight(1f), singleLine = true, label = { Text("layoutHeight") })
            OutlinedTextField(ueL, { ueL = it.filter { c -> c.isDigit() } }, modifier = Modifier.weight(1f), singleLine = true, label = { Text("layoutLength") })
        }
        ActionGrid(
            actions = listOf(
                (if (ueMini) "Switch mini → expand" else "Switch expand → mini") to {
                    ueMini = !ueMini; applyUserExt()
                }
            ),
            enabled = true
        )
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "Request PB file info (cmd 0)" to { controller.g2RequestDashboardExtInfo() },
                "Preview layout / generate file" to {
                    applyUserExt()
                    controller.g2PreviewDashboardExtLayout()
                },
                "Upload widget layout" to {
                    applyUserExt()
                    controller.g2UploadDashboardExtLayout()
                }
            ),
            enabled = true
        )
        Text(
            "Flow: APP_REQUEST_PB_FILE_INFO(0) → OS_RESPONSE_PB_FILE_INFO(1, version/hash comparison) → APP_REQUEST_UPGRADE(2) → " +
                "OS_RESPONSE_UPGRADE_CMD(3) → OS_NOTIFY_PB_FILE_TRANSMIT_START(4) → APP_SEND_PB_FILE_DATA(5, 4094B fragments) → " +
                "OS_RECEIVE_PB_FILE_DATA(6, per-fragment OsStatus) → OS_NOITFY_PB_FILE_UPDATE_SUCCESS(7). The file is DashboardExtLayoutConfigureFile " +
                "(version/hash/pos/widgetCount/widgetSeq/watchfaceLayout/userExtCfg) protobuf and includes SHA-256 as pbFileHashCode.",
            style = MaterialTheme.typography.bodySmall, color = TextMuted
        )
    }
}

@Composable
private fun ActionButtonRow(action: Pair<String, () -> Unit>, enabled: Boolean) {
    ActionGrid(listOf(action), enabled = enabled)
}

@Composable
private fun ImageHubSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean, context: android.content.Context) {
    val hub = state.apps.evenHub
    var imuFreq by rememberSaveable { mutableStateOf(200) }
    var menuTitle by rememberSaveable { mutableStateOf("Even Menu") }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            try {
                val bmp = context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
                if (bmp != null) controller.g2EvenHubShowBitmap(bmp, "Selected image")
            } catch (_: Exception) {
            }
        }
    }
    PanelCard(accent = Mint) {
        SectionTitle("EvenHub Image · IMU · Menu (0xE0)", if (state.g2.pageOpen) "Page open" else "Idle")
        InfoRow("Image status", hub.imageStatus)
        InfoRow("Tiles/frames/bytes", "${hub.imageTiles} / ${hub.imageFragments} / ${hub.imageBytes}B")
        InfoRow("Last ACK", "field=${hub.lastAckField ?: "-"} code=${hub.lastAckCode ?: "-"}")
        InfoRow("IMU", if (hub.imuEnabled) "On" else "Off", if (hub.imuEnabled) Mint else TextMuted)
        InfoRow("IMU latest", hub.lastImu ?: "-")
        InfoRow("IMU timestamp", hub.lastImuAt ?: "-")
        InfoRow("Native menu", if (hub.menuOpen) (hub.menuTitle ?: "Open") else "Closed")
        InfoRow("Menu items", hub.menuItems.joinToString().ifBlank { "-" })
        DividerLine()
        ActionGrid(
            actions = listOf(
                "Show sample image" to { controller.g2EvenHubShowSampleImage() },
                "Choose image (gallery)" to { picker.launch("image/*") },
                "REBUILD current image" to { controller.g2EvenHubRebuildImage() },
                "Close EvenHub page" to { controller.g2EvenHubClose() },
                "Enable IMU" to { controller.g2EvenHubSetImu(true, imuFreq) },
                "Disable IMU" to { controller.g2EvenHubSetImu(false, imuFreq) },
                "Generate menu page" to { controller.g2EvenHubShowMenu(menuTitle, listOf("Translate", "Note", "Quicklist", "Even AI")) },
                "EvenHub text page" to { controller.g2EvenHubShow("Even Kotlin", "EvenHub check\nNative images, menus, and IMU are available.") }
            ),
            enabled = g2Ready
        )
        Spacer(Modifier.height(6.dp))
        SettingSlider("IMU report interval", imuFreq, 100..1000, enabled = true, valueSuffix = "ms", onCommit = { imuFreq = it })
        OutlinedTextField(menuTitle, { menuTitle = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("Menu title") })
        Text("Streams 4bpp BMP (118B header + 16-level palette, 288x128 tiles 2x2, 4096B fragments) with Cmd=3, and handles Cmd=7 REBUILD, Cmd=19 IMU, and Cmd=17/18/22/23 menus.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}

@Composable
private fun HealthDeviceSection(state: EvenUiState, controller: EvenBleController, g2Ready: Boolean) {
    val health = state.apps.health
    val r1 = state.r1
    val fs = state.apps.fileService
    val audio = state.apps.audioReport
    val case = state.apps.glassesCase
    PanelCard(accent = Sky) {
        SectionTitle("Health (G2 0x0E / R1)", if (r1.ready) "R1 connected" else "G2 Health")
        InfoRow("Last update", health.lastUpdated ?: "-")
        health.single?.let { InfoRow("Single ${it.label}", "${it.value} / goal ${it.goal ?: "-"}") }
        health.multi.forEach { m -> InfoRow(m.label, "${m.value} (avg ${m.avgValue ?: "-"})") }
        health.highlight?.let { InfoRow("Highlight", it) }
        health.sleepGrade?.let { InfoRow("Sleep grade", it) }
        health.sleepSegments.forEach { s -> InfoRow(s.label, "${s.durationSec}s") }
        DividerLine()
        SectionTitle("R1 Ring", r1.endpoint.stage)
        InfoRow("R1 status", r1.lastSummary ?: r1.endpoint.stage)
        InfoRow("Battery", "${r1.battery ?: "-"}% ${if (r1.charging == true) "(charging)" else ""}")
        InfoRow("HR/SpO2/HRV", "${r1.hr ?: "-"} / ${r1.spo2 ?: "-"} / ${r1.hrv ?: "-"}")
        InfoRow("Temp/steps", (r1.temp?.let { String.format(java.util.Locale.US, "%.2f°C", it / 100.0) } ?: "-") + " / ${r1.steps ?: "-"}")
        InfoRow("Active/total calories", "${r1.actKcal ?: "-"} / ${r1.allKcal ?: "-"}")
        InfoRow("Sleep", "${r1.sleepGrade ?: "-"} (awake ${r1.sleepAwakeSec ?: "-"}s / asleep ${r1.sleepAsleepSec ?: "-"}s)")
        InfoRow("config1", r1.config1?.take(28) ?: "-")
        InfoRow("config2", r1.config2?.take(28) ?: "-")
        InfoRow("G2 relay event", "${r1.lastEvent ?: "-"} / ${r1.lastEventParam ?: "-"}")
        InfoRow("SMP/offline auth", if (r1.pairAuthSent) "pairAuth sent (no server needed)" else "Idle", if (r1.pairAuthSent) Mint else Amber)
        ActionGrid(
            actions = listOf(
                "Send health snapshot (G2)" to { controller.g2PushHealthSnapshot() },
                "R1 time sync" to { controller.ringTimeSync() },
                "Read R1 config" to { controller.ringReadConfig() },
                "Start R1 HRV" to { controller.ringStartHrv() },
                "R1 offline algorithm key" to { controller.ringSendOfflineAlgoKey() },
                "Resend G2 ring binding" to { controller.g2RetryRingBind() }
            ),
            enabled = r1.ready || g2Ready
        )
        DividerLine()
        SectionTitle("R1 health time series (sleep/sport/skin temp/SpO2/HRV)", r1.healthSyncStatus ?: "Idle")
        val latestNight = r1.sleepNights.lastOrNull()
        val latestSport = r1.sportSessions.lastOrNull()
        InfoRow(
            "Sleep (latest)",
            latestNight?.let {
                "${it.date} · score ${it.score} · total ${it.totalMin}min (deep ${it.deepMin}/rem ${it.remMin}/light ${it.lightMin}/wake ${it.wakeMin}) · HR ${it.hrAvg} · HRV ${it.hrvAvg} · skin temp ${String.format(java.util.Locale.US, "%.1f", it.tempAvg)}°C"
            } ?: "-"
        )
        InfoRow(
            "Vital signs (ready to use)",
            "HR ${r1.hr ?: "-"} bpm · HRV ${r1.hrv ?: "-"} ms · SpO2 ${r1.spo2 ?: "-"}% · " +
                "skin temp ${r1.temp?.let { String.format(java.util.Locale.US, "%.2f°C", it / 100.0) } ?: "-"} · steps ${r1.steps ?: "-"}"
        )
        InfoRow(
            "Sport (latest)",
            latestSport?.let { "${it.startedAt} ${it.type} · ${it.durationSec}s · ${it.distanceM}m · ${it.calories}kcal · avg HR ${it.avgHr}" } ?: "-"
        )
        InfoRow(
            "Data source",
            if (r1.healthFrames.isNotEmpty()) "Local built-in instant data + R1 RAW ${r1.healthFrames.size} merged (no GoMore API)"
            else "Local built-in instant data (no GoMore API)"
        )
        InfoRow("Ready-to-use data JSON", r1.goMoreReadyExportPath ?: "Not exported (generate file with button)")
        ActionGrid(
            actions = listOf(
                "Export health data JSON (ready)" to { controller.goMoreReadyExport() },
                "Request daily data (cmd5/6/3)" to { controller.r1HealthRequestDaily() },
                "Analyze local RAW (no API)" to { controller.r1HealthAnalyzeRaw() },
                "Start heart rate test" to { controller.r1HealthHeartRateTest() },
                "Stop heart rate test" to { controller.r1HealthHeartRateStop() },
                "SpO2 test" to { controller.r1HealthSpo2Test() },
                "HRV test" to { controller.r1HealthHrvTest() },
                "Vivo test" to { controller.r1HealthVivoTest() },
                "Force wake from sleep" to { controller.r1HealthForceAwakeSleep() },
                "Start sport" to { controller.r1HealthSportStart() },
                "Stop sport" to { controller.r1HealthSportStop() }
            ),
            enabled = true
        )
        if (r1.sleepNights.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text("Sleep records (${r1.sleepNights.size} nights)", style = MaterialTheme.typography.labelMedium, color = TextMuted)
            r1.sleepNights.takeLast(4).reversed().forEach { n ->
                InfoRow(n.date, "score ${n.score} · total ${n.totalMin}min (deep ${n.deepMin}/rem ${n.remMin}/light ${n.lightMin}/wake ${n.wakeMin}) · HR ${n.hrAvg} · HRV ${n.hrvAvg} · skin temp ${String.format(java.util.Locale.US, "%.1f", n.tempAvg)}°C")
            }
        }
        if (r1.sportSessions.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text("Sport sessions", style = MaterialTheme.typography.labelMedium, color = TextMuted)
            r1.sportSessions.forEach { s ->
                InfoRow("${s.startedAt} ${s.type} (${s.state})", "${s.durationSec}s · ${s.distanceM}m · ${s.calories}kcal · avg HR ${s.avgHr}")
            }
        }
        if (r1.hrSeries.isNotEmpty() || r1.hrvSeries.isNotEmpty() || r1.spo2Series.isNotEmpty() || r1.skinTempSeries.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text("Time series summary", style = MaterialTheme.typography.labelMedium, color = TextMuted)
            fun clippedSeries(points: List<com.even.kotlin.model.R1SeriesPointUi>, fmt: (Double) -> String): String {
                val joined = points.joinToString(" ") { fmt(it.value) }
                return if (joined.length > 120) joined.take(117) + "…" else joined
            }
            InfoRow("Heart rate (${r1.hrSeries.size}pt)", clippedSeries(r1.hrSeries) { it.toInt().toString() } + " bpm")
            InfoRow("HRV", clippedSeries(r1.hrvSeries) { it.toInt().toString() } + " ms")
            InfoRow("SpO2", clippedSeries(r1.spo2Series) { String.format(java.util.Locale.US, "%.1f", it) } + " %")
            InfoRow("Skin temp", clippedSeries(r1.skinTempSeries) { String.format(java.util.Locale.US, "%.1f", it) } + " °C")
        }
        if (r1.healthFrames.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Text("Stored RAW v2 health frames (${r1.healthFrames.size})", style = MaterialTheme.typography.labelMedium, color = TextMuted)
            r1.healthFrames.takeLast(5).reversed().forEach { f ->
                InfoRow(
                    "${f.time} ${f.metric} [m${f.moduleWire}/c${f.cmdWire}/s${f.subWire} st=0x${f.status.toString(16)}]",
                    "${f.summary}\n${f.hex}"
                )
            }
        }
        DividerLine()
        SectionTitle("GoMore local built-in (no API/server)", r1.goMoreState ?: "Idle")
        InfoRow("Local activation", if (r1.goMoreLocalActive) "R1 ack confirmed (locally active)" else if (r1.goMorePkeyPreview != null) "Local pkey ready — waiting for R1 ack/unconfirmed" else "Ready — sends R1 setAlgoKey on activation", if (r1.goMoreLocalActive) Mint else Amber)
        InfoRow("Data mode", "Uses in-app built-in data instantly + merges R1 RAW (GoMore API not used)")
        InfoRow("Ring UUID/seed", r1.goMoreUuid ?: r1.serial ?: "offline-r1")
        InfoRow("getAlgoKeyStatus", r1.goMoreKeyStatus?.let { "status=$it" } ?: "-")
        InfoRow("pkey applied", when (r1.goMorePkeyApplied) { true -> "ack confirmed"; false -> "failed"; null -> "Idle" }, if (r1.goMorePkeyApplied == true) Mint else Amber)
        InfoRow("pkey preview", r1.goMorePkeyPreview ?: "-")
        InfoRow("pkey source", r1.goMorePkeySource ?: (if (r1.goMoreLocalActive) "Local built-in pkey (no GoMore API)" else "-"))
        InfoRow("RAW storage", "${r1.goMoreRawCount} frames (internal go_more_raw.tsv)")
        InfoRow("RAW export path", r1.goMoreRawExportPath ?: "-")
        InfoRow("Ready-to-use data JSON", r1.goMoreReadyExportPath ?: "-")
        InfoRow("Last updated", r1.goMoreLastUpdated ?: "-")
        InfoRow("Health data refresh", r1.goMoreHealthRefresh ?: "-")
        var manualPkey by rememberSaveable { mutableStateOf("") }
        OutlinedTextField(
            manualPkey, { manualPkey = it },
            modifier = Modifier.fillMaxWidth(), singleLine = true,
            label = { Text("Manual pkey (64 ASCII chars, debug)") },
            supportingText = { Text("${manualPkey.trim().length}/64 chars") }
        )
        Spacer(Modifier.height(4.dp))
        ActionGrid(
            actions = listOf(
                "Activate local GoMore (no API)" to { controller.ringActivateGoMoreLocal() },
                "Query key status (sub 11)" to { controller.ringRequestGoMoreStatus() },
                "Analyze/refresh local RAW" to { controller.r1HealthAnalyzeRaw() },
                "Export RAW" to { controller.goMoreRawExport() },
                "Clear RAW" to { controller.goMoreRawClear() },
                "Send manual pkey" to { controller.ringSetGoMorePkey(manualPkey) }
            ),
            enabled = true
        )
        Text(
            "Runs without the GoMore server, Even account, or internet. At app startup, the built-in local engine instantly generates and displays sleep, heart rate, HRV, SpO2, skin temperature, " +
                "step, and sport data. Raw v2 health/sport frames from R1 are stored and analyzed in a local file with full hex. " +
                "When R1 connects, if getAlgoKeyStatus returns status=1, the app generates a 64-character local pkey and sends it via " +
                "setAlgoKey(sub wire 12, [String.length]+UTF-8, SET 0x02). The firmware validates the 64B length and checksum " +
                "(whether it verifies an official server signature is unconfirmed). Even if activation is rejected, RAW collection and local data remain available.",
            style = MaterialTheme.typography.bodySmall, color = TextMuted
        )
        DividerLine()
        SectionTitle("Audio report (0x13)", audio.status)
        ActionGrid(
            actions = listOf(
                "Start recording (START)" to { controller.g2AudioReportStart("Recording Even feedback.") },
                "Stop recording (STOP)" to { controller.g2AudioReportStop() },
                "Simulate result notification (completed)" to { controller.g2SimulateAudioReportEnd(AudioReportProto.Result.COMPLETED) },
                "Simulate result notification (canceled)" to { controller.g2SimulateAudioReportEnd(AudioReportProto.Result.CANCELED) }
            ),
            enabled = g2Ready
        )
        DividerLine()
        SectionTitle("Glasses case (0x81)", case.lastAt ?: "No data received")
        InfoRow("SOC/charge/lid/case", "${case.soc ?: "-"} / ${case.chargeStatus ?: "-"} / ${case.lidStatus ?: "-"} / ${case.inCase ?: "-"}")
        DividerLine()
        SectionTitle("File service (0xC4/0xC5/0xC6)", fs.status)
        InfoRow("Recent file", "${fs.lastFileName ?: "-"} (${fs.lastSize ?: 0}B)")
        InfoRow("Whitelist CRC", fs.whitelistCrc?.let { "0x${Integer.toHexString(it)}" } ?: "-")
        InfoRow("Whitelist status", "${fs.whitelistStatus ?: "-"} / disabled=${fs.whitelistDisabled}")
        fs.lastError?.let { InfoRow("Error", it, Amber) }
        ActionGrid(
            actions = listOf(
                "Resend notification settings/whitelist" to { controller.g2PushNotificationSettings(true) },
                "Toggle whitelist disabled" to { controller.g2SetWhitelistDisabled(!fs.whitelistDisabled) }
            ),
            enabled = g2Ready
        )
    }
}

@Composable
private fun FirmwareSection(state: EvenUiState, controller: EvenBleController) {
    val ota = state.apps.ota
    var g2Addr by rememberSaveable { mutableStateOf(state.g2.endpoint.address ?: state.devices.firstOrNull { it.family == com.even.kotlin.model.DeviceFamily.G2 }?.address ?: "") }
    var r1Addr by rememberSaveable { mutableStateOf(state.r1.endpoint.address ?: state.devices.firstOrNull { it.family == com.even.kotlin.model.DeviceFamily.R1 }?.address ?: "") }
    PanelCard(accent = Amber) {
        SectionTitle("Firmware update (latest official build built in)", ota.status)
        InfoRow("G2 latest", "${EvenOta.VERSION} · EVENOTA 6 components · 4.59MB")
        InfoRow("G2 SHA-256", EvenOta.BUNDLE_SHA256.take(24) + "…")
        InfoRow("R1 latest", "${R1DfuProto.VERSION} · Nordic Secure DFU · 619KB")
        InfoRow("R1 SHA-256", R1DfuProto.ARCHIVE_SHA256.take(24) + "…")
        DividerLine()
        InfoRow("Target/version", "${ota.target ?: "-"} ${ota.version ?: ""}")
        InfoRow("Status", ota.status, when {
            ota.lastError != null -> Amber
            ota.progress >= 100 -> Mint
            else -> TextPrimary
        })
        ota.lastError?.let { InfoRow("Error", it, Amber) }
        Spacer(Modifier.height(6.dp))
        LinearProgressIndicator(progress = { (ota.progress.coerceIn(0, 100)) / 100f }, modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(g2Addr, { g2Addr = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("G2 device MAC address (left/right separately)") })
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "G2 left OTA (2.5.0.14)" to { controller.g2FirmwareUpdateLatest(Side.LEFT, g2Addr) },
                "G2 right OTA (2.5.0.14)" to { controller.g2FirmwareUpdateLatest(Side.RIGHT, g2Addr) }
            )
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(r1Addr, { r1Addr = it }, modifier = Modifier.fillMaxWidth(), singleLine = true, label = { Text("R1 ring MAC address") })
        Spacer(Modifier.height(6.dp))
        ActionGrid(
            actions = listOf(
                "R1 DFU (2.5.0.0005)" to { controller.r1FirmwareUpdateLatest(r1Addr) },
                "Reset state" to { controller.clearOtaState() }
            )
        )
        Spacer(Modifier.height(6.dp))
        Text("G2 OTA: DATA 1001/0001/0002 + heartbeat 5401, MTU≥243, 4KiB block ACK, 128B component header, BEGIN→FILE_CHECK→BLOCK→END. R1 DFU: FE59 control/packet, buttonless 8EC90003, 20B packets, PRN 12, sends vendor application.dat as-is. This has not been verified on real hardware, so check the status log.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
    }
}
