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
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.model.G2Settings
import com.even.kotlin.model.G2State
import com.even.kotlin.protocol.ShortcutApp
import com.even.kotlin.ui.components.ActionButton
import com.even.kotlin.ui.components.ActionGrid
import com.even.kotlin.ui.components.ChoiceChips
import com.even.kotlin.ui.components.DividerLine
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
fun SettingsScreen(state: EvenUiState, controller: EvenBleController, modifier: Modifier = Modifier) {
    val hasG2 = state.g2.endpoint.name != null
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Settings",
            subtitle = "Control Even G2 brightness, silent mode, wear detection, head-up, display position, units/format, and shortcuts."
        )
        if (!hasG2) {
            PanelCard {
                Text("No devices connected", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Spacer(Modifier.height(4.dp))
                Text("Connect Even G2 from the Devices tab to see settings.", style = MaterialTheme.typography.bodyMedium, color = TextMuted)
            }
        }
        if (hasG2) {
            G2SettingsSection(state.g2, controller)
        }
    }
}

@Composable
private fun StepperRow(
    title: String,
    value: Int,
    range: IntRange,
    enabled: Boolean,
    onChange: (Int) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = if (enabled) TextPrimary else TextMuted)
            Text("Current value: $value", style = MaterialTheme.typography.bodySmall, color = TextMuted)
        }
        ActionButton(
            text = "−",
            modifier = Modifier.width(52.dp),
            enabled = enabled && value > range.first,
            onClick = { onChange((value - 1).coerceIn(range.first, range.last)) }
        )
        Spacer(Modifier.width(8.dp))
        ActionButton(
            text = "+",
            modifier = Modifier.width(52.dp),
            enabled = enabled && value < range.last,
            onClick = { onChange((value + 1).coerceIn(range.first, range.last)) }
        )
    }
}

