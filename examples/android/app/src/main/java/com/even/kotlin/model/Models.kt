package com.even.kotlin.model

enum class DeviceFamily(val label: String) {
    G2("Even G2"),
    R1("Even R1"),
    UNKNOWN("Other")
}

enum class Side(val label: String) {
    LEFT("Left"),
    RIGHT("Right")
}

data class ScannedDevice(
    val name: String,
    val address: String,
    val rssi: Int,
    val family: DeviceFamily,
    val side: Side?,
    val pairKey: String
)

data class EndpointStatus(
    val address: String? = null,
    val name: String? = null,
    val stage: String = "Disconnected",
    val connected: Boolean = false,
    val gattReady: Boolean = false,
    val mtu: Int = 0,
    val error: String? = null
)

data class OfflinePairingUiState(
    val active: Boolean = false,
    val status: String = "Idle",
    val g2Ready: Boolean = false,
    val r1Ready: Boolean = false,
    val r1Bonded: Boolean = false,
    val step: String = ""
)


data class G2Settings(
    val brightness: Int? = null,
    val autoBrightness: Boolean? = null,
    val autoBrightnessLevel: Int? = null,
    val xCoordinate: Int? = null,
    val yCoordinate: Int? = null,
    val headUpSwitch: Boolean? = null,
    val headUpAngle: Int? = null,
    val headUpCalibrationSwitch: Boolean? = null,
    val headUpCalibration: Int? = null,
    val wearDetection: Boolean? = null,
    val silentMode: Boolean? = null,
    val appPage: Int? = null,
    val leftCalibration: Int? = null,
    val rightCalibration: Int? = null,
    val unreadMessages: Int? = null,
    val shortcutGlassesApp: Int? = null,
    val dominantHand: Int? = null,
    val unitFormat: Int? = null,
    val distanceUnit: Int? = null,
    val timeFormat: Int? = null,
    val dateFormat: Int? = null,
    val temperatureUnit: Int? = null,
    val shortcutRingApp: Int? = null,
    val shortcutRingDisplayOff: Boolean? = null
)

data class G2State(
    val endpoint: EndpointStatus = EndpointStatus(),
    val authorized: Boolean = false,
    val ready: Boolean = false,
    val firmwareLeft: String? = null,
    val firmwareRight: String? = null,
    val battery: Int? = null,
    val charging: Boolean? = null,
    val leftSoc: Int? = null,
    val rightSoc: Int? = null,
    val lastHeartbeatSentAt: Long? = null,
    val lastHeartbeatUtc: Long? = null,
    val settings: G2Settings = G2Settings(),
    val pageOpen: Boolean = false,
    val lastEvenHubError: String? = null,
    val lastSettingResponse: String? = null,
    // Left arm (auxiliary connection): owns the 6450/6402 mic stream and can render the left lens.
    val leftAddress: String? = null,
    val leftConnected: Boolean = false,
    val leftStage: String = "Disconnected",
    val leftMtu: Int = 0,
    // Glasses mic LC3 stream (205-byte unframed notifications on L arm 6402 after AudioCtrCmd enable).
    val micStreaming: Boolean = false,
    val micPackets: Int = 0,
    val micBytes: Long = 0,
    val micLastSeq: Int? = null,
    val micDropped: Int = 0,
    val micResets: Int = 0,
    val micLastHex: String = "",
    val micLastAt: String? = null,
    val micPcmBytes: Long = 0,
    val micPcmFrames: Int = 0,
    val micPcmLastHex: String = "",
    val micPcmError: String? = null,
    // Even AI (mock session, protocol is real service 0x07).
    val evenAiVoiceEnabled: Boolean = false,
    val evenAiActive: Boolean = false,
    val evenAiStatus: String = "Idle",
    val evenAiLastQuestion: String? = null,
    val evenAiLastAnswer: String? = null,
    val evenAiLastEvent: String? = null,
    val evenAiTrigger: String? = null,
    val evenAiError: String? = null,
    val evenAiAgents: List<String> = emptyList(),
    val evenAiCurrentAgent: String? = null,
    // 2.5.0 Even AI HISTORY (command 12 / field 16)
    val evenAiHistoryRecords: List<EvenAiHistoryRecordUi> = emptyList(),
    val evenAiHistoryStatus: String? = null,
    val evenAiHistoryPageInfo: String? = null,
    val evenAiLastHistoryRequestId: Int? = null,
    // 2.5.0 Even AI SKILL (command 6 / field 8) + action confirm/timeout/cancel
    val evenAiSkills: List<EvenAiSkillUi> = emptyList(),
    val evenAiSelectedSkill: EvenAiSkillUi? = null,
    val evenAiSkillEvent: String? = null,
    val evenAiLastSuggestionId: Int? = null
)

