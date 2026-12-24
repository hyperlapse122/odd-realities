package com.even.kotlin.ui.screens

import android.bluetooth.BluetoothAdapter
import android.content.Intent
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.model.DeviceFamily
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.model.ScannedDevice
import com.even.kotlin.ui.components.ActionButton
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.Pill
import com.even.kotlin.ui.components.PrimaryButton
import com.even.kotlin.ui.components.ScreenHeader
import com.even.kotlin.ui.theme.Amber
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary

private fun familyColor(family: DeviceFamily): Color = when (family) {
    DeviceFamily.G2 -> Mint
    DeviceFamily.R1 -> Amber
    DeviceFamily.UNKNOWN -> TextMuted
}

@Composable
fun DevicesScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { controller.refreshSystemState() }
    val bluetoothLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { controller.refreshSystemState() }

    LaunchedEffect(Unit) { controller.refreshSystemState() }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Devices",
            subtitle = "Scan and connect Even G2 / R1 over BLE. Supports using G2 and R1 together."
        )

        // Permission banner
        if (!state.permissionsGranted) {
            PanelCard(accent = Amber) {
                Text("Bluetooth permission required", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Allow Bluetooth permission to scan for and connect to nearby devices.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextMuted
                )
                Spacer(Modifier.height(10.dp))
                PrimaryButton(
                    text = "Allow permission",
                    modifier = Modifier.fillMaxWidth(),
                    onClick = { permissionLauncher.launch(controller.requiredPermissions()) }
                )
            }
        }

        if (state.permissionsGranted && !state.bluetoothEnabled) {
            PanelCard(accent = Amber) {
                Text("Bluetooth is off", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Spacer(Modifier.height(10.dp))
                PrimaryButton(
                    text = "Turn on Bluetooth",
                    modifier = Modifier.fillMaxWidth(),
                    onClick = {
                        try {
                            bluetoothLauncher.launch(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))
                        } catch (_: Exception) {
                        }
                    }
                )
            }
        }

        // Offline pairing (no Even app / no internet)
        PanelCard(accent = Mint) {
            Text("Offline pairing without the Even app", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
            Spacer(Modifier.height(4.dp))
            Text(
                "G2 connects via local DevCfg AUTH → PIPE_ROLE → TIME_SYNC → CFG, " +
                    "and R1 binds to G2 via linkToGlasses after Android SMP bonding + pairAuth(3f0101) + config/time/HRV. " +
                    "Works without an Even account, server, internet, or the Even app.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
            Spacer(Modifier.height(6.dp))
            if (state.offlinePairing.active || state.offlinePairing.status != "Idle") {
                Text("Status: ${state.offlinePairing.status}", style = MaterialTheme.typography.bodyMedium, color = if (state.offlinePairing.status.startsWith("Complete")) Mint else Amber)
                if (state.offlinePairing.step.isNotBlank()) {
                    Text("Step: ${state.offlinePairing.step}", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                }
                Spacer(Modifier.height(6.dp))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                PrimaryButton(
                    text = if (state.offlinePairing.active) "Offline pairing..." else "Start G2 + R1 offline pairing",
                    modifier = Modifier.weight(1f),
                    enabled = state.permissionsGranted && state.bluetoothEnabled && !state.offlinePairing.active,
                    onClick = { controller.startOfflinePairing() }
                )
                if (state.offlinePairing.active) {
                    ActionButton(text = "Cancel", onClick = { controller.cancelOfflinePairing() })
                }
            }
            Spacer(Modifier.height(4.dp))
            Text(
                "While scanning, the G2 right (R) lens and R1 connect automatically when found. R1 may show an Android system pairing prompt; accept it. Reset and unpair are available in the Tools tab.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }

        // Active connections
        val g2ep = state.g2.endpoint
        if (g2ep.name != null) {
            PanelCard(accent = Mint) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Pill("Even G2", Mint)
                            Pill(g2ep.stage, if (state.g2.ready) Mint else Amber)
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(g2ep.name ?: "", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                        Text(g2ep.address ?: "", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                        val leftText = when {
                            state.g2.leftConnected -> "Left (L) lens ready · MTU ${state.g2.leftMtu} · waiting for mic stream"
                            state.g2.leftAddress != null -> "Left (L) lens: ${state.g2.leftStage}"
                            else -> "Left (L) lens disconnected"
                        }
                        Text(leftText, style = MaterialTheme.typography.bodySmall, color = if (state.g2.leftConnected) Mint else TextMuted)
                        if (g2ep.error != null) {
                            Text(g2ep.error ?: "", style = MaterialTheme.typography.bodySmall, color = Amber)
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                    ActionButton(text = "Disconnect", onClick = { controller.disconnectG2() })
                }
            }
        }
        val r1ep = state.r1.endpoint
        if (r1ep.name != null) {
            PanelCard(accent = Amber) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Pill("Even R1", Amber)
                            Pill(r1ep.stage, if (state.r1.ready) Mint else Amber)
                            if (state.r1.linkedToGlasses) Pill("Bound to G2", Mint)
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(r1ep.name ?: "", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                        Text(r1ep.address ?: "", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                        Text(
                            "Heart rate ${state.r1.hr?.let { "$it bpm" } ?: "-"} · Serial ${state.r1.serial ?: "-"}",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextMuted
                        )
                        if (r1ep.error != null) {
                            Text(r1ep.error ?: "", style = MaterialTheme.typography.bodySmall, color = Amber)
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                    ActionButton(text = "Disconnect", onClick = { controller.disconnectRing() })
                }
            }
        }
        // Scan button
        val canScan = state.permissionsGranted && state.bluetoothEnabled
        PrimaryButton(
            text = if (state.isScanning) "Stop scan" else "Scan devices",
            modifier = Modifier.fillMaxWidth(),
            enabled = canScan,
            onClick = {
                if (state.isScanning) controller.stopScan("User stopped") else controller.startScan()
            }
        )
        if (state.isScanning) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically
            ) {
                CircularProgressIndicator(modifier = Modifier.size(16.dp), color = Mint, strokeWidth = 2.dp)
                Spacer(Modifier.width(8.dp))
                Text("Searching for nearby Even devices…", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
        }

        // Device list
        val g2ConnectedAddr = g2ep.address?.takeIf { g2ep.gattReady }
        val g2LeftAddr = state.g2.leftAddress?.takeIf { state.g2.leftConnected }
        val r1ConnectedAddr = state.r1.endpoint.address?.takeIf { state.r1.endpoint.gattReady }
        if (state.devices.isEmpty()) {
            if (!state.isScanning) {
                PanelCard {
                    Text("No devices found", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Even G2 advertises as 'Even G2_…_R_…' / '…_L_…' and " +
                            "Even R1 as 'EVEN R1_…'. G2 and R1 can be connected and used at the same time.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextMuted
                    )
                }
            }
        } else {
            Text(
                "Devices found (${state.devices.size})",
                style = MaterialTheme.typography.titleSmall,
                color = TextMuted
            )
            state.devices.forEach { device ->
                val isG2Connected = device.family == DeviceFamily.G2 && (g2ConnectedAddr == device.address || g2LeftAddr == device.address)
                val isR1Connected = device.family == DeviceFamily.R1 && r1ConnectedAddr == device.address
                PanelCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Pill(device.family.label, familyColor(device.family))
                                device.side?.let { Pill(it.label, TextMuted) }
                                if (isG2Connected || isR1Connected) Pill("Connected", Mint)
                            }
                            Spacer(Modifier.height(6.dp))
                            Text(device.name, style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                            Spacer(Modifier.height(2.dp))
                            Text(
                                "${device.address} · RSSI ${device.rssi} dBm",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextMuted
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        when {
                            isR1Connected -> {
                                ActionButton(text = "Disconnect", onClick = { controller.disconnectRing() })
                            }
                            device.family == DeviceFamily.R1 -> {
                                PrimaryButton(text = "Connect", onClick = { controller.connectRing(device) })
                            }
                            isG2Connected -> {
                                ActionButton(text = "Disconnect", onClick = { controller.disconnectG2() })
                            }
                            device.family == DeviceFamily.G2 -> {
                                PrimaryButton(text = "Connect", onClick = { controller.connectG2(device) })
                            }
                            else -> {}
                        }
                    }
                }
            }
        }

        PanelCard {
            Text("Connection guide", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
            Spacer(Modifier.height(6.dp))
            Text(
                "• For G2, the right (R) lens is the main command channel. Selecting the left (L) lens still connects to the R lens of the same pair when it is visible; the L lens connects automatically as an auxiliary link for the microphone stream (6450/6402).\n" +
                    "• The R1 ring is a separate BLE device. Connected alongside G2, it provides ring status (heart rate, steps, battery) and relays G2 events.\n" +
                    "• Unpairing, factory reset, RING_INFO, R1 binding, and sample notifications are managed in the Tools tab.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }
    }
}
