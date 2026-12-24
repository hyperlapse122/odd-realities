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
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.model.G2State
import com.even.kotlin.model.LogEntry
import com.even.kotlin.model.R1State
import com.even.kotlin.ui.components.ActionGrid
import com.even.kotlin.ui.components.DividerLine
import com.even.kotlin.ui.components.InfoRow
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.Pill
import com.even.kotlin.ui.components.ScreenHeader
import com.even.kotlin.ui.components.SectionTitle
import com.even.kotlin.ui.components.StatusDot
import com.even.kotlin.ui.theme.Amber
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.PanelBorder
import com.even.kotlin.ui.theme.Sky
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun fmtTime(ms: Long?): String {
    if (ms == null) return "-"
    return SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date(ms))
}

private fun fmtEpoch(sec: Long?): String {
    if (sec == null || sec <= 0) return "-"
    return SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.getDefault()).format(Date(sec * 1000))
}

@Composable
fun DashboardScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Status",
            subtitle = "Summarizes G2/R1 connection status, battery, firmware, and communication."
        )

        val hasG2 = state.g2.endpoint.name != null
        val hasR1 = state.r1.endpoint.name != null

        if (!hasG2 && !hasR1) {
            PanelCard {
                Text("No devices connected", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Scan and connect Even G2 or R1 from the Devices tab. G2 and R1 can be connected at the same time.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextMuted
                )
            }
        }

        if (hasG2) {
            G2Card(state.g2, controller)
        }
        if (hasR1) {
            R1Card(state.r1, state.g2, controller)
        }

        PanelCard {
            SectionTitle("Recent communication logs", "${state.logs.size} entries")
            if (state.logs.isEmpty()) {
                Text("No communication records yet.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            } else {
                state.logs.take(6).forEach { entry ->
                    LogPreviewRow(entry)
                }
            }
        }
    }
}