data class EvenAiHistoryRecordUi(
    val id: Int,
    val createdAtUtcS: Long,
    val ask: String,
    val reply: String,
    val timeText: String = "",
    val topicTitle: String = "",
    val skillName: String? = null,
    val agentName: String? = null,
    val directionText: String = ""
)

data class EvenAiSkillUi(
    val instanceId: Int,
    val skillId: Int,
    val skillName: String,
    val text: String = "",
    val primaryText: String = "",
    val secondaryText: String = "",
    val actions: List<Pair<Int, String>> = emptyList(),
    val focusedActionId: Int = 0,
    val selectionMode: Int = 0,
    val selectedActionIds: List<Int> = emptyList(),
    val minSelectionCount: Int = 0,
    val maxSelectionCount: Int = 0,
    val resultText: String = "",
    val textItems: List<String> = emptyList(),
    val secondaryTexts: List<String> = emptyList(),
    val todoItems: List<Pair<String, Boolean>> = emptyList(),
    val calendarItems: List<String> = emptyList(),
    val featureId: Int? = null,
    val featureName: String? = null,
    val featurePrimary: String = "",
    val featureSecondary: String = "",
    val brightnessPercent: Int? = null,
    val distance: Int? = null,
    val heightLevel: Int? = null,
    val valueResultText: String = "",
    val fTextEnd: Int = 0,
    val active: Boolean = true,
    val updatedAt: String = ""
)

data class R1State(
    val endpoint: EndpointStatus = EndpointStatus(),
    val ready: Boolean = false,
    val seq: Int = 0,
    val pairAuthSent: Boolean = false,
    val firmwareHw: String? = null,
    val firmwareSw: String? = null,
    val serial: String? = null,
    val battery: Int? = null,
    val charging: Boolean? = null,
    val hr: Int? = null,
    val spo2: Int? = null,
    val hrv: Int? = null,
    val steps: Int? = null,
    val temp: Int? = null,
    val lastHealthAt: String? = null,
    val linkedToGlasses: Boolean = false,
    val config1: String? = null,
    val config2: String? = null,
    val rawPackets: Int = 0,
    val lastSummary: String? = null,
    val actKcal: Int? = null,
    val allKcal: Int? = null,
    val hrTimestamp: Long? = null,
    val spo2Timestamp: Long? = null,
    val hrvTimestamp: Long? = null,
    val tempTimestamp: Long? = null,
    val stepsTimestamp: Long? = null,
    val lastEvent: String? = null,
    val lastEventParam: Int? = null,
    val multiRaw: String? = null,
    val sleepGrade: String? = null,
    val sleepAwakeSec: Int? = null,
    val sleepAsleepSec: Int? = null,
    val sportActive: Boolean = false,
    val sportType: Int? = null,
    val phoneBattery: Int? = null,
    val phoneCharging: Boolean? = null,
    // GoMore algorithm licence (R1 system cmd: getAlgoKeyStatus / setAlgoKey)
    val goMoreKeyStatus: Int? = null,
    val goMoreUuid: String? = null,
    val goMorePkeyApplied: Boolean? = null,
    val goMorePkeySource: String? = null,
    val goMorePkeyPreview: String? = null,
    val goMoreState: String? = null,
    val goMoreLastUpdated: String? = null,
    val goMoreHealthRefresh: String? = null,
    val goMoreLocalActive: Boolean = false,
    val goMoreRawCount: Int = 0,
    val goMoreRawExportPath: String? = null,
    val goMoreReadyExportPath: String? = null,
    // R1 v2 health time series (health/sport modules)
    val healthFrames: List<R1HealthFrameUi> = emptyList(),
    val healthSyncStatus: String? = null,
    val sleepNights: List<R1SleepNightUi> = emptyList(),
    val sportSessions: List<R1SportSessionUi> = emptyList(),
    val skinTempSeries: List<R1SeriesPointUi> = emptyList(),
    val spo2Series: List<R1SeriesPointUi> = emptyList(),
    val hrvSeries: List<R1SeriesPointUi> = emptyList(),
    val hrSeries: List<R1SeriesPointUi> = emptyList()
)

