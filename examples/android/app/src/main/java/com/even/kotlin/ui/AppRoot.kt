package com.even.kotlin.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.even.kotlin.ble.EvenBleController
import com.even.kotlin.ui.screens.AiScreen
import com.even.kotlin.ui.screens.ConsoleScreen
import com.even.kotlin.ui.screens.DashboardScreen
import com.even.kotlin.ui.screens.DevicesScreen
import com.even.kotlin.ui.screens.GlassAppsScreen
import com.even.kotlin.ui.screens.InfoScreen
import com.even.kotlin.ui.screens.SettingsScreen
import com.even.kotlin.ui.screens.ToolsScreen
import com.even.kotlin.ui.theme.EvenTheme
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.Panel
import com.even.kotlin.ui.theme.PanelBorder
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary

private data class TabSpec(val label: String, val glyph: String)

private val TABS = listOf(
    TabSpec("Devices", "⌕"),
    TabSpec("Status", "◉"),
    TabSpec("AI", "✦"),
    TabSpec("Apps", "▦"),
    TabSpec("Tools", "⚒"),
    TabSpec("Settings", "⚙"),
    TabSpec("Console", "▤"),
    TabSpec("Info", "ⓘ")
)

@Composable
fun AppRoot(controller: EvenBleController) {
    EvenTheme {
        val state by controller.state.collectAsState()
        var tab by rememberSaveable { mutableIntStateOf(0) }

        Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            Scaffold(
                containerColor = MaterialTheme.colorScheme.background,
                contentWindowInsets = WindowInsets.safeDrawing,
                bottomBar = {
                    NavigationBar(containerColor = Panel, tonalElevation = 0.dp) {
                        TABS.forEachIndexed { index, spec ->
                            NavigationBarItem(
                                selected = tab == index,
                                onClick = { tab = index },
                                icon = { Text(spec.glyph, style = MaterialTheme.typography.titleMedium) },
                                label = { Text(spec.label, style = MaterialTheme.typography.labelSmall) },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = Mint,
                                    selectedTextColor = Mint,
                                    indicatorColor = Mint.copy(alpha = 0.14f),
                                    unselectedIconColor = TextMuted,
                                    unselectedTextColor = TextMuted
                                )
                            )
                        }
                    }
                }
            ) { innerPadding ->
                Box(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
                    when (tab) {
                        0 -> DevicesScreen(state, controller)
                        1 -> DashboardScreen(state, controller)
                        2 -> AiScreen(state, controller)
                        3 -> GlassAppsScreen(state, controller)
                        4 -> ToolsScreen(state, controller)
                        5 -> SettingsScreen(state, controller)
                        6 -> ConsoleScreen(state, controller)
                        else -> InfoScreen()
                    }
                }
            }
        }
    }
}