@Composable
private fun G2Card(g2: G2State, controller: EvenBleController) {
    val ep = g2.endpoint
    PanelCard(accent = Mint) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusDot(if (g2.ready) Mint else if (ep.connected) Amber else TextMuted)
            Spacer(Modifier.width(8.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text("Even G2", style = MaterialTheme.typography.titleLarge, color = TextPrimary)
                Text(ep.name ?: "-", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
            Pill(ep.stage, if (g2.ready) Mint else if (ep.error != null) Amber else TextMuted)
        }
        DividerLine()

        Row(verticalAlignment = Alignment.Bottom) {
            Text(
                text = g2.battery?.let { "$it" } ?: "--",
                style = MaterialTheme.typography.headlineMedium.copy(fontSize = 42.sp, fontWeight = FontWeight.Bold),
                color = TextPrimary
            )
            Text("%", style = MaterialTheme.typography.titleMedium, color = TextMuted, modifier = Modifier.padding(bottom = 7.dp, start = 2.dp))
            Spacer(Modifier.weight(1f))
            Column(horizontalAlignment = Alignment.End) {
                if (g2.charging == true) Pill("Charging", Mint) else if (g2.charging == false) Pill("On battery", TextMuted)
                Spacer(Modifier.height(4.dp))
                Text("L ${g2.leftSoc?.let { "$it%" } ?: "-"} · R ${g2.rightSoc?.let { "$it%" } ?: "-"}", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
        }
        Spacer(Modifier.height(8.dp))
        LinearProgressIndicator(
            progress = { ((g2.battery ?: 0).coerceIn(0, 100)) / 100f },
            modifier = Modifier.fillMaxWidth().height(6.dp),
            color = Mint,
            trackColor = PanelBorder
        )
        DividerLine()

        InfoRow("Connection", "${ep.address ?: "-"} · MTU ${ep.mtu}")
        InfoRow("Authentication", if (g2.authorized) "Complete" else "Idle/Required", if (g2.authorized) Mint else Amber)
        InfoRow("Command channel", if (g2.ready) "Ready" else "Preparing", if (g2.ready) Mint else TextMuted)
        InfoRow("Firmware L / R", "${g2.firmwareLeft ?: "-"} / ${g2.firmwareRight ?: "-"}")
        InfoRow("Left (L) lens", when {
            g2.leftConnected -> "Ready · MTU ${g2.leftMtu}"
            g2.leftAddress != null -> g2.leftStage
            else -> "Disconnected"
        }, if (g2.leftConnected) Mint else TextMuted)
        InfoRow("Microphone stream (LC3)", if (g2.micStreaming) "Receiving · ${g2.micPackets} packets · ${g2.micBytes}B" else "Off", if (g2.micStreaming) Mint else TextMuted)
        InfoRow("Heartbeat sent", fmtTime(g2.lastHeartbeatSentAt))
        InfoRow("Heartbeat report (UTC)", fmtEpoch(g2.lastHeartbeatUtc))
        if (ep.error != null) InfoRow("Error", ep.error, Amber)
        DividerLine()

        SectionTitle("Current settings")
        val s = g2.settings
        InfoRow("Brightness", s.brightness?.let { "$it%" } ?: "Unknown")
        InfoRow("Auto brightness", s.autoBrightness?.let { if (it) "On" else "Off" } ?: "Unknown")
        InfoRow("Silent mode", s.silentMode?.let { if (it) "On" else "Off" } ?: "Unknown")
        InfoRow("Wear detection", s.wearDetection?.let { if (it) "On" else "Off" } ?: "Unknown")
        InfoRow("Head-up", s.headUpSwitch?.let { if (it) "On" else "Off" } ?: "Unknown")
        InfoRow("Head-up angle", s.headUpAngle?.let { "$it°" } ?: "Unknown")
        InfoRow("X / Y coordinates", "${s.xCoordinate ?: "-"} / ${s.yCoordinate ?: "-"}")
        InfoRow("Unread messages", s.unreadMessages?.toString() ?: "-")
        if (g2.pageOpen) InfoRow("EvenHub page", "Showing", Mint)
        if (g2.lastEvenHubError != null) InfoRow("EvenHub error", g2.lastEvenHubError, Amber)
        if (g2.lastSettingResponse != null) InfoRow("Last setting response", g2.lastSettingResponse)
        if (g2.evenAiStatus != "Idle") InfoRow("Even AI", g2.evenAiStatus, if (g2.evenAiActive) Mint else TextMuted)
        DividerLine()

        ActionGrid(
            actions = listOf(
                "Refresh settings" to { controller.g2RefreshConfig() },
                "Sync time" to { controller.g2SendTimeSync() },
                "Heartbeat" to { controller.g2SendHeartbeatNow() },
                "Disconnect" to { controller.disconnectG2() }
            )
        )
        if (!g2.authorized && ep.gattReady) {
            Spacer(Modifier.height(8.dp))
            ActionGrid(
                actions = listOf("Retry authentication" to { controller.g2RetryAuth() })
            )
        }
    }
}

@Composable
private fun R1Card(r1: R1State, g2: G2State, controller: EvenBleController) {
    val ep = r1.endpoint
    PanelCard(accent = Amber) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusDot(if (r1.ready) Mint else if (ep.connected) Amber else TextMuted)
            Spacer(Modifier.width(8.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text("Even R1", style = MaterialTheme.typography.titleLarge, color = TextPrimary)
                Text(ep.name ?: "-", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
            Pill(ep.stage, if (r1.ready) Mint else if (ep.error != null) Amber else TextMuted)
        }
        DividerLine()
        InfoRow("Connection", "${ep.address ?: "-"} · MTU ${ep.mtu}")
        InfoRow("G2 concurrent use", if (g2.endpoint.name != null) (if (g2.ready) "G2 ready" else "G2 connecting") else "G2 disconnected")
        InfoRow("G2 binding", if (r1.linkedToGlasses) "Complete" else "Idle", if (r1.linkedToGlasses) Mint else Amber)
        InfoRow("Firmware HW / SW", "${r1.firmwareHw ?: "-"} / ${r1.firmwareSw ?: "-"}")
        InfoRow("Serial", r1.serial ?: "-")
        InfoRow("Battery", r1.battery?.let { "$it%" } ?: "-")
        InfoRow("Heart rate", r1.hr?.let { "$it bpm" } ?: "-", if (r1.hr != null) Mint else TextPrimary)
        InfoRow("SpO2 / HRV", "${r1.spo2?.let { "$it%" } ?: "-"} / ${r1.hrv?.toString() ?: "-"}")
        InfoRow("Steps / Temperature", "${r1.steps?.toString() ?: "-"} / ${r1.temp?.let { String.format(java.util.Locale.US, "%.2f°C", it / 100.0) } ?: "-"}")
        InfoRow("Last health sample", r1.lastHealthAt ?: "-")
        InfoRow("Initialization", if (r1.pairAuthSent) "pairAuth sent" else "Idle")
        InfoRow("Packet count", r1.rawPackets.toString())
        if (r1.config1 != null) InfoRow("config1", r1.config1 ?: "-")
        if (r1.config2 != null) InfoRow("config2", r1.config2 ?: "-")
        if (ep.error != null) InfoRow("Error", ep.error, Amber)
        if (r1.lastSummary != null) {
            Spacer(Modifier.height(4.dp))
            Text(r1.lastSummary ?: "", style = MaterialTheme.typography.bodySmall, color = TextMuted)
        }
        DividerLine()
        ActionGrid(
            actions = listOf(
                "Sync time" to { controller.ringTimeSync() },
                "Read settings" to { controller.ringReadConfig() },
                "Start HRV" to { controller.ringStartHrv() },
                "Bind to G2" to { controller.ringBindToGlasses() },
                "Disconnect" to { controller.disconnectRing() }
            ),
            enabled = r1.ready
        )
    }
}

@Composable
private fun LogPreviewRow(entry: LogEntry) {
    val color = when (entry.dir) {
        "TX" -> Mint
        "RX" -> Sky
        else -> TextMuted
    }
    Column(modifier = Modifier.padding(vertical = 3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(entry.time, style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = TextMuted)
            Spacer(Modifier.width(6.dp))
            Text(entry.dir, style = MaterialTheme.typography.labelSmall, color = color)
            Spacer(Modifier.width(6.dp))
            Text(entry.tag, style = MaterialTheme.typography.labelSmall, color = TextPrimary)
        }
        Text(entry.summary, style = MaterialTheme.typography.bodySmall, color = TextMuted, maxLines = 2)
    }
}