data class R1HealthFrameUi(
    val time: String,
    val metric: String,
    val summary: String,
    val hex: String,
    val values: Map<String, Int> = emptyMap(),
    val epochMs: Long = 0L,
    val moduleWire: Int = 0,
    val cmdWire: Int = 0,
    val subWire: Int = 0,
    val status: Int = 0
)

data class R1SleepNightUi(
    val date: String, val totalMin: Int, val deepMin: Int, val remMin: Int, val lightMin: Int,
    val wakeMin: Int, val score: Int, val hrAvg: Int, val hrvAvg: Int, val tempAvg: Double
)

data class R1SportSessionUi(
    val startedAt: String, val type: String, val durationSec: Int, val distanceM: Int,
    val calories: Int, val avgHr: Int, val state: String
)

data class R1SeriesPointUi(val at: String, val value: Double, val unit: String)

data class LogEntry(
    val id: Long,
    val time: String,
    val dir: String,
    val tag: String,
    val summary: String,
    val hex: String
)

data class NotificationPrefs(
    val enabled: Boolean = true,
    val autoDisplay: Boolean = true,
    val durationSec: Int = 8,
    val avoidDisturb: Boolean = false,
    val forwardIncoming: Boolean = false
)

data class RecentNotification(
    val id: Long,
    val appName: String,
    val title: String,
    val message: String,
    val at: String
)

data class MockNote(
    val id: Long,
    val title: String,
    val body: String
)

data class MockQuickItem(
    val id: Long,
    val text: String,
    val done: Boolean = false
)

data class MockWeather(
    val city: String,
    val tempC: Int,
    val condition: String,
    val icon: Int
)

data class MockCalendarEvent(
    val title: String,
    val time: String,
    val location: String
)

data class TranslationState(
    val input: String,
    val output: String,
    val target: String
)

// ---- G2 mini-app / service UI state ----

data class TranslateSessionState(
    val active: Boolean = false,
    val paused: Boolean = false,
    val status: String = "Idle",
    val languagePair: String = "en-ja",
    val useAudio: Boolean = true,
    val lastSrc: String? = null,
    val lastDst: String? = null,
    val lastError: String? = null
)

data class NoteListEntryUi(
    val noteId: String,
    val title: String,
    val displayTime: String = "",
    val pinned: Boolean = false,
    val summary: String = ""
)

data class NotePageUi(
    val noteId: String,
    val pageId: Int,
    val startLine: Int,
    val text: String
)

data class NoteAppState(
    val active: Boolean = false,
    val status: String = "Idle",
    val items: List<NoteListEntryUi> = emptyList(),
    val selectedTitle: String? = null,
    val selectedNoteId: String? = null,
    val totalPages: Int = 0,
    val totalLines: Int = 0,
    val currentPage: Int = 0,
    val currentText: String = "",
    val draft: String = "",
    val error: String? = null
)

data class QuicklistAppState(
    val active: Boolean = false,
    val status: String = "Idle",
    val resultText: String? = null,
    val asrText: String? = null,
    val lastEvent: String? = null,
    val error: String? = null
)