@Composable
private fun G2SettingsSection(g2: G2State, controller: EvenBleController) {
    val enabled = g2.ready
    val s: G2Settings = g2.settings
    var pendingAction by remember { mutableStateOf<String?>(null) }

    PanelCard(accent = Mint) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Even G2 settings", style = MaterialTheme.typography.titleLarge, color = TextPrimary)
                Text(g2.endpoint.name ?: "", style = MaterialTheme.typography.bodySmall, color = TextMuted)
            }
            Pill(if (enabled) "Ready" else "Idle", if (enabled) Mint else Amber)
        }
        if (!enabled) {
            Spacer(Modifier.height(8.dp))
            Text(
                "Settings can be sent once authentication and the command channel are ready. Check authentication status in the Status tab.",
                style = MaterialTheme.typography.bodySmall,
                color = Amber
            )
        }
        DividerLine()

        SectionTitle("Display")
        SettingSlider(
            title = "Brightness",
            value = s.brightness ?: 50,
            range = 2..100,
            enabled = enabled,
            valueSuffix = "%",
            onCommit = { controller.g2SetBrightness(it, null) }
        )
        SwitchRow(
            title = "Auto brightness",
            subtitle = "Adjust to ambient light",
            checked = s.autoBrightness ?: false,
            enabled = enabled,
            onCheckedChange = { controller.g2SetAutoBrightness(it) }
        )
        DividerLine()

        SectionTitle("Behavior / Wear")
        SwitchRow(
            title = "Silent mode",
            subtitle = "Turns off notifications and vibration",
            checked = s.silentMode ?: false,
            enabled = enabled,
            onCheckedChange = { controller.g2SetSilentMode(it) }
        )
        SwitchRow(
            title = "Wear detection",
            subtitle = "Turns off the display and saves power when removed",
            checked = s.wearDetection ?: true,
            enabled = enabled,
            onCheckedChange = { controller.g2SetWearDetection(it) }
        )
        DividerLine()

        SectionTitle("Head-up")
        SwitchRow(
            title = "Head-up display",
            subtitle = "Shows when you look up",
            checked = s.headUpSwitch ?: false,
            enabled = enabled,
            onCheckedChange = { controller.g2SetHeadUp(it, null) }
        )
        SettingSlider(
            title = "Head-up angle",
            value = s.headUpAngle ?: 30,
            range = 0..60,
            enabled = enabled,
            valueSuffix = "°",
            onCommit = { controller.g2SetHeadUp(null, it) }
        )
        SwitchRow(
            title = "Head-up calibration mode",
            subtitle = "Calibrates the current pose as the reference angle",
            checked = s.headUpCalibrationSwitch ?: false,
            enabled = enabled,
            onCheckedChange = { controller.g2SetHeadUpCalibration(it) }
        )
        DividerLine()

        SectionTitle("Display position / Page")
        SettingSlider(
            title = "X coordinate level",
            value = s.xCoordinate ?: 0,
            range = 0..10,
            enabled = enabled,
            onCommit = { controller.g2SetXCoordinate(it) }
        )
        SettingSlider(
            title = "Y coordinate level",
            value = s.yCoordinate ?: 0,
            range = 0..10,
            enabled = enabled,
            onCommit = { controller.g2SetYCoordinate(it) }
        )
        StepperRow(
            title = "App page",
            value = s.appPage ?: 0,
            range = 0..10,
            enabled = enabled,
            onChange = { controller.g2SetAppPage(it) }
        )
        DividerLine()

        SectionTitle("Buttons / Shortcuts")
        Text("Glasses button shortcut app", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(6.dp))
        ChoiceChips(
            options = ShortcutApp.labels,
            selected = s.shortcutGlassesApp,
            enabled = enabled,
            onSelect = { controller.g2SetShortcutGlasses(it) }
        )
        Spacer(Modifier.height(10.dp))
        Text("Ring button shortcut app", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(6.dp))
        ChoiceChips(
            options = ShortcutApp.labels,
            selected = s.shortcutRingApp,
            enabled = enabled,
            onSelect = { controller.g2SetShortcutRing(it, s.shortcutRingDisplayOff) }
        )
        SwitchRow(
            title = "Turn off display when running shortcut",
            subtitle = if (s.shortcutRingApp == null) "Select a ring shortcut app first" else null,
            checked = s.shortcutRingDisplayOff ?: false,
            enabled = enabled && s.shortcutRingApp != null,
            onCheckedChange = { checked -> s.shortcutRingApp?.let { controller.g2SetShortcutRing(it, checked) } }
        )
        Spacer(Modifier.height(10.dp))
        Text("Dominant hand", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(4.dp))
        ChoiceChips(
            options = listOf(0 to "Left hand", 1 to "Right hand"),
            selected = s.dominantHand,
            enabled = enabled,
            onSelect = { controller.g2SetDominantHand(it) }
        )
        DividerLine()

        SectionTitle("Units / Format")
        Text("Temperature unit", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(4.dp))
        ChoiceChips(
            options = listOf(1 to "Celsius (°C)", 2 to "Fahrenheit (°F)"),
            selected = s.temperatureUnit,
            enabled = enabled,
            onSelect = {
                controller.g2SetUniverse(
                    s.unitFormat ?: 0, s.distanceUnit ?: 0, s.timeFormat ?: 0,
                    s.dateFormat ?: 0, it
                )
            }
        )
        Spacer(Modifier.height(10.dp))
        Text("Time format", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(4.dp))
        ChoiceChips(
            options = listOf(0 to "24-hour", 1 to "12-hour"),
            selected = s.timeFormat,
            enabled = enabled,
            onSelect = {
                controller.g2SetUniverse(
                    s.unitFormat ?: 0, s.distanceUnit ?: 0, it,
                    s.dateFormat ?: 0, s.temperatureUnit ?: 1
                )
            }
        )
        Spacer(Modifier.height(10.dp))
        Text("Distance unit (firmware value)", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(4.dp))
        ChoiceChips(
            options = listOf(0 to "Value 0", 1 to "Value 1", 2 to "Value 2"),
            selected = s.distanceUnit,
            enabled = enabled,
            onSelect = {
                controller.g2SetUniverse(
                    s.unitFormat ?: 0, it, s.timeFormat ?: 0,
                    s.dateFormat ?: 0, s.temperatureUnit ?: 1
                )
            }
        )
        Spacer(Modifier.height(10.dp))
        Text("Date format (firmware value)", style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
        Spacer(Modifier.height(4.dp))
        ChoiceChips(
            options = listOf(0 to "Value 0", 1 to "Value 1", 2 to "Value 2"),
            selected = s.dateFormat,
            enabled = enabled,
            onSelect = {
                controller.g2SetUniverse(
                    s.unitFormat ?: 0, s.distanceUnit ?: 0, s.timeFormat ?: 0,
                    it, s.temperatureUnit ?: 1
                )
            }
        )
        Spacer(Modifier.height(4.dp))
        Text(
            "The exact enum names for unit, distance, and date format are not in the AOT snapshot, so raw schema integer values are shown. " +
                "Temperature uses the official TemperatureUnit(1=°C, 2=°F).",
            style = MaterialTheme.typography.bodySmall,
            color = TextMuted
        )
        DividerLine()

        SectionTitle("Advanced")
        ActionGrid(
            actions = listOf(
                "Quick restart" to { pendingAction = "quick" },
                "Factory reset" to { pendingAction = "factory" },
                "Unpair" to { pendingAction = "unpair" },
                "Reload settings" to { controller.g2RefreshConfig() },
                "Send RING_INFO" to { controller.g2SendRingInfo() },
                "Unpair R1" to { controller.ringUnpair() }
            ),
            enabled = enabled
        )
    }

    if (pendingAction != null) {
        val title = when (pendingAction) {
            "quick" -> "Quickly restart the glasses?"
            "factory" -> "Run factory reset?"
            else -> "Unpair the glasses?"
        }
        val body = when (pendingAction) {
            "quick" -> "Sends the DevCfg QuickRestart command."
            "factory" -> "The glasses' user settings will be reset."
            else -> "Saved pairing information on the glasses will be deleted."
        }
        AlertDialog(
            onDismissRequest = { pendingAction = null },
            title = { Text(title) },
            text = { Text(body) },
            confirmButton = {
                TextButton(onClick = {
                    when (pendingAction) {
                        "quick" -> controller.g2QuickRestart()
                        "factory" -> controller.g2RestoreFactory()
                        "unpair" -> controller.g2UnpairGlasses()
                    }
                    pendingAction = null
                }) { Text("Run") }
            },
            dismissButton = {
                TextButton(onClick = { pendingAction = null }) { Text("Cancel") }
            }
        )
    }
}
