package com.even.kotlin.ui.screens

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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.ui.components.ActionGrid
import com.even.kotlin.ui.components.ChoiceChips
import com.even.kotlin.ui.components.CodeBlock
import com.even.kotlin.ui.components.DividerLine
import com.even.kotlin.ui.components.InfoRow
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.Pill
import com.even.kotlin.ui.components.PrimaryButton
import com.even.kotlin.ui.components.ScreenHeader
import com.even.kotlin.ui.components.SectionTitle
import com.even.kotlin.ui.components.StatusDot
import com.even.kotlin.ui.theme.Amber
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.Sky
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary

@Composable
fun AiScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    val g2 = state.g2
    val g2Ready = g2.ready
    var question by rememberSaveable { mutableStateOf("How is the weather today?") }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Even AI",
            subtitle = "Provides Hey Even invocation, glasses microphone (LC3) stream access, and mock AI replies."
        )

        if (!g2Ready) {
            PanelCard(accent = Amber) {
                Text("Even G2 is not ready", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Connect G2 in the Devices tab to use Even AI control (0x07), AudioCtrCmd (0xE0), and the left-lens microphone stream.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextMuted
                )
            }
        }

        PanelCard(accent = Mint) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                StatusDot(if (g2.evenAiActive) Mint else TextMuted)
                Spacer(Modifier.width(8.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text("Session status", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                    Text(g2.evenAiStatus, style = MaterialTheme.typography.bodySmall, color = TextMuted)
                }
                Pill(
                    if (g2.evenAiActive) "Active" else "Idle",
                    if (g2.evenAiActive) Mint else TextMuted
                )
            }
            DividerLine()
            InfoRow("Voice wake (\"Hey Even\")", if (g2.evenAiVoiceEnabled) "On (voiceSwitch=1)" else "Off", if (g2.evenAiVoiceEnabled) Mint else Amber)
            InfoRow("Trigger path", g2.evenAiTrigger ?: "-")
            InfoRow("Last event", g2.evenAiLastEvent ?: "-")
            if (g2.evenAiError != null) InfoRow("Error", g2.evenAiError, Amber)
            DividerLine()
            ActionGrid(
                actions = listOf(
                    "Invoke Hey Even (mock)" to { controller.g2EvenAiSimulateHeyEven() },
                    "End session (EVEN_AI_EXIT)" to { controller.g2EvenAiExit() },
                    (if (g2.evenAiVoiceEnabled) "Disable wake word" else "Enable wake word") to {
                        controller.g2EvenAiSetVoiceWake(!g2.evenAiVoiceEnabled)
                    },
                    "Send SCROLL event" to { controller.g2EvenAiSendEvent(1) }
                ),
                enabled = g2Ready
            )
            Spacer(Modifier.height(8.dp))
            Text(
                "On real hardware, when the glasses send EVEN_AI_WAKE_UP(CTRL) via \"Hey Even\" or a long press, the app " +
                    "enables EvenAI CONFIG (wake word) and AudioCtrCmd (mic stream), and exchanges VAD/EVENT/HEARTBEAT. " +
                    "In this build, AI replies are sent as mock replies inside the app via REPLY_INFO packets instead of a server.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }

        PanelCard(accent = Sky) {
            SectionTitle("Even AI agents (2.5.0.14)", g2.evenAiCurrentAgent ?: "No selection")
            Text("When firmware requests it, the app sends the agent menu and responds to switch requests. Names are values sent by the app and are not embedded in the firmware.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            Spacer(Modifier.height(6.dp))
            if (g2.evenAiAgents.isEmpty()) {
                ActionGrid(
                    actions = listOf("Send demo agent menu" to { controller.g2EvenAiSendAgentMenu() }),
                    enabled = g2Ready
                )
            } else {
                ChoiceChips(
                    options = g2.evenAiAgents.mapIndexed { idx, name -> (idx + 1) to name },
                    selected = g2.evenAiAgents.indexOf(g2.evenAiCurrentAgent) + 1,
                    enabled = g2Ready,
                    onSelect = { id -> controller.g2EvenAiSelectAgent(id, g2.evenAiAgents.getOrNull(id - 1) ?: "Agent $id") }
                )
            }
            Spacer(Modifier.height(6.dp))
            ActionGrid(
                actions = listOf(
                    "Resend agent menu" to { controller.g2EvenAiSendAgentMenu() },
                    "Send home screen (HOME)" to { controller.g2EvenAiHome() }
                ),
                enabled = g2Ready
            )
        }

        PanelCard(accent = Amber) {
            val sel = g2.evenAiSelectedSkill
            SectionTitle("Skill UI (SKILL 0x06 / field 8)", sel?.let { "${it.skillName} #${it.instanceId}" } ?: "None received")
            Text("When Even AI invokes a skill (brightness, translate, notes, calendar, quick list, etc.), the glasses exchange UI models (actionUi/itemListUi/valueUi/featureUi) via SKILL packets and confirm selections with ACTION_CONFIRM/TIMEOUT/CANCEL events.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            if (sel != null) {
                DividerLine()
                InfoRow("Skill", "${sel.skillName} (id=${sel.skillId}) · ${if (sel.active) "Active" else "Ended"} / end=${sel.fTextEnd}", if (sel.active) Mint else TextMuted)
                if (sel.text.isNotEmpty()) InfoRow("Prompt text", sel.text)
                if (sel.primaryText.isNotEmpty()) InfoRow("actionUi title", sel.primaryText)
                if (sel.secondaryText.isNotEmpty()) InfoRow("actionUi subtitle", sel.secondaryText)
                val multi = sel.selectionMode != 0 || sel.maxSelectionCount > 1
                var chosen by rememberSaveable(sel.instanceId) {
                    mutableStateOf(sel.selectedActionIds.ifEmpty { listOfNotNull(sel.focusedActionId.takeIf { it != 0 }) })
                }
                if (sel.actions.isNotEmpty()) {
                    InfoRow("Actions", sel.actions.joinToString(" · ") { "${it.first}:${it.second}" })
                    ChoiceChips(
                        options = sel.actions.map { it.first to it.second },
                        selected = if (multi) chosen.lastOrNull() ?: sel.focusedActionId else (chosen.firstOrNull() ?: sel.focusedActionId),
                        enabled = g2Ready && sel.active,
                        onSelect = { actionId ->
                            if (!multi) {
                                chosen = listOf(actionId)
                            } else {
                                val cur = chosen.toMutableList()
                                if (actionId in cur) cur.remove(actionId) else cur.add(actionId)
                                val max = sel.maxSelectionCount
                                if (max > 0 && cur.size > max) cur.removeAt(0)
                                chosen = cur
                            }
                        }
                    )
                    Spacer(Modifier.height(6.dp))
                }
                InfoRow("Selected action${if (multi) " (${chosen.size} selected)" else ""}",
                    chosen.joinToString(",") { id -> sel.actions.firstOrNull { it.first == id }?.second ?: "#$id" }.ifEmpty { "-" })
                ActionGrid(
                    actions = listOf(
                        "Confirm selected action" to {
                            val ids = chosen.ifEmpty { listOf(sel.focusedActionId) }
                            controller.g2EvenAiConfirmSkill(sel.instanceId, ids)
                        },
                        "Cancel selection (CANCEL)" to { controller.g2EvenAiCancelSkill(sel.instanceId) },
                        "Simulate timeout" to { controller.g2EvenAiSkillTimeout(sel.instanceId) }
                    ),
                    enabled = g2Ready
                )
                if (sel.resultText.isNotEmpty()) InfoRow("itemList result", sel.resultText)
                if (sel.textItems.isNotEmpty()) {
                    InfoRow("List", sel.textItems.mapIndexed { i, t -> "${i + 1}. $t" }.joinToString("\n"))
                }
                if (sel.secondaryTexts.isNotEmpty()) InfoRow("Secondary text", sel.secondaryTexts.joinToString(" / "))
                if (sel.todoItems.isNotEmpty()) {
                    InfoRow("To-dos", sel.todoItems.joinToString(" / ") { (t, done) -> "${if (done) "☑" else "☐"} $t" })
                }
                if (sel.calendarItems.isNotEmpty()) InfoRow("Calendar", sel.calendarItems.joinToString(" / "))
                sel.featureName?.let { InfoRow("featureUi", "$it — ${sel.featurePrimary} / ${sel.featureSecondary}") }
                sel.brightnessPercent?.let { InfoRow("valueUi brightness", "${it}% · distance=${sel.distance ?: "-"} · height=${sel.heightLevel ?: "-"} · ${sel.valueResultText}") }
                if (sel.selectedActionIds.isNotEmpty()) InfoRow("Confirmed actions", sel.selectedActionIds.joinToString(","))
            }
            DividerLine()
            ActionGrid(
                actions = listOf(
                    "Brightness skill UI" to { controller.g2EvenAiSendDemoSkill(com.even.kotlin.protocol.EvenAiSkill.BRIGHTNESS) },
                    "Translate skill UI" to { controller.g2EvenAiSendDemoSkill(com.even.kotlin.protocol.EvenAiSkill.TRANSLATE_CTRL) },
                    "Notes skill UI" to { controller.g2EvenAiSendDemoSkill(com.even.kotlin.protocol.EvenAiSkill.NOTE) },
                    "Calendar skill UI" to { controller.g2EvenAiSendDemoSkill(com.even.kotlin.protocol.EvenAiSkill.CALENDAR) },
                    "Quick list skill UI" to { controller.g2EvenAiSendDemoSkill(com.even.kotlin.protocol.EvenAiSkill.QUICKLIST) },
                    "Confirm suggestion event (#1)" to { controller.g2EvenAiSuggestionConfirm(1) }
                ),
                enabled = g2Ready
            )
            g2.evenAiSkillEvent?.let { InfoRow("Last skill event", it, Mint) }
            if (g2.evenAiSkills.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                Text("Recent skill history", style = MaterialTheme.typography.labelMedium, color = TextMuted)
                g2.evenAiSkills.reversed().take(4).forEach { sk ->
                    InfoRow("#${sk.instanceId} ${sk.skillName}", "${if (sk.active) "Active" else "Ended"} · ${sk.updatedAt}" +
                        (if (sk.selectedActionIds.isNotEmpty()) " · actions=${sk.selectedActionIds.joinToString(",")}" else ""))
                }
            }
        }

        PanelCard(accent = Mint) {
            SectionTitle("Conversation history HISTORY (0x0C / field 16)", g2.evenAiHistoryStatus ?: "Idle")
            Text("Flow: page request (PAGE_REQUEST) → items (PAGE_ITEM, topic + record) → end (PAGE_END: hasOlder/hasNewer). When the glasses request it, the app responds with local (mock) history using the same protocol.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            InfoRow("Request ID", g2.evenAiLastHistoryRequestId?.toString() ?: "-")
            InfoRow("Page info", g2.evenAiHistoryPageInfo ?: "-")
            InfoRow("Record count", g2.evenAiHistoryRecords.size.toString())
            ActionGrid(
                actions = listOf(
                    "Latest request (LATEST)" to { controller.g2EvenAiRequestHistory(com.even.kotlin.protocol.EvenAiHistoryDirection.LATEST) },
                    "Older request (OLDER)" to { controller.g2EvenAiRequestHistory(com.even.kotlin.protocol.EvenAiHistoryDirection.OLDER, anchorId = System.currentTimeMillis() / 1000) },
                    "Newer request (NEWER)" to { controller.g2EvenAiRequestHistory(com.even.kotlin.protocol.EvenAiHistoryDirection.NEWER, anchorId = System.currentTimeMillis() / 1000 - 6 * 3600) },
                    "Send local history to glasses" to { controller.g2EvenAiServeLocalHistory() }
                ),
                enabled = g2Ready
            )
            if (g2.evenAiHistoryRecords.isNotEmpty()) {
                DividerLine()
                g2.evenAiHistoryRecords.take(8).forEach { rec ->
                    InfoRow(
                        (rec.topicTitle.ifEmpty { rec.timeText.ifEmpty { "Record #${rec.id}" } }),
                        "Q: ${rec.ask.take(60)}\nA: ${rec.reply.take(80)}" +
                            (rec.skillName?.let { "\n[skill=$it]" } ?: "") +
                            (rec.directionText.takeIf { it.isNotEmpty() }?.let { "\n[$it]" } ?: "")
                    )
                }
            } else {
                Spacer(Modifier.height(4.dp))
                Text("No history. Sending a question adds a mock conversation to the history.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
        }

        PanelCard {
            SectionTitle("Questions and replies (mock)")
            OutlinedTextField(
                value = question,
                onValueChange = { question = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Question text (mock ASR)") },
                placeholder = { Text("e.g. What's on my schedule today?") }
            )
            Spacer(Modifier.height(8.dp))
            PrimaryButton(
                text = "Send question (ASK → ANALYSE → REPLY)",
                modifier = Modifier.fillMaxWidth(),
                enabled = g2Ready,
                onClick = { controller.g2EvenAiAskMock(question) }
            )
            DividerLine()
            InfoRow("Question", g2.evenAiLastQuestion ?: "-")
            Spacer(Modifier.height(6.dp))
            Text("Reply", style = MaterialTheme.typography.labelMedium, color = TextMuted)
            Spacer(Modifier.height(4.dp))
            if (g2.evenAiLastAnswer.isNullOrEmpty()) {
                Text("No reply yet. Send a question or try a mock Hey Even invocation.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            } else {
                Text(g2.evenAiLastAnswer ?: "", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
            }
        }

        PanelCard(accent = Sky) {
            SectionTitle("Glasses microphone stream (LC3)")
            InfoRow(
                "L lens (6450/6402)",
                when {
                    g2.leftConnected -> "Ready · MTU ${g2.leftMtu}"
                    g2.leftAddress != null -> g2.leftStage
                    else -> "Not connected"
                },
                if (g2.leftConnected) Mint else Amber
            )
            InfoRow("Mic stream", if (g2.micStreaming) "Receiving" else "Off", if (g2.micStreaming) Mint else TextMuted)
            InfoRow("Packets / total bytes", "${g2.micPackets} / ${g2.micBytes}B")
            InfoRow("Last seq", g2.micLastSeq?.toString() ?: "-")
            InfoRow("Dropped / resync (0xCD)", "${g2.micDropped} / ${g2.micResets}")
            InfoRow("Last received", g2.micLastAt ?: "-")
            InfoRow("LC3→PCM decoding", "PCM ${g2.micPcmBytes}B · ${g2.micPcmFrames} frames (16kHz/10ms/S16LE)", if (g2.micPcmBytes > 0) Mint else TextMuted)
            g2.micPcmError?.let { InfoRow("Decoder error", it, Amber) }
            if (g2.micLastHex.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                CodeBlock("Last LC3 packet (first 24B)\n${g2.micLastHex}")
            }
            if (g2.micPcmLastHex.isNotEmpty()) {
                Spacer(Modifier.height(6.dp))
                CodeBlock("Last decoded PCM (first 32B, S16LE)\n${g2.micPcmLastHex}")
            }
            Spacer(Modifier.height(8.dp))
            ActionGrid(
                actions = listOf(
                    "Start mic stream" to { controller.g2AudioStart() },
                    "Stop mic stream" to { controller.g2AudioStop() },
                    "Reset LC3 decoder/PCM" to { controller.g2ResetMicPcm() }
                ),
                enabled = g2Ready
            )
            Spacer(Modifier.height(8.dp))
            Text(
                "After AudioCtrCmd(Cmd=18, AudoFuncEn=1), 204/205-byte packets flow on notifications from the left (L) lens on 6402. " +
                    "Like the official 2.5.0 handling, the first 200 bytes are treated as 5×40B LC3 (16kHz/10ms/mono, 32kbps) and decoded with the built-in liblc3 JNI to " +
                    "320B/frame S16LE PCM (160 samples). The trailing 4–5 metadata bytes are not used for decoding, and " +
                    "decoded PCM is kept in a ring buffer for roughly the last 8 seconds.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }
    }
}