data class HealthMetricUi(
    val type: Int,
    val label: String,
    val value: Double,
    val goal: Int? = null,
    val avgValue: Double? = null,
    val duration: Int? = null,
    val trend: Int? = null,
    val minValue: Double? = null,
    val maxValue: Double? = null,
    val historyState: Int? = null,
    val updatedAt: Int? = null
)

data class SleepSegmentUi(val state: Int, val label: String, val durationSec: Int)

data class G2HealthUiState(
    val lastUpdated: String? = null,
    val single: HealthMetricUi? = null,
    val multi: List<HealthMetricUi> = emptyList(),
    val highlight: String? = null,
    val sleepGrade: String? = null,
    val sleepStart: Long? = null,
    val sleepEnd: Long? = null,
    val sleepSegments: List<SleepSegmentUi> = emptyList(),
    val lastSummary: String? = null
)

data class DashboardWidgetUi(
    val kind: String,
    val title: String,
    val lines: List<String> = emptyList()
)

data class DashboardUiState(
    val active: Boolean = false,
    val status: String = "Idle",
    val widgets: List<DashboardWidgetUi> = emptyList(),
    val lastSync: String? = null,
    val deviceState: String? = null,
    val error: String? = null,
    // DashboardExt (0x1F) layout upload / editing
    val extInfoStatus: String? = null,
    val extFileExists: Boolean? = null,
    val extVersion: String? = null,
    val extHash: String? = null,
    val extUploadStatus: String? = null,
    val extUploadProgress: Int = 0,
    val extSessionId: Int? = null,
    val extFragments: Int = 0,
    val extLastFileSize: Int = 0,
    val extPos: Int = 1,
    val extWidgets: List<Int> = listOf(0, 2, 3, 4, 6, 7),
    val extUserExtName: String = "Custom widget",
    val extUserExtIndex: Int = 0,
    val extMini: Boolean = true,
    val extLayoutX: Int = 0,
    val extLayoutY: Int = 0,
    val extLayoutHeight: Int = 32,
    val extLayoutLength: Int = 144
)

data class TelepromptUiState(
    val active: Boolean = false,
    val playing: Boolean = false,
    val status: String = "Idle",
    val title: String = "",
    val text: String = "",
    val page: Int = 0,
    val totalPages: Int = 0,
    val scrollMode: Int = 0,
    val files: List<Pair<String, String>> = emptyList(),
    val error: String? = null
)

data class TranscribeUiState(
    val active: Boolean = false,
    val paused: Boolean = false,
    val status: String = "Idle",
    val text: String = "",
    val lastEvent: String? = null,
    val error: String? = null
)

data class ConversateTurnUi(val speaker: String, val text: String)

data class ConversateUiState(
    val active: Boolean = false,
    val paused: Boolean = false,
    val status: String = "Idle",
    val turns: List<ConversateTurnUi> = emptyList(),
    val tags: List<String> = emptyList(),
    val summary: String? = null,
    val mode: Int? = null,
    val error: String? = null
)

data class NavigationUiState(
    val active: Boolean = false,
    val status: String = "Idle",
    val destination: String? = null,
    val instruction: String? = null,
    val distance: String? = null,
    val transportMode: Int? = null,
    val compass: Int? = null,
    val error: String? = null
)

data class TerminalLineUi(val kind: String, val text: String, val time: String = "")

data class TerminalUiState(
    val open: Boolean = false,
    val status: String = "Idle",
    val sessionId: String? = null,
    val lines: List<TerminalLineUi> = emptyList(),
    val agents: List<String> = emptyList(),
    val query: String? = null,
    val displayState: Int? = null,
    val error: String? = null
)

data class AudioReportUiState(
    val active: Boolean = false,
    val status: String = "Idle",
    val lastResult: Int? = null,
    val error: String? = null
)

data class GlassesCaseUiState(
    val soc: Int? = null,
    val chargeStatus: Int? = null,
    val lidStatus: Int? = null,
    val inCase: Int? = null,
    val errorCode: Int? = null,
    val lastAt: String? = null
)

