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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.model.LogEntry
import com.even.kotlin.protocol.Hex
import com.even.kotlin.ui.components.ActionButton
import com.even.kotlin.ui.components.ActionGrid
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.Pill
import com.even.kotlin.ui.components.PrimaryButton
import com.even.kotlin.ui.components.ScreenHeader
import com.even.kotlin.ui.components.SectionTitle
import com.even.kotlin.ui.theme.Amber
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.PanelBorder
import com.even.kotlin.ui.theme.Sky
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary

@Composable
fun ConsoleScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    val hasG2 = state.g2.endpoint.name != null
    val hasR1 = state.r1.endpoint.name != null
    val g2Ready = state.g2.ready
    val r1Ready = state.r1.ready
    var title by rememberSaveable { mutableStateOf("Even Kotlin") }
    var message by rememberSaveable { mutableStateOf("Hello!\nThis is a message from Even Kotlin.") }
    var hexInput by rememberSaveable { mutableStateOf("") }
    var rawError by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Console",
            subtitle = "Send text to the glasses display and work with raw BLE frames and logs."
        )

        if (!hasG2 && !hasR1) {
            PanelCard {
                Text("No devices connected", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Spacer(Modifier.height(4.dp))
                Text("Connect G2 or R1 from the Devices tab to use display text and raw frame sending.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
        }

        // Text display
        PanelCard {
            SectionTitle("Glasses display text")
            if (hasG2) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    label = { Text("Header title (G2 EvenHub)") }
                )
                Spacer(Modifier.height(8.dp))
            }
            OutlinedTextField(
                value = message,
                onValueChange = { message = it },
                modifier = Modifier.fillMaxWidth().height(130.dp),
                label = { Text("Body") }
            )
            Spacer(Modifier.height(10.dp))
            if (hasG2) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PrimaryButton(
                        text = "Show on G2 glasses",
                        modifier = Modifier.weight(1f),
                        enabled = g2Ready,
                        onClick = { controller.g2EvenHubShow(title, message) }
                    )
                    Spacer(Modifier.width(8.dp))
                    if (state.g2.pageOpen) Pill("Page open", Mint)
                }
                Spacer(Modifier.height(8.dp))
                ActionGrid(
                    actions = listOf(
                        "Update body" to { controller.g2EvenHubUpdate(message) },
                        "Close display" to { controller.g2EvenHubClose() }
                    ),
                    enabled = g2Ready
                )
                if (state.g2.lastEvenHubError != null) {
                    Spacer(Modifier.height(6.dp))
                    Text(state.g2.lastEvenHubError ?: "", style = MaterialTheme.typography.bodySmall, color = Amber)
                }
            }
        }

        // Raw frame
        PanelCard {
            SectionTitle("Send raw frame")
            OutlinedTextField(
                value = hexInput,
                onValueChange = {
                    hexInput = it
                    rawError = null
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("HEX bytes") },
                placeholder = { Text("Example: AA 21 01 08 01 01 80 00 ...") },
                textStyle = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace)
            )
            Spacer(Modifier.height(6.dp))
            Text(
                "G2: sends a complete AA frame as-is, including the CRC. R1: sends the ring frame (00 hash4 64 01 64 seq ...) as-is.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
            if (rawError != null) {
                Spacer(Modifier.height(4.dp))
                Text(rawError ?: "", style = MaterialTheme.typography.bodySmall, color = Amber)
            }
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                ActionButton(
                    text = "Send to G2",
                    modifier = Modifier.weight(1f),
                    enabled = g2Ready,
                    onClick = {
                        val bytes = Hex.decode(hexInput)
                        if (bytes == null || bytes.isEmpty()) {
                            rawError = "Enter valid hexadecimal bytes (even number of digits)."
                        } else {
                            controller.g2SendRaw(bytes)
                            rawError = null
                        }
                    }
                )
                if (hasR1) {
                    ActionButton(
                        text = "Send to R1",
                        modifier = Modifier.weight(1f),
                        enabled = r1Ready,
                        onClick = {
                            val bytes = Hex.decode(hexInput)
                            if (bytes == null || bytes.isEmpty()) {
                                rawError = "Enter valid hexadecimal bytes (even number of digits)."
                            } else {
                                controller.ringSendRaw(bytes)
                                rawError = null
                            }
                        }
                    )
                }
            }
            Spacer(Modifier.height(8.dp))
            val quick = buildList {
                if (hasG2) {
                    add("G2 settings request" to { controller.g2RefreshConfig() })
                    add("G2 heartbeat" to { controller.g2SendHeartbeatNow() })
                }
                if (hasR1) {
                    add("R1 time sync" to { controller.ringTimeSync() })
                    add("R1 read settings" to { controller.ringReadConfig() })
                    add("R1 start HRV" to { controller.ringStartHrv() })
                    add("R1 bind to G2" to { controller.ringBindToGlasses() })
                }
            }
            if (quick.isNotEmpty()) {
                ActionGrid(actions = quick, enabled = g2Ready || r1Ready)
            }
        }

        // Logs
        PanelCard {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Communication logs", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                    Text("Latest ${minOf(state.logs.size, 120)} / total ${state.logs.size}", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                }
                TextButton(onClick = { controller.clearLogs() }) {
                    Text("Clear", color = Sky)
                }
            }
            Spacer(Modifier.height(4.dp))
            if (state.logs.isEmpty()) {
                Text("No logs.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            } else {
                Column(modifier = Modifier.fillMaxWidth().height(460.dp)) {
                    LazyColumn(modifier = Modifier.fillMaxSize()) {
                        items(state.logs.take(120), key = { it.id }) { entry ->
                            ConsoleLogRow(entry)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ConsoleLogRow(entry: LogEntry) {
    val color = when (entry.dir) {
        "TX" -> Mint
        "RX" -> Sky
        else -> TextMuted
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                entry.time,
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = TextMuted
            )
            Spacer(Modifier.width(8.dp))
            Text(entry.dir, style = MaterialTheme.typography.labelSmall, color = color)
            Spacer(Modifier.width(8.dp))
            Text(entry.tag, style = MaterialTheme.typography.labelSmall, color = TextPrimary)
        }
        Spacer(Modifier.height(2.dp))
        Text(entry.summary, style = MaterialTheme.typography.bodySmall, color = TextMuted)
        if (entry.hex.isNotEmpty()) {
            Text(
                entry.hex,
                style = MaterialTheme.typography.bodySmall.copy(
                    fontFamily = FontFamily.Monospace,
                    fontSize = 10.sp,
                    lineHeight = 14.sp
                ),
                color = TextPrimary.copy(alpha = 0.78f)
            )
        }
        Spacer(Modifier.height(4.dp))
        androidx.compose.material3.HorizontalDivider(color = PanelBorder.copy(alpha = 0.5f), thickness = 1.dp)
    }
}
