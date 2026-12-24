package com.even.kotlin.ui.screens

import android.content.Intent
import android.provider.Settings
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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import com.even.kotlin.ui.components.ActionButton
import com.even.kotlin.ui.components.ActionGrid
import com.even.kotlin.ui.components.CodeBlock
import com.even.kotlin.ui.components.DividerLine
import com.even.kotlin.ui.components.InfoRow
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.Pill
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

@Composable
fun ToolsScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val prefs = state.notificationPrefs
    val anyGlasses = state.g2.ready

    var notifApp by rememberSaveable { mutableStateOf("Messages") }
    var notifTitle by rememberSaveable { mutableStateOf("Sample notification") }
    var notifMessage by rememberSaveable { mutableStateOf("This is a sample notification sent from Even Kotlin.") }
    var listenerEnabled by remember { mutableStateOf(controller.isNotificationListenerEnabled()) }
    var translateInput by rememberSaveable { mutableStateOf("How is the weather today?") }
    var noteTitle by rememberSaveable { mutableStateOf("New note") }
    var noteBody by rememberSaveable { mutableStateOf("") }
    var quickInput by rememberSaveable { mutableStateOf("") }
    var confirmAction by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) { listenerEnabled = controller.isNotificationListenerEnabled() }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Tools",
            subtitle = "Manage notifications, translation/notes/quicklist/weather, pairing, and reset. All features run locally without an account or sign-in."
        )

        // ---------------- Notifications ----------------
        PanelCard(accent = Amber) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SectionTitle("Send sample notification", "Official file service")
            }
            OutlinedTextField(
                value = notifApp,
                onValueChange = { notifApp = it },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                label = { Text("App name") }
            )
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = notifTitle,
                onValueChange = { notifTitle = it },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                label = { Text("Title") }
            )
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = notifMessage,
                onValueChange = { notifMessage = it },
                modifier = Modifier.fillMaxWidth().height(90.dp),
                label = { Text("Message") }
            )
            Spacer(Modifier.height(8.dp))
            PrimaryButton(
                text = "Send sample notification",
                modifier = Modifier.fillMaxWidth(),
                enabled = anyGlasses,
                onClick = { controller.sendSampleNotification(notifApp, notifTitle, "", notifMessage) }
            )
            if (!anyGlasses) {
                Spacer(Modifier.height(4.dp))
                Text("Connect G2 to show sample notifications on the glasses.", style = MaterialTheme.typography.bodySmall, color = Amber)
            }
            Spacer(Modifier.height(6.dp))
            ActionGrid(
                actions = listOf(
                    "Delivery notification" to {
                        controller.sendSampleNotification("Delivery", "Shipment started", "", "Your order has started shipping.")
                    },
                    "KakaoTalk notification" to {
                        controller.sendSampleNotification("KakaoTalk", "Alex Kim", "", "Are you free this evening?")
                    },
                    "Calendar notification" to {
                        controller.sendSampleNotification("Calendar", "Design review 10:00", "", "Starts at 10:00 in meeting room A.")
                    },
                    "Weather notification" to {
                        controller.sendSampleNotification("Weather", "Clear today 22°C", "", "It will be cool this evening.")
                    }
                ),
                enabled = anyGlasses
            )
            DividerLine()

            SectionTitle("Notification settings")
            SwitchRow(
                title = "Enable notifications",
                subtitle = "When off, sample and Android notifications are not sent to the glasses",
                checked = prefs.enabled,
                onCheckedChange = { controller.updateNotificationPrefs(enabled = it) }
            )
            SwitchRow(
                title = "Auto-display G2 notifications",
                subtitle = "Send official file notification (user/notify_whitelist.json)",
                checked = prefs.autoDisplay,
                onCheckedChange = { controller.updateNotificationPrefs(autoDisplay = it) }
            )
            SwitchRow(
                title = "Do not disturb",
                subtitle = "Match glasses notification display to the do-not-disturb policy",
                checked = prefs.avoidDisturb,
                onCheckedChange = { controller.updateNotificationPrefs(avoidDisturb = it) }
            )
            SettingSlider(
                title = "Notification display time",
                value = prefs.durationSec,
                range = 3..30,
                enabled = true,
                valueSuffix = "s",
                onCommit = { controller.updateNotificationPrefs(durationSec = it) }
            )
            DividerLine()

            SectionTitle("Android notification forwarding", "Notification access")
            InfoRow(
                "Notification access",
                if (listenerEnabled) "Allowed" else "Not allowed",
                if (listenerEnabled) Mint else Amber
            )
            SwitchRow(
                title = "Forward Android notifications to the glasses",
                subtitle = "Android notification listener → G2 efs_transmit official JSON notification (falls back to EvenHub on failure)",
                checked = prefs.forwardIncoming,
                onCheckedChange = { controller.updateNotificationPrefs(forwardIncoming = it) }
            )
            Spacer(Modifier.height(6.dp))
            ActionGrid(
                actions = listOf(
                    "Open notification access settings" to {
                        try {
                            context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
                        } catch (_: Exception) {
                        }
                        listenerEnabled = controller.isNotificationListenerEnabled()
                    },
                    "Close G2 notification screen" to { controller.g2EvenHubClose() }
                )
            )
            DividerLine()

            SectionTitle("Glasses notification whitelist", if (state.apps.fileService.whitelistDisabled) "Disabled" else "Enabled")
            InfoRow("Last sent", state.apps.fileService.status)
            InfoRow("Whitelist CRC", state.apps.fileService.whitelistCrc?.let { "0x${Integer.toHexString(it)}" } ?: "-")
            ActionGrid(
                actions = listOf(
                    "Send notification settings + whitelist" to { controller.g2PushNotificationSettings(true) },
                    "Toggle whitelist disabled" to { controller.g2SetWhitelistDisabled(!state.apps.fileService.whitelistDisabled) },
                    "Reset app whitelist" to { controller.g2ResetWhitelistApps() },
                    "Request whitelist info" to { controller.g2PushNotificationSettings(false) }
                ),
                enabled = state.g2.ready
            )
            Spacer(Modifier.height(4.dp))
            controller.g2WhitelistApps().take(6).forEach { app ->
                InfoRow(app.name, app.id)
            }
            DividerLine()

            SectionTitle("Recent notifications", "${state.recentNotifications.size} items")
            if (state.recentNotifications.isEmpty()) {
                Text("No recent notifications sent.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            } else {
                state.recentNotifications.take(4).forEach { n ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("${n.appName} · ${n.at}", style = MaterialTheme.typography.labelSmall, color = TextMuted)
                            Text(n.title.ifBlank { "(Untitled)" }, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                            Text(n.message.take(90), style = MaterialTheme.typography.bodySmall, color = TextMuted)
                        }
                        Spacer(Modifier.width(6.dp))
                        ActionButton(text = "Dismiss", onClick = { controller.dismissNotification(n.id) })
                    }
                }
                TextButton(onClick = { controller.clearRecentNotifications() }) {
                    Text("Clear list", color = Sky)
                }
            }
        }

        // ---------------- Translate / notes / quicklist / briefing ----------------
        PanelCard(accent = Sky) {
            SectionTitle("Translate (mock)")
            OutlinedTextField(
                value = translateInput,
                onValueChange = { translateInput = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Text to translate") }
            )
            Spacer(Modifier.height(8.dp))
            ActionGrid(
                actions = listOf(
                    "→ English" to { controller.mockTranslate(translateInput, "en") },
                    "→ 日本語" to { controller.mockTranslate(translateInput, "ja") },
                    "→ Korean" to { controller.mockTranslate(translateInput, "ko") }
                )
            )
            state.lastTranslation?.let { tr ->
                DividerLine()
                InfoRow("Target language", tr.target.uppercase())
                Text(tr.output, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                Spacer(Modifier.height(6.dp))
                ActionButton(text = "Show on glasses", onClick = { controller.sendTextToGlasses("Translate (${tr.target})", tr.output) })
            }
        }

        PanelCard {
            SectionTitle("Notes (mock)", "${state.notes.size} items")
            OutlinedTextField(
                value = noteTitle,
                onValueChange = { noteTitle = it },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                label = { Text("Note title") }
            )
            Spacer(Modifier.height(6.dp))
            OutlinedTextField(
                value = noteBody,
                onValueChange = { noteBody = it },
                modifier = Modifier.fillMaxWidth().height(90.dp),
                label = { Text("Note body") }
            )
            Spacer(Modifier.height(8.dp))
            PrimaryButton(
                text = "Save note (mock)",
                modifier = Modifier.fillMaxWidth(),
                onClick = {
                    controller.mockAddNote(noteTitle, noteBody)
                    noteBody = ""
                }
            )
            Spacer(Modifier.height(6.dp))
            state.notes.forEach { note ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(note.title, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                        Text(note.body.take(80), style = MaterialTheme.typography.bodySmall, color = TextMuted)
                    }
                    Spacer(Modifier.width(6.dp))
                    ActionButton(text = "Show", onClick = { controller.mockShowNote(note.id) })
                    Spacer(Modifier.width(4.dp))
                    ActionButton(text = "Delete", onClick = { controller.mockDeleteNote(note.id) })
                }
            }
        }

        PanelCard {
            SectionTitle("Quick list (mock)")
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = quickInput,
                    onValueChange = { quickInput = it },
                    modifier = Modifier.weight(1f),
                    singleLine = true,
                    label = { Text("Add to-do") }
                )
                Spacer(Modifier.width(8.dp))
                ActionButton(
                    text = "Add",
                    onClick = {
                        if (quickInput.isNotBlank()) {
                            controller.mockAddQuickItem(quickInput)
                            quickInput = ""
                        }
                    }
                )
            }
            Spacer(Modifier.height(6.dp))
            if (state.quicklist.isEmpty()) {
                Text("No to-dos.", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            } else {
                state.quicklist.forEach { item ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        ActionButton(
                            text = if (item.done) "Done" else "Not done",
                            onClick = { controller.mockToggleQuickItem(item.id) }
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            item.text,
                            style = MaterialTheme.typography.bodyMedium,
                            color = if (item.done) TextMuted else TextPrimary,
                            modifier = Modifier.weight(1f)
                        )
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            ActionButton(
                text = "Show quick list on glasses",
                modifier = Modifier.fillMaxWidth(),
                enabled = anyGlasses,
                onClick = { controller.mockShowQuicklist() }
            )
        }

        PanelCard {
            SectionTitle("Weather / calendar (mock)")
            InfoRow("Weather", "${state.weather.city} · ${state.weather.condition} · ${state.weather.tempC}°C")
            state.events.forEach { ev ->
                InfoRow(ev.time, "${ev.title} · ${ev.location}")
            }
            Spacer(Modifier.height(8.dp))
            ActionGrid(
                actions = listOf(
                    "Refresh (mock)" to { controller.mockRefreshBriefing() },
                    "Show briefing on glasses" to { controller.mockShowBriefing() },
                    "Reset G2 screen" to { controller.g2EvenHubClose() }
                ),
                enabled = true
            )
        }

        // ---------------- adb BLE bridge (debug, shared connections) ----------------
        val sharedLinks = buildList {
            if (state.g2.ready) add("G2 R")
            if (state.g2.leftConnected) add("G2 L")
            if (state.r1.ready) add("R1")
        }
        PanelCard(accent = Sky) {
            SectionTitle("ADB BLE bridge (debug)", if (state.bleBridgeRunning) "Running" else "Stopped")
            SwitchRow(
                title = "Share app connections for packet debugging",
                subtitle = "Exposes TX/RX and raw writes on the app's G2 R/L and R1 GATT connections through a localhost socket",
                checked = state.bleBridgeRunning,
                onCheckedChange = { if (it) controller.startBleBridge() else controller.stopBleBridge() }
            )
            InfoRow(
                "Shared connections",
                if (sharedLinks.isEmpty()) "None (connect from the app first)" else sharedLinks.joinToString(" · "),
                if (sharedLinks.isEmpty()) TextMuted else Mint
            )
            InfoRow("Port", "127.0.0.1:${state.bleBridgePort}", if (state.bleBridgeRunning) Mint else TextMuted)
            InfoRow(
                "Clients",
                "${state.bleBridgeClients} connected",
                if (state.bleBridgeClients > 0) Mint else TextMuted
            )
            state.bleBridgeError?.let { InfoRow("Error", it, Amber) }
            Spacer(Modifier.height(6.dp))
            CodeBlock(
                "adb forward tcp:${state.bleBridgePort} tcp:${state.bleBridgePort}\n" +
                    "python3 knowledge/tools/adb_ble_bridge.py status\n" +
                    "python3 knowledge/tools/adb_ble_bridge.py connections\n" +
                    "python3 knowledge/tools/adb_ble_bridge.py monitor --role g2 --direction rx\n" +
                    "python3 knowledge/tools/adb_ble_bridge.py send g2 <raw-hex>\n" +
                    "python3 knowledge/tools/adb_ble_bridge.py send r1 <raw-hex>\n" +
                    "python3 knowledge/tools/adb_ble_bridge.py logs --limit 50"
            )
            Text(
                "Shares the app's existing G2 R (5401/5402), G2 L (6402 raw mic), and R1 (BAE80012/BAE80013) connections " +
                    "as-is without a separate GATT connection. All TX/RX is streamed as traffic events, and " +
                    "send transmits raw bytes through the app's write queue/mutex. " +
                    "Disconnecting in the app removes the connection from the bridge too. Details: knowledge/docs/protocols/adb-ble-bridge.md",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }

        // ---------------- Pairing / reset ----------------
        PanelCard(accent = Mint) {
            SectionTitle("Pairing / reset (offline)")
            InfoRow(
                "G2 pairing",
                when {
                    state.g2.authorized -> "Authenticated"
                    state.g2.endpoint.name != null -> "Waiting for connection/auth"
                    else -> "Disconnected"
                },
                if (state.g2.authorized) Mint else if (state.g2.endpoint.name != null) Amber else TextMuted
            )
            InfoRow(
                "G2 left (L) lens",
                if (state.g2.leftConnected) "Connected (mic stream)" else "Disconnected",
                if (state.g2.leftConnected) Mint else TextMuted
            )
            InfoRow(
                "R1 pairing",
                when {
                    state.r1.ready && state.r1.linkedToGlasses -> "Connected · bound to G2"
                    state.r1.ready -> "Connected (waiting for G2 binding)"
                    else -> "Disconnected"
                },
                if (state.r1.ready) Mint else TextMuted
            )
            ActionGrid(
                actions = listOf(
                    "Start G2+R1 offline pairing" to { controller.startOfflinePairing() },
                    "Cancel offline pairing" to { controller.cancelOfflinePairing() }
                ),
                enabled = state.permissionsGranted && state.bluetoothEnabled
            )
            if (state.offlinePairing.status != "Idle") {
                Spacer(Modifier.height(4.dp))
                InfoRow("Offline pairing", state.offlinePairing.status, if (state.offlinePairing.status.startsWith("Complete")) Mint else Amber)
            }
            DividerLine()

            SectionTitle("Even G2")
            ActionGrid(
                actions = listOf(
                    "Send RING_INFO" to { controller.g2SendRingInfo() },
                    "Unpair R1 (G2)" to { controller.g2UnpairRing() },
                    "Factory reset" to { confirmAction = "g2_factory" },
                    "Unpair G2" to { confirmAction = "g2_unpair" }
                ),
                enabled = state.g2.ready
            )
            Spacer(Modifier.height(6.dp))
            ActionGrid(
                actions = listOf(
                    "Retry G2 auth" to { controller.g2RetryAuth() },
                    "Quick restart" to { confirmAction = "g2_restart" },
                    "Disconnect G2" to { controller.disconnectG2() },
                    "Reload settings" to { controller.g2RefreshConfig() }
                ),
                enabled = state.g2.endpoint.gattReady
            )
            DividerLine()

            SectionTitle("Even R1")
            ActionGrid(
                actions = listOf(
                    "Bind ring to G2" to { controller.ringBindToGlasses() },
                    "Disconnect locally" to { controller.disconnectRing() },
                    "Unpair R1" to { confirmAction = "r1_unpair" }
                ),
                enabled = state.r1.ready
            )
            Text(
                "R1 initial pairing completes in the app with Android SMP bonding + pairAuth(3f0101) + config/time/HRV, with no Even app, server, or internet required. " +
                    "The GoMore pkey is an unauthenticated license, so the app uses a locally embedded 64-character pkey without a GoMore API or server. Unpairing removes the local connection, binding, and OS bonding, and sends UNPAIR to G2.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }
    }

    val action = confirmAction
    if (action != null) {
        val title = when (action) {
            "g2_factory" -> "Run G2 factory reset?"
            "g2_unpair" -> "Unpair G2?"
            "g2_restart" -> "Quick restart G2?"
            else -> "Unpair R1?"
        }
        val body = when (action) {
            "g2_factory" -> "The restore command resets glasses settings and pairing information."
            "g2_unpair" -> "Sends DevCfg UNPAIR(GLASSES)."
            "g2_restart" -> "Sends DevCfg QUICK_RESTART."
            else -> "Disconnects R1 and unpairs R1 from G2."
        }
        AlertDialog(
            onDismissRequest = { confirmAction = null },
            title = { Text(title) },
            text = { Text(body) },
            confirmButton = {
                TextButton(onClick = {
                    when (action) {
                        "g2_factory" -> controller.g2RestoreFactory()
                        "g2_unpair" -> controller.g2UnpairGlasses()
                        "g2_restart" -> controller.g2QuickRestart()
                        "r1_unpair" -> controller.ringUnpair()
                    }
                    confirmAction = null
                }) { Text("Run") }
            },
            dismissButton = {
                TextButton(onClick = { confirmAction = null }) { Text("Cancel") }
            }
        )
    }
}