data class EvenHubExtraState(
    val imageStatus: String = "Idle",
    val imageTiles: Int = 0,
    val imageBytes: Int = 0,
    val imageFragments: Int = 0,
    val lastAckField: Int? = null,
    val lastAckCode: Int? = null,
    val imuEnabled: Boolean = false,
    val lastImu: String? = null,
    val lastImuAt: String? = null,
    val menuOpen: Boolean = false,
    val menuTitle: String? = null,
    val menuItems: List<String> = emptyList(),
    val menuSubItem: Int? = null
)

data class FileServiceUiState(
    val status: String = "Idle",
    val lastFileType: Int? = null,
    val lastFileName: String? = null,
    val lastSize: Int? = null,
    val lastRsp: Int? = null,
    val whitelistCrc: Int? = null,
    val whitelistStatus: Int? = null,
    val whitelistDisabled: Boolean = false,
    val uploadProgress: Int = 0,
    val lastError: String? = null
)

data class OtaUiState(
    val status: String = "Idle",
    val progress: Int = 0,
    val lastRsp: Int? = null,
    val lastError: String? = null,
    val target: String? = null,
    val version: String? = null
)

data class SyncInfoUiState(
    val backgroundAppId: Int? = null,
    val foregroundAppId: Int? = null,
    val languageIndex: Int? = null,
    val dashboardAutoClose: Int? = null
)

data class MenuEntryUi(val itemType: Int, val iconNum: Int, val name: String, val appId: Int)

data class MenuAppState(
    val items: List<MenuEntryUi> = emptyList(),
    val lastResp: Int? = null,
    val status: String = "Idle"
)

data class OnboardingUiState(
    val processId: Int? = null,
    val subProcessId: Int? = null,
    val event: Int? = null,
    val eventParam: Int? = null,
    val status: String = "Idle"
)


data class G2MiniAppsState(
    val translate: TranslateSessionState = TranslateSessionState(),
    val note: NoteAppState = NoteAppState(),
    val quicklist: QuicklistAppState = QuicklistAppState(),
    val health: G2HealthUiState = G2HealthUiState(),
    val dashboard: DashboardUiState = DashboardUiState(),
    val teleprompt: TelepromptUiState = TelepromptUiState(),
    val transcribe: TranscribeUiState = TranscribeUiState(),
    val conversate: ConversateUiState = ConversateUiState(),
    val navigation: NavigationUiState = NavigationUiState(),
    val terminal: TerminalUiState = TerminalUiState(),
    val audioReport: AudioReportUiState = AudioReportUiState(),
    val glassesCase: GlassesCaseUiState = GlassesCaseUiState(),
    val evenHub: EvenHubExtraState = EvenHubExtraState(),
    val fileService: FileServiceUiState = FileServiceUiState(),
    val ota: OtaUiState = OtaUiState(),
    val syncInfo: SyncInfoUiState = SyncInfoUiState(),
    val menu: MenuAppState = MenuAppState(),
    val onboarding: OnboardingUiState = OnboardingUiState()
)

data class EvenUiState(
    val permissionsGranted: Boolean = false,
    val bluetoothEnabled: Boolean = false,
    val isScanning: Boolean = false,
    val devices: List<ScannedDevice> = emptyList(),
    val g2: G2State = G2State(),
    val r1: R1State = R1State(),
    val notificationPrefs: NotificationPrefs = NotificationPrefs(),
    val recentNotifications: List<RecentNotification> = emptyList(),
    val notes: List<MockNote> = emptyList(),
    val quicklist: List<MockQuickItem> = emptyList(),
    val weather: MockWeather = MockWeather("Seoul", 22, "Clear", 0),
    val events: List<MockCalendarEvent> = emptyList(),
    val lastTranslation: TranslationState? = null,
    val lastNotificationId: Long? = null,
    val apps: G2MiniAppsState = G2MiniAppsState(),
    val bleBridgeRunning: Boolean = false,
    val bleBridgePort: Int = 8765,
    val bleBridgeClients: Int = 0,
    val bleBridgeError: String? = null,
    val offlinePairing: OfflinePairingUiState = OfflinePairingUiState(),
    val logs: List<LogEntry> = emptyList()
)
