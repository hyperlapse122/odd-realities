package com.even.kotlin.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.even.kotlin.ui.components.CodeBlock
import com.even.kotlin.ui.components.DividerLine
import com.even.kotlin.ui.components.InfoRow
import com.even.kotlin.ui.components.PanelCard
import com.even.kotlin.ui.components.Pill
import com.even.kotlin.ui.components.ScreenHeader
import com.even.kotlin.ui.components.SectionTitle
import com.even.kotlin.ui.theme.Amber
import com.even.kotlin.ui.theme.Mint
import com.even.kotlin.ui.theme.TextMuted
import com.even.kotlin.ui.theme.TextPrimary

@Composable
fun InfoScreen(modifier: Modifier = Modifier) {
    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        ScreenHeader(
            title = "Info",
            subtitle = "Even Realities 2.5.0 and 2.5.1 protocol summary"
        )

        PanelCard(accent = Mint) {
            Text("Even Kotlin", style = MaterialTheme.typography.titleLarge, color = TextPrimary)
            Spacer(Modifier.height(4.dp))
            Text(
                "An independent companion app for Even Realities G2/R1 built with pure Kotlin + Jetpack Compose, without a Flutter/Dart runtime. " +
                    "It implements settings control and BLE communication (frames, protocol messages, and screen text) directly.",
                style = MaterialTheme.typography.bodyMedium,
                color = TextMuted
            )
            Spacer(Modifier.height(10.dp))
            InfoRow("Original app", "com.even.sg 2.5.0 (250) and 2.5.1 (251)")
            InfoRow("Min SDK / target", "28 / 36")
            InfoRow("Language", "Kotlin (0 Java sources)")
            InfoRow("UI", "Jetpack Compose + Material 3")
        }

        PanelCard {
            SectionTitle("Analysis pipeline")
            InfoRow("APK splits", "base + arm64_v8a + locale splits (app bundle)")
            InfoRow("DEX", "jadx 1.5.2 — Kotlin, ezw_ble, okhttp, protobuf")
            InfoRow("Dart AOT", "blutter 3.11.5 — 362 messages, 1,318 fields in 2.5.0 and 1,320 in 2.5.1")
            InfoRow("Native", "Ghidra 12.2 — libehpk, libmmkv, libeven(headless)")
            InfoRow("References", "Cross-checked against public G2CC and g2-kit-unofficial protocol/capture notes")
            Spacer(Modifier.height(6.dp))
            Text(
                "The protobuf schema was extracted automatically from the BuilderInfo call contexts dumped by blutter, " +
                    "and the AA frame CRC, chunk splitting, and session order were verified in EvenBleTransport/ble_g2_service asm.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
        }

        PanelCard(accent = Mint) {
            SectionTitle("Even G2 protocol")
            CodeBlock(
                "GATT Svc 00002760-08c2-11e1-9073-0e8ac72e5450\n" +
                    "  write  00002760-...-5401 (Write Without Response)\n" +
                    "  notify 00002760-...-5402 (CCCD 0x0100)\n\n" +
                    "AA 21 <seq> <len> <tot> <ser> <svc> <flags> | payload | CRC16-LE (last packet)\n" +
                    "flags=0x20 (syncBoth), heartbeat=0x00, notify=0x01\n" +
                    "CRC-16/CCITT-FALSE init 0xFFFF poly 0x1021, over the full payload\n" +
                    "Chunks: max = MTU-15, final threshold = MTU-17 (MTU 247 → 232/230)"
            )
            Spacer(Modifier.height(8.dp))
            Text(
                "Connection order: GATT connect → MTU 247 → enable notifications → AuthMgr(cmd 4) → auth notification → " +
                    "PipeRoleChange(cmd 5, RIGHT) → TimeSync(cmd 128) → config request(cmd 2) → 15-second heartbeat(cmd 14).",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
            Spacer(Modifier.height(8.dp))
            InfoRow("0x80 DevCfg", "Auth 4 · PipeRole 5 · Unpair 9 · Restore 13 · Heartbeat 14 · Restart 15 · TimeSync 128 · HBReport 132")
            InfoRow("0x09 Settings", "cmd 1 write (info) · cmd 2 read (request) · cmd 4 response")
            InfoRow("0xE0 EvenHub", "0 create · 3 image · 5 text · 7 rebuild · 9 shutdown · 12 heartbeat · 15 audio ctrl · 19 IMU · 23 menu subitem")
            InfoRow("0x07 Even AI", "1 ctrl · 2 vad · 3 ask · 4 analyse · 5 reply · 6 skill · 8 event · 9 heartbeat · 10 config · 11 home · 12 history")
            InfoRow("0x91 Ring relay", "R1 events/raw data via G2 (event 1 · rawData 2)")
        }

        PanelCard(accent = Amber) {
            SectionTitle("Even R1 ring protocol")
            CodeBlock(
                "GATT BAE80001-4F05-4503-8E65-3AF1F7329D1F\n" +
                    "  write BAE80012 · notify BAE80013 · name EVEN R1_XXXXXX\n\n" +
                    "v2 outer: 00 <CRC32 IEEE BE of model>\n" +
                    "v2 model: 64 <moduleWire> 64 <serial u16LE> <status> <cmdWire> <subWire> <len u16LE> <CRC16 LE> <payload>\n" +
                    "status: bit0 ack/notify · bit1 set/get · bits2..3 ack code(0 ok)\n" +
                    "Init: SMP bonding → pairAuth(subWire 8, payload 01) → health/system settings status(14/15)\n" +
                    "  → timeSync(subWire 5, SET: tz i16LE + unix u32LE + 0×6) → HRV(subWire 4)\n" +
                    "  → linkToGlasses(subWire 10, reversed G2 R/L MAC 6B+6B=12B) ×2 → getAlgoKeyStatus(11)/setAlgoKey(12)\n" +
                    "health/sport: v2 cmd 1..10, GoMore local pkey + RAW merge, legacy 15B is decoder-compatible\n" +
                    "Connects alongside G2 and also parses the G2 relay (0x91)"
            )
        }

        PanelCard {
            SectionTitle("Current scope and limitations")
            Text(
                "• On-device verification with real glasses/ring hardware was not possible in this environment. The protocol is based on the official app's asm/jadx, Ghidra, and public capture documents.\n" +
                    "• G2 connects the R lens as the command channel and the L lens as an auxiliary connection to receive the 6450/6402 microphone stream. The R1 ring connects simultaneously over separate BLE.\n" +
                    "• Even AI matches the real protocol (0x07) and flow (wake → VAD/question → Ask/Analyse/Reply → heartbeat), but replies are mock replies inside the app. No cloud AI/ASR server or account/sign-in is used; it is replaced by a local mock inside the app.\n" +
                    "• The glasses microphone LC3 stream is received on the L lens 6450/6402 and decoded to PCM via liblc3 JNI. ASR replies are mock replies inside the app.\n" +
                    "• G1 (Even G1) support is excluded; the focus is G2/R1.\n" +
                    "• Notifications: G2 primarily uses the official efs_transmit (0xC4/0xC5/0xC6) JSON file notification and falls back to the EvenHub overlay only on failure.\n" +
                    "• Allowing Android notification access (NotificationListenerService) forwards phone notifications to G2, and sample notification sending is also provided.\n" +
                    "• External APIs such as account/translation/notes/quick list/weather/calendar are local mocks. G2 settings, ring info, and unpairing are implemented.\n" +
                    "• R1 GoMore runs without a server/API using a locally embedded 64-character pkey, in-app health data (immediate display, health_ready.json export) + R1 RAW analysis. The pairDelete wire (19)/deleteRingInfo (132) and daily/sleep health layouts are documented, and the example keeps some raw display. The ring provides SMP+pairAuth local authentication, v2 initialization/command/push parsers, and G2 RING_INFO/UNPAIR (dev=RING) binding management.\n" +
                    "• Some G2 unit/distance/date formats expose schema integer values directly because AOT snapshots lack enum names. Unconfirmed ranges in settings values are provisional mappings based on the official app's naming and captures.\n" +
                    "• The raw frame console lets you verify and extend the protocol directly.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
            DividerLine()
            Text(
                "References: repository knowledge/docs/protocols/, knowledge/specs/proto/, knowledge/docs/analysis/, knowledge/analysis/ghidra/.",
                style = MaterialTheme.typography.bodySmall,
                color = TextMuted
            )
            Spacer(Modifier.height(8.dp))
            Pill("See knowledge/analysis/ for analysis artifacts", Mint)
        }
    }
}
