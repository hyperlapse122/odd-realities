package com.even.kotlin.ble

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.graphics.Bitmap
import android.content.pm.PackageManager
import android.os.Build
import android.os.Looper
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.even.kotlin.data.SettingsStore
import com.even.kotlin.debug.AdbBleBridge
import com.even.kotlin.gomore.GoMoreLocal
import com.even.kotlin.gomore.GoMoreRawStore
import java.io.File
import com.even.kotlin.debug.BridgeError
import com.even.kotlin.mock.MockBackend
import com.even.kotlin.model.DeviceClassifier
import com.even.kotlin.model.DeviceFamily
import com.even.kotlin.model.EndpointStatus
import com.even.kotlin.model.SleepSegmentUi
import com.even.kotlin.model.NoteListEntryUi
import com.even.kotlin.model.HealthMetricUi
import com.even.kotlin.model.GlassesCaseUiState
import com.even.kotlin.model.EvenUiState
import com.even.kotlin.model.G2Settings
import com.even.kotlin.model.G2State
import com.even.kotlin.model.LogEntry
import com.even.kotlin.model.TelepromptUiState
import com.even.kotlin.model.TerminalLineUi
import com.even.kotlin.model.NavigationUiState
import com.even.kotlin.model.ConversateUiState
import com.even.kotlin.model.ConversateTurnUi
import com.even.kotlin.model.TranscribeUiState
import com.even.kotlin.model.DashboardWidgetUi
import com.even.kotlin.model.MenuAppState
import com.even.kotlin.model.MockNote
import com.even.kotlin.model.OtaUiState
import com.even.kotlin.model.OfflinePairingUiState
import com.even.kotlin.model.AudioReportUiState
import com.even.kotlin.model.OnboardingUiState
import com.even.kotlin.model.MenuEntryUi
import com.even.kotlin.model.MockQuickItem
import com.even.kotlin.model.NotificationPrefs
import com.even.kotlin.model.R1State
import com.even.kotlin.model.RecentNotification
import com.even.kotlin.model.ScannedDevice
import com.even.kotlin.model.Side
import com.even.kotlin.model.TranslationState
import com.even.kotlin.protocol.AudioReportProto
import com.even.kotlin.protocol.DevCfgCmd
import com.even.kotlin.protocol.DevCfgProto
import com.even.kotlin.protocol.DeviceKind
import com.even.kotlin.protocol.EfsTransmitProto
import com.even.kotlin.protocol.EvenOta
import com.even.kotlin.protocol.EvenHubCmd
import com.even.kotlin.protocol.EvenHubEvent
import com.even.kotlin.protocol.EvenHubImage
import com.even.kotlin.protocol.EvenHubImageTile
import com.even.kotlin.protocol.NotificationFileJson
import com.even.kotlin.protocol.EvenAiCmd
import com.even.kotlin.protocol.EvenAiEventType
import com.even.kotlin.protocol.EvenAiProto
import com.even.kotlin.protocol.EvenAiPacket
import com.even.kotlin.protocol.EvenAiAgentSwitchInfo
import com.even.kotlin.protocol.EvenAiAgentSwitchResponse
import com.even.kotlin.protocol.EvenAiAgentSwitchRequest
import com.even.kotlin.protocol.EvenAiAgentMenuInfo
import com.even.kotlin.protocol.EvenAiAgentItem
import com.even.kotlin.protocol.EvenAiStatus
import com.even.kotlin.protocol.EvenAiHistory
import com.even.kotlin.protocol.EvenAiHistoryDirection
import com.even.kotlin.protocol.EvenAiHistoryPacketType
import com.even.kotlin.protocol.EvenAiHistoryPageEnd
import com.even.kotlin.protocol.EvenAiHistoryPageItem
import com.even.kotlin.protocol.EvenAiHistoryPageRequest
import com.even.kotlin.protocol.EvenAiHistoryRecord
import com.even.kotlin.protocol.EvenAiHistoryStatus
import com.even.kotlin.protocol.EvenAiHistoryTopic
import com.even.kotlin.protocol.EvenAiSkill
import com.even.kotlin.protocol.EvenAiSkillActionItem
import com.even.kotlin.protocol.EvenAiSkillActionUI
import com.even.kotlin.protocol.EvenAiSkillCalendarItem
import com.even.kotlin.protocol.EvenAiSkillFeature
import com.even.kotlin.protocol.EvenAiSkillFeatureUI
import com.even.kotlin.protocol.EvenAiSkillInfo
import com.even.kotlin.protocol.EvenAiSkillItemListUI
import com.even.kotlin.protocol.EvenAiSkillTextList
import com.even.kotlin.protocol.EvenAiSkillTodoItem
import com.even.kotlin.protocol.EvenAiSkillValueUI
import com.even.kotlin.model.EvenAiHistoryRecordUi
import com.even.kotlin.model.EvenAiSkillUi
import com.even.kotlin.protocol.EvenHubProto
import com.even.kotlin.protocol.G2Package
import com.even.kotlin.protocol.GenericDataPackage
import com.even.kotlin.protocol.GlassesCaseProto
import com.even.kotlin.protocol.HealthProto
import com.even.kotlin.protocol.NoteProto
import com.even.kotlin.protocol.ModuleConfigProto
import com.even.kotlin.protocol.QuicklistProto
import com.even.kotlin.protocol.NotificationProto
import com.even.kotlin.protocol.G2MicCodec
import com.even.kotlin.protocol.Lc3Decoder
import com.even.kotlin.protocol.RingCmd
import com.even.kotlin.protocol.RingFlags
import com.even.kotlin.protocol.R1DfuProto
import com.even.kotlin.protocol.RingPacket
import com.even.kotlin.protocol.RingProtocol
import com.even.kotlin.protocol.RingRelayProto
import com.even.kotlin.protocol.RingSub
import com.even.kotlin.protocol.RingV2
import com.even.kotlin.protocol.RingV2Codec
import com.even.kotlin.protocol.R1HealthProtocol
import com.even.kotlin.model.R1HealthFrameUi
import com.even.kotlin.model.R1SleepNightUi
import com.even.kotlin.model.R1SportSessionUi
import com.even.kotlin.model.R1SeriesPointUi
import com.even.kotlin.protocol.SyncInfoProto
import com.even.kotlin.protocol.TranslateProto
import com.even.kotlin.protocol.DashboardExtProto
import com.even.kotlin.protocol.DashboardExtLayout
import com.even.kotlin.protocol.TracepointProto
import com.even.kotlin.protocol.LoggerProto
import com.even.kotlin.protocol.OnboardingProto
import com.even.kotlin.protocol.TerminalProto
import com.even.kotlin.protocol.MenuProto
import com.even.kotlin.protocol.DashboardProto
import com.even.kotlin.protocol.NavigationProto
import com.even.kotlin.protocol.ConversateProto
import com.even.kotlin.protocol.TranscribeProto
import com.even.kotlin.protocol.TelepromptProto
import com.even.kotlin.protocol.G2FrameCodec
import com.even.kotlin.protocol.G2Message
import com.even.kotlin.protocol.G2Reassembler
import com.even.kotlin.protocol.G2SettingEvent
import com.even.kotlin.protocol.G2SettingProto
import com.even.kotlin.protocol.G2Sid
import com.even.kotlin.protocol.GlassesRole
import com.even.kotlin.protocol.Hex
import com.even.kotlin.protocol.InfoFromAppBuilder
import com.even.kotlin.protocol.ProtoReader
import com.even.kotlin.protocol.ProtoWriter
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

class EvenBleController(context: Context) {
    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val _state = MutableStateFlow(EvenUiState())
    val state: StateFlow<EvenUiState> = _state.asStateFlow()
    private val store = SettingsStore(appContext)
    private val goMoreRawStore = GoMoreRawStore(appContext.filesDir)
    private val goMoreRawMutex = Mutex()
    @Volatile private var goMoreRawGeneration = 0
    @Volatile private var goMoreRawClearBarrier: CompletableDeferred<Unit>? = null
    private var lastGoMorePkeySent: String? = null
    private val forwardedMsgIds = mutableMapOf<String, Long>()
    private val forwardedLast = mutableMapOf<String, String>()
    private var notificationCounter = 0
    private var msgIdSeq = System.currentTimeMillis() and 0xFFFFFFFFL
    private var g2NotificationOverlayJob: Job? = null
    private var lastOverlayNotificationId: Long? = null
    private var logCounter = 0L
    private var bleBridge: AdbBleBridge? = null
    private var bleBridgeGen = 0
    private val fileServiceMutex = Mutex()
    private val pendingFileResponses = mutableMapOf<Int, CompletableDeferred<EfsTransmitProto.FileResponse>>()
    private var pendingNotificationResponse: CompletableDeferred<NotificationProto.NotificationPacket>? = null
    private var pendingEvenHubAck: CompletableDeferred<EvenHubEvent>? = null
    private var pendingEvenHubAckField: Int? = null
    private var whitelistJsonCache: String? = null
    private var whitelistUploadedJson: String? = null
    private var imageSessionSeq = 100
    private var evenHubSessionSeq = 1
    private var g2FileTagCounter = 0
    private val notificationSettingsMutex = Mutex()
    private var g2NotificationSettingsJob: Job? = null
    private var telepromptSessionJob: Job? = null
    private var transcribeJob: Job? = null
    private var conversateJob: Job? = null
    private var navigationJob: Job? = null
    private var terminalJob: Job? = null
    private var telepromptPages: List<String> = emptyList()
    private var telepromptTitle: String = ""
    private var telepromptFileId: String = ""
    private var telepromptPage = 0
    private var terminalSeq = 100
    private var terminalCurrentSession = 0
    private var translateJob: Job? = null
    private var pendingAudioReportResponse: CompletableDeferred<AudioReportProto.AudioReportPacket>? = null
    private var dashboardExtWaiter: CompletableDeferred<DashboardExtProto.DashboardExtPacket>? = null
    private var dashboardExtWaiterPredicate: ((DashboardExtProto.DashboardExtPacket) -> Boolean)? = null
    private var dashboardExtUploadJob: Job? = null
    private val dashboardExtBuffered = ArrayDeque<DashboardExtProto.DashboardExtPacket>()
    private var firmwareUpdateJob: Job? = null
    private var offlinePairingJob: Job? = null
    private var offlinePairingG2Started = false
    private var offlinePairingR1Started = false
    private val timeFormat = SimpleDateFormat("HH:mm:ss.SSS", Locale.getDefault())

    init {
        val localKey = store.goMoreLocalPkey?.takeIf { RingProtocol.isValidGoMorePKey(it) }
        val localHealth = GoMoreLocal.buildOfflineHealth(
            nowSec = System.currentTimeMillis() / 1000,
            seed = localHealthSeed(),
            rawFrames = emptyList()
        )
        _state.update {
            it.copy(
                r1 = it.r1.copy(
                    healthFrames = emptyList(),
                    goMoreRawCount = 0,
                    goMoreRawExportPath = null,
                    goMoreReadyExportPath = null,
                    sleepNights = localHealth.sleepNights,
                    sportSessions = localHealth.sportSessions,
                    hrSeries = localHealth.hrSeries,
                    hrvSeries = localHealth.hrvSeries,
                    spo2Series = localHealth.spo2Series,
                    skinTempSeries = localHealth.skinTempSeries,
                    hr = localHealth.latestHr,
                    spo2 = localHealth.latestSpo2,
                    hrv = localHealth.latestHrv,
                    temp = localHealth.latestTempRaw,
                    steps = localHealth.latestSteps,
                    healthSyncStatus = localHealth.summary,
                    goMoreLocalActive = store.goMoreLocalEnabled,
                    goMorePkeyPreview = localKey?.let { k -> k.take(10) + "…" + k.takeLast(6) },
                    goMorePkeySource = if (localKey != null) "Local built-in pkey (no GoMore API)" else null,
                    goMoreState = if (store.goMoreLocalEnabled) "Local GoMore active (no API/server needed)" else "Local GoMore ready — activates on R1 connect",
                    goMoreHealthRefresh = "Loaded built-in local data at app start (${localHealth.sleepNights.size} nights, series ${localHealth.hrSeries.size}pt)"
                ),
                notificationPrefs = NotificationPrefs(
                    enabled = store.notifEnabled,
                    autoDisplay = store.notifAutoDisplay,
                    durationSec = store.notifDurationSec,
                    avoidDisturb = store.notifAvoidDisturb,
                    forwardIncoming = store.notifForwardIncoming
                ),
                notes = MockBackend.sampleNotes(),
                quicklist = MockBackend.sampleQuicklist(),
                weather = MockBackend.weather(),
                events = MockBackend.calendar(),
                apps = it.apps.copy(
                    fileService = it.apps.fileService.copy(
                        whitelistDisabled = store.notifWhitelistDisabled
                    )
                )
            )
        }
        // Load persisted RAW frames off the main thread; baseline data is already visible.
        // Guard against live frames/clear occurring while the disk snapshot is being read.
        val initGen = goMoreRawGeneration
        scope.launch(Dispatchers.IO) {
            val snapshot = goMoreRawMutex.withLock {
                val loaded = goMoreRawStore.load(200)
                Triple(loaded, goMoreRawStore.count(), store.goMoreRawExportPath?.takeIf { File(it).exists() })
            }
            val storedRaw = snapshot.first
            val storedCount = snapshot.second
            val savedExport = snapshot.third
            val savedReady = store.goMoreReadyExportPath?.takeIf { File(it).exists() }
            val h = if (storedRaw.isNotEmpty()) {
                GoMoreLocal.buildOfflineHealth(
                    nowSec = System.currentTimeMillis() / 1000,
                    seed = localHealthSeed(),
                    rawFrames = storedRaw
                )
            } else null
            _state.update { st ->
                val genSame = initGen == goMoreRawGeneration
                if (genSame && st.r1.healthFrames.isEmpty()) {
                    if (h != null) {
                        st.copy(r1 = st.r1.copy(
                            healthFrames = storedRaw,
                            goMoreRawCount = maxOf(storedCount, st.r1.goMoreRawCount),
                            goMoreRawExportPath = st.r1.goMoreRawExportPath ?: savedExport,
                            goMoreReadyExportPath = st.r1.goMoreReadyExportPath ?: savedReady,
                            sleepNights = h.sleepNights,
                            sportSessions = h.sportSessions,
                            hrSeries = h.hrSeries,
                            hrvSeries = h.hrvSeries,
                            spo2Series = h.spo2Series,
                            skinTempSeries = h.skinTempSeries,
                            hr = h.latestHr,
                            spo2 = h.latestSpo2,
                            hrv = h.latestHrv,
                            temp = h.latestTempRaw,
                            steps = h.latestSteps,
                            healthSyncStatus = h.summary,
                            goMoreHealthRefresh = "Loaded saved RAW ${storedRaw.size} frames (total ${storedCount})"
                        ))
                    } else {
                        st.copy(r1 = st.r1.copy(
                            goMoreRawCount = maxOf(st.r1.goMoreRawCount, storedCount),
                            goMoreRawExportPath = st.r1.goMoreRawExportPath ?: savedExport,
                            goMoreReadyExportPath = st.r1.goMoreReadyExportPath ?: savedReady
                        ))
                    }
                } else {
                    // Live frames or a clear happened after init started: never overwrite newer state.
                    st.copy(r1 = st.r1.copy(
                        goMoreRawCount = if (genSame) maxOf(st.r1.goMoreRawCount, storedCount) else st.r1.goMoreRawCount,
                        goMoreRawExportPath = if (genSame) st.r1.goMoreRawExportPath ?: savedExport else st.r1.goMoreRawExportPath,
                        goMoreReadyExportPath = if (genSame) st.r1.goMoreReadyExportPath ?: savedReady else st.r1.goMoreReadyExportPath
                    ))
                }
            }
        }
    }

    private fun localHealthSeed(): String = "offline-r1"

    private fun localKeySeed(): String =
        state.value.r1.goMoreUuid?.takeIf { it.isNotBlank() }
            ?: state.value.r1.serial?.takeIf { it.isNotBlank() }
            ?: "offline-r1"

    /** Fresh connection state for R1 while preserving built-in local health/GoMore/RAW data. */
    private fun freshR1WithLocalHealth(
        prev: R1State,
        address: String? = null,
        name: String? = null,
        stage: String = "Disconnected"
    ): R1State {
        val h = GoMoreLocal.buildOfflineHealth(
            nowSec = System.currentTimeMillis() / 1000,
            seed = localHealthSeed(),
            rawFrames = prev.healthFrames
        )
        return R1State(endpoint = EndpointStatus(address = address, name = name, stage = stage)).copy(
            goMoreKeyStatus = prev.goMoreKeyStatus,
            goMoreUuid = prev.goMoreUuid,
            goMorePkeyApplied = prev.goMorePkeyApplied,
            goMorePkeySource = prev.goMorePkeySource,
            goMorePkeyPreview = prev.goMorePkeyPreview,
            goMoreState = prev.goMoreState,
            goMoreLastUpdated = prev.goMoreLastUpdated,
            goMoreHealthRefresh = prev.goMoreHealthRefresh,
            goMoreLocalActive = prev.goMoreLocalActive,
            goMoreRawCount = goMoreRawStore.count().coerceAtLeast(prev.healthFrames.size),
            goMoreRawExportPath = prev.goMoreRawExportPath,
            goMoreReadyExportPath = prev.goMoreReadyExportPath,
            healthFrames = prev.healthFrames,
            healthSyncStatus = h.summary,
            sleepNights = h.sleepNights,
            sportSessions = h.sportSessions,
            hrSeries = h.hrSeries,
            hrvSeries = h.hrvSeries,
            spo2Series = h.spo2Series,
            skinTempSeries = h.skinTempSeries,
            hr = h.latestHr,
            spo2 = h.latestSpo2,
            hrv = h.latestHrv,
            temp = h.latestTempRaw,
            steps = h.latestSteps
        )
    }

    private val adapter: BluetoothAdapter?
        get() = (appContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    // ---------------- Permissions / scan ----------------

    fun requiredPermissions(): Array<String> =
        if (Build.VERSION.SDK_INT >= 31) {
            arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        } else {
            arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
        }

    fun refreshSystemState() {
        val granted = requiredPermissions().all {
            ContextCompat.checkSelfPermission(appContext, it) == PackageManager.PERMISSION_GRANTED
        }
        val enabled = try {
            if (Build.VERSION.SDK_INT >= 31 && !granted) false else adapter?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        _state.update { it.copy(permissionsGranted = granted, bluetoothEnabled = enabled) }
    }

    private var scanning = false
    private var scanTimeoutJob: Job? = null

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            val device: BluetoothDevice = result.device
            val record = result.scanRecord
            val name = (record?.deviceName ?: try {
                device.name
            } catch (_: SecurityException) {
                null
            })?.trim()
            if (name.isNullOrEmpty()) return
            val (family, side) = DeviceClassifier.classify(name)
            if (family == DeviceFamily.UNKNOWN) return
            val addr = try {
                device.address
            } catch (_: SecurityException) {
                return
            }
            val scanned = ScannedDevice(
                name = name,
                address = addr,
                rssi = result.rssi,
                family = family,
                side = side,
                pairKey = DeviceClassifier.pairKey(name)
            )
            scope.launch {
                _state.update { st ->
                    val list = (st.devices.filterNot { it.address == addr } + scanned)
                        .sortedWith(compareBy({ it.family.ordinal }, { it.side?.ordinal ?: 9 }, { it.name }))
                    st.copy(devices = list)
                }
                if (state.value.offlinePairing.active) {
                    maybeStartOfflinePairingConnections()
                }
            }
        }

        override fun onScanFailed(errorCode: Int) {
            scope.launch {
                scanning = false
                _state.update { it.copy(isScanning = false) }
                log("SYS", "SCAN", "Scan failed (code=$errorCode)")
            }
        }
    }

    @SuppressLint("MissingPermission")
    fun startScan() {
        refreshSystemState()
        if (!state.value.permissionsGranted) {
            log("SYS", "SCAN", "Bluetooth permission not granted")
            return
        }
        val ad = adapter
        if (ad == null || !ad.isEnabled) {
            log("SYS", "SCAN", "Bluetooth is off")
            return
        }
        if (scanning) return
        val scanner = try {
            ad.bluetoothLeScanner
        } catch (_: SecurityException) {
            null
        }
        if (scanner == null) {
            log("SYS", "SCAN", "BLE scanner unavailable")
            return
        }
        scanning = true
        scanTimeoutJob?.cancel()
        _state.update { it.copy(isScanning = true, devices = emptyList()) }
        log("SYS", "SCAN", "BLE scan started")
        try {
            val settings = ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build()
            scanner.startScan(null, settings, scanCallback)
            scanTimeoutJob = scope.launch {
                delay(15000)
                stopScan("15s elapsed")
            }
        } catch (e: Exception) {
            scanning = false
            _state.update { it.copy(isScanning = false) }
            log("SYS", "SCAN", "Scan start failed: ${e.message}")
        }
    }

    @SuppressLint("MissingPermission")
    fun stopScan(reason: String? = null) {
        if (!scanning) return
        scanning = false
        scanTimeoutJob?.cancel()
        try {
            adapter?.bluetoothLeScanner?.stopScan(scanCallback)
        } catch (_: Exception) {
        }
        _state.update { it.copy(isScanning = false) }
        if (reason != null) log("SYS", "SCAN", "Scan stopped: $reason")
    }

    fun clearLogs() {
        _state.update { it.copy(logs = emptyList()) }
    }

    private fun log(dir: String, tag: String, summary: String, hex: String = "") {
        val entry = LogEntry(
            id = ++logCounter,
            time = timeFormat.format(Date()),
            dir = dir,
            tag = tag,
            summary = summary,
            hex = if (hex.length > 900) hex.take(900) + "…" else hex
        )
        _state.update { it.copy(logs = (listOf(entry) + it.logs).take(300)) }
    }

    // ---------------- G2 state ----------------

    private var g2Client: BleGattClient? = null
    private var g2Reassembler = G2Reassembler()
    private var g2SyncId = 0
    private var g2Magic = 0
    private var g2AuthJob: Job? = null
    private var g2PromotionJob: Job? = null
    private var g2HeartbeatJob: Job? = null
    private var g2EvenHubJob: Job? = null
    private var g2AuthSignal: CompletableDeferred<Unit>? = null
    private var g2PromotionStarted = false
    private var g2HubCounter = 0
    private val g2SendMutex = Mutex()
    private val g2LeftSendMutex = Mutex()
    private var g2LeftClient: BleGattClient? = null
    private var g2LeftAddress: String? = null
    private val g2PendingSettingTags = mutableMapOf<Int, String>()
    private var g2EvenAiJob: Job? = null
    private var g2EvenAiReplyJob: Job? = null
    private var g2EvenAiHeartbeatJob: Job? = null
    private var g2RingBindJob: Job? = null
    private var g2EvenAiSessionId = 1
    private var g2EvenAiTurnId = 0L
    private var g2EvenAiHbCnt = 0
    private var evenAiHistoryReqId = 0
    private var evenAiRecordSeq = 100
    private var evenAiSkillInstanceSeq = 1000
    private val localAiHistory = mutableListOf<EvenAiHistoryRecord>()
    private var localAiHistorySeeded = false

    private fun nextG2SyncId(): Int {
        g2SyncId = if (g2SyncId >= 255) 0 else g2SyncId + 1
        return g2SyncId
    }

    private fun nextMagic(): Int {
        g2Magic = if (g2Magic >= 255) 1 else g2Magic + 1
        return g2Magic
    }

    /**
     * Only the RIGHT lens is the command channel (settings / EvenHub / Even AI).
     * The LEFT lens does not emit async events and does not accept commands, so
     * connecting to it as the primary client silently yields a dead session.
     * Returns null when the user tapped L but the paired R lens is not in the
     * scan results yet.
     */
    private fun chooseG2Target(scanned: ScannedDevice): ScannedDevice? {
        if (scanned.side == Side.RIGHT) return scanned
        if (scanned.side == null) return scanned
        val devices = state.value.devices
        val counterpart = DeviceClassifier.counterpartName(scanned.name, scanned.side)
        if (counterpart != null) {
            devices.firstOrNull { it.family == DeviceFamily.G2 && it.name == counterpart }?.let { return it }
        }
        return devices.firstOrNull {
            it.family == DeviceFamily.G2 && it.pairKey == scanned.pairKey && it.side == Side.RIGHT
        }
    }

    @SuppressLint("MissingPermission")
    fun connectG2(scanned: ScannedDevice) {
        stopScan()
        refreshSystemState()
        if (!state.value.permissionsGranted) {
            log("SYS", "G2", "Bluetooth permission not granted")
            return
        }
        val ad = adapter
        if (ad == null || !ad.isEnabled) {
            log("SYS", "G2", "Bluetooth is off")
            return
        }
        val target = chooseG2Target(scanned)
        if (target == null) {
            log("SYS", "G2", "Right (R) lens not found in scan. The L lens alone cannot open the command channel; select the R lens after both lenses appear.")
            return
        }
        val leftTarget = state.value.devices.firstOrNull {
            it.family == DeviceFamily.G2 && it.pairKey == target.pairKey &&
                it.side == Side.LEFT && it.address != target.address
        }
        disconnectG2Internal(clearState = true)
        val device = try {
            ad.getRemoteDevice(target.address)
        } catch (e: Exception) {
            log("SYS", "G2", "Device address error: ${e.message}")
            return
        }
        store.lastDeviceName = target.name
        store.lastDeviceAddress = target.address
        store.lastFamily = DeviceFamily.G2.name
        g2Reassembler = G2Reassembler()
        g2SyncId = 0
        g2Magic = (System.currentTimeMillis() % 200).toInt() + 1
        g2PromotionStarted = false
        _state.update {
            it.copy(
                g2 = G2State(
                    endpoint = EndpointStatus(address = target.address, name = target.name, stage = "Connecting")
                )
            )
        }
        val client = BleGattClient(
            appContext,
            device,
            G2_SERVICE_UUID,
            G2_WRITE_UUID,
            G2_NOTIFY_UUID,
            247,
            g2Listener
        )
        g2Client = client
        log("SYS", "G2", "Connecting: ${target.name} (${target.address})")
        client.connect()
        if (leftTarget != null) {
            connectG2Left(leftTarget)
        } else {
            log("SYS", "G2", "Left (L) lens not in scan list; skipping microphone stream (6450/6402) connection")
        }
    }

    private val g2Listener = object : BleGattClient.Listener {
        override fun onGattReady(client: BleGattClient, mtu: Int) {
            if (client !== g2Client) return
            log("SYS", "G2", "GATT ready (MTU=$mtu)")
            _state.update {
                it.copy(
                    g2 = it.g2.copy(
                        endpoint = it.g2.endpoint.copy(
                            connected = true, gattReady = true, mtu = mtu, stage = "Authenticating"
                        )
                    )
                )
            }
            startG2Session(client)
        }

        override fun onGattNotification(client: BleGattClient, data: ByteArray) {
            if (client !== g2Client) return
            val packet = G2FrameCodec.decode(data)
            val summary = if (packet != null) {
                "svc=0x${packet.serviceId.toString(16).padStart(2, '0')} sync=${packet.syncId} " +
                    "pkt=${packet.packetSerialNum}/${packet.packetTotalNum} " +
                    "flags=0x${(if (packet.notify) 1 else 0).toString(16)} len=${packet.payload.size}" +
                    (packet.crc?.let { " crc=0x${it.toString(16)}" } ?: "")
            } else {
                "Frame parse failed (${data.size}B)"
            }
            log("RX", "G2", summary, Hex.encode(data))
            emitBridgeTraffic("rx", "g2", data, summary, state.value.g2.endpoint.address,
                G2_SERVICE_UUID.toString(), G2_NOTIFY_UUID.toString())
            val message = g2Reassembler.feed(data)
            if (message != null) handleG2Message(message)
        }

        override fun onGattDisconnected(client: BleGattClient, reason: String) {
            if (client !== g2Client) return
            log("SYS", "G2", "Disconnected: $reason")
            cleanupG2(reason = reason, keepError = false)
        }

        override fun onGattError(client: BleGattClient, message: String) {
            if (client !== g2Client) return
            log("SYS", "G2", "Error: $message")
            cleanupG2(reason = message, keepError = true)
        }
    }

    private fun cancelG2Jobs() {
        dashboardExtUploadJob?.cancel()
        dashboardExtUploadJob = null
        dashboardExtWaiter?.let { if (!it.isCompleted) it.cancel() }
        dashboardExtWaiter = null
        dashboardExtWaiterPredicate = null
        dashboardExtBuffered.clear()
        g2AuthJob?.cancel()
        g2PromotionJob?.cancel()
        g2HeartbeatJob?.cancel()
        g2EvenHubJob?.cancel()
        g2EvenAiJob?.cancel()
        g2EvenAiReplyJob?.cancel()
        g2EvenAiHeartbeatJob?.cancel()
        g2RingBindJob?.cancel()
        g2NotificationOverlayJob?.cancel()
        g2NotificationSettingsJob?.cancel()
        telepromptSessionJob?.cancel()
        transcribeJob?.cancel()
        conversateJob?.cancel()
        navigationJob?.cancel()
        terminalJob?.cancel()
        evenHubImageJob?.cancel()
        translateJob?.cancel()
        g2AuthSignal?.cancel()
        g2AuthJob = null
        g2PromotionJob = null
        g2HeartbeatJob = null
        g2EvenHubJob = null
        g2EvenAiJob = null
        g2EvenAiReplyJob = null
        g2EvenAiHeartbeatJob = null
        g2RingBindJob = null
        g2NotificationOverlayJob = null
        g2NotificationSettingsJob = null
        telepromptSessionJob = null
        transcribeJob = null
        conversateJob = null
        navigationJob = null
        terminalJob = null
        evenHubImageJob = null
        translateJob = null
        lastOverlayNotificationId = null
        g2AuthSignal = null
        g2PromotionStarted = false
    }

    private fun cleanupG2(reason: String, keepError: Boolean) {
        cancelG2Jobs()
        disconnectG2LeftInternal()
        g2PendingSettingTags.clear()
        g2Reassembler.clear()
        val client = g2Client
        g2Client = null
        if (client != null) client.disconnect()
        _state.update { st ->
            val ep = st.g2.endpoint.copy(
                connected = false, gattReady = false, stage = if (keepError) "Error" else "Disconnected",
                error = if (keepError) reason else null
            )
            st.copy(
                g2 = st.g2.copy(
                    endpoint = ep, authorized = false, ready = false, pageOpen = false,
                    lastHeartbeatSentAt = null,
                    leftAddress = null, leftConnected = false, leftStage = "Disconnected", leftMtu = 0,
                    micStreaming = false, micPackets = 0, micBytes = 0, micLastSeq = null,
                    micDropped = 0, micResets = 0, micLastHex = "", micLastAt = null,
                    micPcmBytes = 0, micPcmFrames = 0, micPcmLastHex = "", micPcmError = null,
                    evenAiActive = false, evenAiStatus = "Idle",
                    evenAiLastEvent = null, evenAiTrigger = null, evenAiError = null
                ),
                r1 = st.r1.copy(linkedToGlasses = false)
            )
        }
    }

    private fun disconnectG2Internal(clearState: Boolean) {
        cancelG2Jobs()
        disconnectG2LeftInternal()
        g2PendingSettingTags.clear()
        g2Reassembler.clear()
        val client = g2Client
        g2Client = null
        if (client != null) client.disconnect()
        if (clearState) {
            _state.update {
                it.copy(
                    g2 = G2State(),
                    r1 = it.r1.copy(linkedToGlasses = false)
                )
            }
        }
    }

    fun disconnectG2() {
        log("SYS", "G2", "Disconnected by user")
        disconnectG2Internal(clearState = true)
    }

    // ---------------- G2 session ----------------

    private suspend fun sendG2(
        client: BleGattClient,
        serviceId: Int,
        payload: ByteArray,
        syncBoth: Boolean,
        tag: String
    ): Boolean = g2SendMutex.withLock {
        if (client !== g2Client || !client.isReady) return@withLock false
        if (payload.isEmpty()) {
            log("SYS", tag, "Skipping empty payload send")
            return@withLock false
        }
        val syncId = nextG2SyncId()
        val frames = G2FrameCodec.encode(
            serviceId = serviceId,
            payload = payload,
            syncId = syncId,
            syncBoth = syncBoth,
            mtu = client.mtu.coerceAtLeast(23)
        )
        if (frames.isEmpty()) return@withLock false
        var okAll = true
        for ((idx, frame) in frames.withIndex()) {
            val last = idx == frames.lastIndex
            val payloadLen = frame.size - 8 - if (last) 2 else 0
            val summary = "svc=0x${serviceId.toString(16).padStart(2, '0')} sync=$syncId " +
                "pkt=${idx + 1}/${frames.size} len=$payloadLen syncBoth=$syncBoth"
            log("TX", tag, summary, Hex.encode(frame))
            emitBridgeTraffic("tx", "g2", frame, summary, state.value.g2.endpoint.address,
                G2_SERVICE_UUID.toString(), G2_WRITE_UUID.toString())
            val ok = client.write(frame).await()
            if (!ok) {
                okAll = false
                log("SYS", tag, "BLE write failed")
                break
            }
            if (!last) delay(15)
        }
        okAll
    }

    private suspend fun sendG2DevCfg(
        client: BleGattClient,
        commandId: Int,
        payloadField: Int?,
        message: ByteArray?,
        syncBoth: Boolean = true,
        tag: String
    ): Boolean {
        val payload = DevCfgProto.packageWith(commandId, nextMagic(), payloadField, message)
        return sendG2(client, G2Sid.UX_DEVICE_SETTINGS, payload, syncBoth, tag)
    }

    private suspend fun sendG2SettingInfo(client: BleGattClient, info: ByteArray, tag: String): Boolean {
        val magic = nextMagic()
        if (g2PendingSettingTags.size > 64) g2PendingSettingTags.clear()
        g2PendingSettingTags[magic] = tag
        val payload = G2SettingProto.infoPackage(magic, info)
        return sendG2(client, G2Sid.UI_SETTING, payload, syncBoth = true, tag = tag)
    }

    private suspend fun sendTimeSync(client: BleGattClient, tag: String = "TIME_SYNC"): Boolean {
        val now = System.currentTimeMillis()
        val epoch = now / 1000
        val tzMinutes = TimeZone.getDefault().getOffset(now) / 60000
        val quarterHours = (tzMinutes / 15).toLong()
        val message = DevCfgProto.timeSync(epoch, quarterHours)
        return sendG2DevCfg(
            client, DevCfgCmd.TIME_SYNC, DevCfgCmd.FIELD_TIME_SYNC, message, syncBoth = true, tag = tag
        )
    }

    private suspend fun sendHeartbeat(client: BleGattClient) {
        if (client !== g2Client || !client.isReady) return
        val ok = sendG2DevCfg(
            client, DevCfgCmd.BASE_HEARTBEAT, DevCfgCmd.FIELD_BASE_HEARTBEAT,
            DevCfgProto.emptyResultMessage(), syncBoth = false, tag = "HEARTBEAT"
        )
        if (ok) {
            _state.update { it.copy(g2 = it.g2.copy(lastHeartbeatSentAt = System.currentTimeMillis())) }
        }
    }

    private suspend fun requestG2Config(client: BleGattClient, infoType: Int = 1) {
        val payload = G2SettingProto.requestPackage(nextMagic(), infoType)
        sendG2(client, G2Sid.UI_SETTING, payload, syncBoth = true, tag = "CFG_REQ")
    }

    private fun startG2Session(client: BleGattClient) {
        g2AuthJob?.cancel()
        g2PromotionJob?.cancel()
        g2HeartbeatJob?.cancel()
        g2EvenHubJob?.cancel()
        g2PromotionStarted = false
        g2Reassembler.clear()
        val signal = CompletableDeferred<Unit>()
        g2AuthSignal = signal
        g2AuthJob = scope.launch {
            var authed = false
            for (attempt in 0 until 3) {
                if (client !== g2Client) return@launch
                log("SYS", "G2", "AUTH request (${attempt + 1}/3)")
                val sent = sendG2DevCfg(
                    client, DevCfgCmd.AUTH, DevCfgCmd.FIELD_AUTH,
                    DevCfgProto.authMgr(secAuth = true, phoneType = DeviceKind.PHONE_ANDROID),
                    syncBoth = true, tag = "AUTH"
                )
                if (!sent) log("SYS", "G2", "AUTH send failed")
                val done = withTimeoutOrNull(1800) {
                    signal.await()
                    true
                }
                if (done == true) {
                    authed = true
                    break
                }
            }
            if (!authed && client === g2Client) {
                log("SYS", "G2", "No AUTH response. Connection stays open; you can retry.")
                _state.update {
                    it.copy(
                        g2 = it.g2.copy(
                            endpoint = it.g2.endpoint.copy(stage = "Waiting for auth", error = "No AUTH response")
                        )
                    )
                }
            }
        }
    }

    private fun authorizeG2(client: BleGattClient) {
        if (client !== g2Client || g2PromotionStarted) return
        g2PromotionStarted = true
        g2AuthSignal?.complete(Unit)
        _state.update {
            it.copy(
                g2 = it.g2.copy(
                    authorized = true,
                    endpoint = it.g2.endpoint.copy(stage = "Configuring command channel", error = null)
                )
            )
        }
        log("SYS", "G2", "Auth succeeded - configuring pipe/time sync")
        g2PromotionJob = scope.launch {
            delay(80)
            sendG2DevCfg(
                client, DevCfgCmd.PIPE_ROLE_CHANGE, DevCfgCmd.FIELD_PIPE_ROLE,
                DevCfgProto.pipeRoleChange(GlassesRole.RIGHT), syncBoth = true, tag = "PIPE_ROLE"
            )
            delay(150)
            sendTimeSync(client)
            delay(150)
            if (client !== g2Client) return@launch
            requestG2Config(client)
            delay(120)
            if (client !== g2Client) return@launch
            _state.update {
                it.copy(
                    g2 = it.g2.copy(
                        ready = true,
                        endpoint = it.g2.endpoint.copy(stage = "Ready")
                    )
                )
            }
            _state.update { st ->
            st.copy(offlinePairing = st.offlinePairing.copy(g2Ready = true, step = "G2 ready"))
        }
        log("SYS", "G2", "G2 ready — authenticated/configured without Even app/internet")
        finishOfflinePairingIfDone()
            startG2Heartbeat(client)
            // Push official NotificationControl + whitelist file after the session is ready.
            g2NotificationSettingsJob?.cancel()
            g2NotificationSettingsJob = scope.launch {
                delay(260)
                if (client !== g2Client || !client.isReady) return@launch
                pushG2NotificationSettings(client, forceWhitelist = true)
            }
            scope.launch {
                delay(420)
                if (client !== g2Client || !client.isReady) return@launch
                sendG2(client, G2Sid.SERVICE_SYNC_INFO, SyncInfoProto.request(nextMagic()), true, "SYNC_REQ")
                sendMenuInfo(client)
                sendDashboardDemoData(client)
                sendHealthDemoSnapshot(client)
            }
            // Enable voice wake ("Hey Even") on the glasses.
            g2EvenAiJob = scope.launch {
                delay(200)
                if (client !== g2Client || !client.isReady || state.value.g2.evenAiActive) return@launch
                sendG2EvenAiConfigInternal(client, enable = true, logIt = true)
            }
            // Retry ring -> glasses binding when R1 finished init before G2 became ready.
            g2RingBindJob?.cancel()
            g2RingBindJob = scope.launch {
                delay(300)
                if (client !== g2Client || !client.isReady) return@launch
                val ring = state.value.r1
                if (ringClient?.isReady == true || ring.endpoint.address != null) {
                    sendG2RingInfoInternal(client)
                    if (ringClient?.isReady == true && !state.value.r1.linkedToGlasses) {
                        sendRingLinkToGlassesInternal()
                    }
                }
            }
        }
    }

    private fun startG2Heartbeat(client: BleGattClient) {
        g2HeartbeatJob?.cancel()
        g2HeartbeatJob = scope.launch {
            while (client === g2Client && client.isReady) {
                sendHeartbeat(client)
                delay(15000)
            }
        }
    }

    private fun handleG2Message(message: G2Message) {
        if (!message.crcOk) {
            log("RX", "G2", "Dropped due to CRC mismatch (svc=0x${message.serviceId.toString(16)}, sync=${message.syncId})")
            return
        }
        when (message.serviceId) {
            G2Sid.UX_DEVICE_SETTINGS -> handleG2DevCfg(message)
            G2Sid.UI_SETTING -> handleG2Setting(message)
            G2Sid.UI_EVENHUB -> handleG2EvenHub(message)
            G2Sid.UI_EVEN_AI -> handleG2EvenAi(message)
            G2Sid.UX_RING_DATA_RELAY -> handleG2RingRelay(message)
            G2Sid.UI_TRANSLATE -> handleG2Translate(message)
            G2Sid.UI_NOTE -> handleG2Note(message)
            G2Sid.UI_QUICKLIST -> handleG2Quicklist(message)
            G2Sid.UI_AUDIO_REPORT -> handleG2AudioReport(message)
            G2Sid.UI_HEALTH -> handleG2Health(message)
            G2Sid.SERVICE_SYNC_INFO -> handleG2SyncInfo(message)
            G2Sid.UX_GLASSES_CASE -> handleG2GlassesCase(message)
            G2Sid.UI_NOTIFICATION -> handleG2NotificationPacket(message)
            G2Sid.SERVICE_MODULE_CONFIGURE -> handleG2ModuleConfig(message)
            G2Sid.UI_DASHBOARD -> handleG2Dashboard(message)
            G2Sid.UI_MENU -> handleG2Menu(message)
            G2Sid.UI_TELEPROMPT -> handleG2Teleprompt(message)
            G2Sid.UI_NAVIGATION -> handleG2Navigation(message)
            G2Sid.UI_TRANSCRIBE -> handleG2Transcribe(message)
            G2Sid.UI_CONVERSATE -> handleG2Conversate(message)
            G2Sid.UI_TERMINAL -> handleG2Terminal(message)
            G2Sid.UI_ONBOARDING -> handleG2Onboarding(message)
            G2Sid.UI_LOGGER -> handleG2Logger(message)
            G2Sid.UI_TRACEPOINT -> handleG2Tracepoint(message)
            G2Sid.SERVICE_MODULE_DASHBOARD_EXT -> handleG2DashboardExt(message)
            G2Sid.UX_EVEN_FILE_CMD -> handleG2FileResponse(message, export = false)
            G2Sid.UX_EVEN_FILE_RAW -> handleG2FileRawResponse(message)
            G2Sid.UX_EVEN_FILE_EXPORT -> handleG2FileResponse(message, export = true)
            else -> {
                val generic = if (GenericDataPackage.layouts.containsKey(message.serviceId)) {
                    GenericDataPackage.parseLayout(message.serviceId, message.payload)
                } else {
                    "svc=0x${message.serviceId.toString(16).padStart(2, '0')} " +
                        "sync=${message.syncId} ${message.payload.size}B notify=${message.notify}"
                }
                log("RX", "G2", generic, Hex.encode(message.payload))
            }
        }
    }

    private fun handleG2DevCfg(message: G2Message) {
        val ev = DevCfgProto.parse(message.payload)
        val summary = buildString {
            append("DevCfg cmd=${ev.commandId} magic=${ev.magic}")
            ev.authMgr?.let { append(" auth(secAuth=${it.secAuth}, phone=${it.phoneType}, res=${it.result})") }
            ev.roleChange?.let { append(" role(${it.asCmdRole}, res=${it.result})") }
            ev.timeSync?.let { append(" timeSync(ts=${it.timestamp}, tz=${it.timezone}, res=${it.result})") }
            ev.heartbeatReport?.let { append(" hbReport(utc=${it.utc}, R=${it.rightSoc}, L=${it.leftSoc})") }
            ev.heartbeatCfg?.let { append(" hbCfg(en=${it.enable}, ${it.intervalS}s, res=${it.result})") }
            ev.ringInfo?.let { append(" ringInfo(connect=${it.connectRing}, mac=${Hex.encode(it.ringMac)}, name='${it.ringName}', connRet=${it.connRet}, res=${it.result})") }
            message.resultCode.takeIf { it != 0 }?.let { append(" resultCode=$it") }
        }
        log("RX", "G2", summary, Hex.encode(message.payload))
        val client = g2Client ?: return
        ev.authMgr?.let { auth ->
            if (auth.secAuth) authorizeG2(client)
            if (auth.result != 0) {
                log("SYS", "G2", "Auth rejected/error (result=${auth.result})")
                _state.update {
                    it.copy(g2 = it.g2.copy(endpoint = it.g2.endpoint.copy(stage = "Auth failed", error = "result=${auth.result}")))
                }
            }
        }
        ev.heartbeatReport?.let { hb ->
            _state.update { st ->
                val g = st.g2
                val battery = g.battery ?: maxOf(hb.rightSoc, hb.leftSoc).takeIf { it > 0 }
                st.copy(g2 = g.copy(leftSoc = hb.leftSoc, rightSoc = hb.rightSoc, lastHeartbeatUtc = hb.utc, battery = battery))
            }
        }
        ev.ringInfo?.let { ri ->
            if (ri.result == 0) {
                _state.update { it.copy(r1 = it.r1.copy(linkedToGlasses = ri.connectRing)) }
            }
        }
    }

    private fun handleG2Setting(message: G2Message) {
        val ev = G2SettingProto.parse(message.payload)
        log("RX", "G2", describeSettingEvent(ev), Hex.encode(message.payload))
        ev.report?.let { report ->
            _state.update { st ->
                val cur = st.g2
                var s = cur.settings
                report.autoBrightnessLevel?.let { s = s.copy(brightness = it) }
                if (report.autoBrightnessSwitch != null) s = s.copy(autoBrightness = report.autoBrightnessSwitch != 0)
                report.xCoordinateLevel?.let { s = s.copy(xCoordinate = it) }
                report.yCoordinateLevel?.let { s = s.copy(yCoordinate = it) }
                report.headUpSwitch?.let { s = s.copy(headUpSwitch = it != 0) }
                report.headUpAngle?.let { s = s.copy(headUpAngle = it) }
                report.headUpAngleCalibration?.let { s = s.copy(headUpCalibrationSwitch = it != 0) }
                report.headUpRecalibrationSuccess?.let { s = s.copy(headUpCalibration = it) }
                report.wearDetectionSwitch?.let { s = s.copy(wearDetection = it != 0) }
                report.silentModeSwitch?.let { s = s.copy(silentMode = it != 0) }
                report.leftCalibration?.let { s = s.copy(leftCalibration = it) }
                report.rightCalibration?.let { s = s.copy(rightCalibration = it) }
                report.unreadMessageCount?.let { s = s.copy(unreadMessages = it) }
                val battery = report.battery ?: cur.battery
                val charging = report.chargingStatus?.let { it != 0 } ?: cur.charging
                st.copy(
                    g2 = cur.copy(
                        settings = s,
                        battery = battery,
                        charging = charging,
                        firmwareLeft = report.leftSoftwareVersion ?: cur.firmwareLeft,
                        firmwareRight = report.rightSoftwareVersion ?: cur.firmwareRight
                    )
                )
            }
        }
        ev.sendInfo?.let { info ->
            _state.update { st ->
                val cur = st.g2
                var s = cur.settings
                info.silentModeSwitch?.let { s = s.copy(silentMode = it != 0) }
                st.copy(g2 = cur.copy(settings = s))
            }
        }
        ev.info?.let { info ->
            _state.update { st ->
                val cur = st.g2
                var s = cur.settings
                info.autoAdjust?.let { s = s.copy(autoBrightness = it != 0) }
                info.brightnessLevel?.let { s = s.copy(brightness = it) }
                info.leftCalibration?.let { s = s.copy(leftCalibration = it) }
                info.rightCalibration?.let { s = s.copy(rightCalibration = it) }
                info.xCoordinate?.let { s = s.copy(xCoordinate = it) }
                info.yCoordinate?.let { s = s.copy(yCoordinate = it) }
                info.headUpSwitch?.let { s = s.copy(headUpSwitch = it != 0) }
                info.headUpAngle?.let { s = s.copy(headUpAngle = it) }
                info.headUpCalibrationSwitch?.let { s = s.copy(headUpCalibrationSwitch = it != 0) }
                info.headUpCalibration?.let { s = s.copy(headUpCalibration = it) }
                info.wearDetection?.let { s = s.copy(wearDetection = it != 0) }
                info.silentMode?.let { s = s.copy(silentMode = it != 0) }
                info.appPage?.let { s = s.copy(appPage = it) }
                info.unitFormat?.let { s = s.copy(unitFormat = it) }
                info.distanceUnit?.let { s = s.copy(distanceUnit = it) }
                info.timeFormat?.let { s = s.copy(timeFormat = it) }
                info.dateFormat?.let { s = s.copy(dateFormat = it) }
                info.temperatureUnit?.let { s = s.copy(temperatureUnit = it) }
                info.dominantHand?.let { s = s.copy(dominantHand = it) }
                info.shortcutGlassesApp?.let { s = s.copy(shortcutGlassesApp = it) }
                info.shortcutRingApp?.let { s = s.copy(shortcutRingApp = it) }
                info.shortcutRingDisplayOff?.let { s = s.copy(shortcutRingDisplayOff = it) }
                st.copy(g2 = cur.copy(settings = s))
            }
        }
        ev.deviceRespond?.let { r ->
            val tag = g2PendingSettingTags.remove(r.packageId)
            val suffix = tag?.let { ", $it" } ?: ""
            if (r.receiveFlag == 0) {
                val msg = "Settings saved (pkg=${r.packageId}$suffix)"
                log("SYS", "G2", msg)
                _state.update { it.copy(g2 = it.g2.copy(lastSettingResponse = msg)) }
            } else {
                val msg = "Settings rejected (pkg=${r.packageId}$suffix, flag=${r.receiveFlag})"
                log("SYS", "G2", msg)
                _state.update { it.copy(g2 = it.g2.copy(lastSettingResponse = msg)) }
                // Device rejected our value: resync local state from the glasses.
                scope.launch { g2Client?.takeIf { it.isReady }?.let { requestG2Config(it, 1) } }
            }
        }
    }

    private fun describeSettingEvent(ev: G2SettingEvent): String = buildString {
        append("G2Setting cmd=${ev.commandId} magic=${ev.magic}")
        ev.report?.let { r ->
            append(" report[")
            r.let {
                if (it.battery != null) append("battery=${it.battery} ")
                if (it.chargingStatus != null) append("charging=${it.chargingStatus} ")
                if (it.autoBrightnessLevel != null) append("bright=${it.autoBrightnessLevel} ")
                if (it.autoBrightnessSwitch != null) append("auto=${it.autoBrightnessSwitch} ")
                if (it.headUpSwitch != null) append("headUp=${it.headUpSwitch} ")
                if (it.headUpAngle != null) append("angle=${it.headUpAngle} ")
                if (it.leftSoftwareVersion != null) append("fwL=${it.leftSoftwareVersion} ")
                if (it.rightSoftwareVersion != null) append("fwR=${it.rightSoftwareVersion} ")
            }
            append("]")
        }
        ev.sendInfo?.let { append(" sendInfo(cal=${it.currentRecalibrationStatus}, silent=${it.silentModeSwitch})") }
        ev.info?.let { append(" infoEcho") }
        ev.deviceRespond?.let { append(" respond(pkg=${it.packageId}, flag=${it.receiveFlag})") }
        ev.appRespond?.let { append(" appRespond(pkg=${it.packageId}, flag=${it.receiveFlag})") }
    }

    private fun handleG2EvenHub(message: G2Message) {
        val ev = EvenHubProto.parse(message.payload)
        val desc = EvenHubProto.describeEvent(ev)
        // Input events normally arrive on service 0xE0 with notify=true; log first then decode.
        log("RX", "HUB", "cmd=${ev.cmd} magic=${ev.magic} ${desc ?: "payload=${message.payload.size}B"}", Hex.encode(message.payload))
        completeEvenHubAckIfPending(ev)
        updateEvenHubExtraState(ev, desc)
        if (desc != null) {
            if (state.value.g2.evenAiActive) {
                _state.update { it.copy(g2 = it.g2.copy(evenAiLastEvent = desc)) }
            }
            return
        }
        ev.menuClickItemId?.let { itemId ->
            log("SYS", "HUB", "Menu item click: itemId=$itemId")
            _state.update { it.copy(apps = it.apps.copy(evenHub = it.apps.evenHub.copy(menuSubItem = itemId))) }
            return
        }
        ev.menuWidgetId?.let { widget ->
            log("SYS", "HUB", "Menu start event widgetId=$widget")
            _state.update { it.copy(apps = it.apps.copy(evenHub = it.apps.evenHub.copy(menuOpen = true))) }
            val client = g2Client
            if (client != null && client.isReady) {
                scope.launch {
                    sendG2(client, G2Sid.UI_EVENHUB, EvenHubProto.menuStartupResponse(ev.magic, 0), true, "HUB_MENU_ACK")
                }
            }
            return
        }
        if (ev.responseField == 25) {
            val parent = ev.menuSubParentId ?: 0
            val sub = ev.menuSubItemId ?: 0
            val index = ev.menuSubIndex ?: 0
            log("SYS", "HUB", "Menu subitem switch request parent=$parent sub=$sub index=$index")
            val client = g2Client
            if (client != null && client.isReady) {
                scope.launch {
                    sendG2(client, G2Sid.UI_EVENHUB, EvenHubProto.menuSubItemSwitchResponse(parent, sub, 0, ev.magic), true, "HUB_SUB_ACK")
                }
            }
            return
        }
        val field = ev.responseField ?: return
        when (field) {
            19 -> {
                val enabled = ev.audioEnabled == 1
                val msg = if (enabled) "Microphone stream enabled (AudioCtrRes stat=1)"
                else "Microphone stream disabled/rejected (AudioCtrRes stat=${ev.audioEnabled})"
                log("SYS", "HUB", msg)
                _state.update { st ->
                    st.copy(g2 = st.g2.copy(
                        micStreaming = enabled,
                        evenAiStatus = if (enabled) "Receiving microphone stream" else st.g2.evenAiStatus
                    ))
                }
            }
            20 -> log("SYS", "HUB", "Menu start event (widgetId=${ev.menuWidgetId ?: "-"})")
            21 -> {
                val code = ev.responseError ?: 0
                if (code == 0) log("SYS", "HUB", "Menu start response ok")
                else {
                    log("SYS", "HUB", "Menu start failed: errorCode=$code")
                    _state.update { it.copy(g2 = it.g2.copy(lastEvenHubError = "Menu start failed: $code")) }
                }
            }
            25 -> log("SYS", "HUB", "Menu subitem switch request received")
            23 -> {
                val enabled = ev.imuEnabled == 1
                log("SYS", "HUB", "IMU response: ${if (enabled) "On" else "Off"}")
            }
            26 -> {
                val status = ev.responseError ?: 0
                log("SYS", "HUB", "Menu subitem switch response: status=$status")
            }
            else -> {
                // Create=field4 success 0, Image=6 success 4, Rebuild=8 success 6,
                // Text=10 success 8, Shutdown=12 success 10, Heartbeat=15 success 12.
                val expected = EvenHubProto.successCodeForField(field)
                val value = ev.responseError ?: 0
                if (value == expected) {
                    log("SYS", "HUB", "EvenHub ack ok (cmd=${ev.cmd}, magic=${ev.magic}, field=$field, code=$value)")
                } else {
                    val msg = "EvenHub error code $value (field=$field, expected=$expected)"
                    log("SYS", "HUB", msg)
                    _state.update { it.copy(g2 = it.g2.copy(lastEvenHubError = msg)) }
                }
            }
        }
    }

    // ---------------- G2 public actions ----------------

    private fun g2ClientOrNull(): BleGattClient? {
        val c = g2Client
        if (c == null || !c.isReady) {
            log("SYS", "G2", "G2 is not connected")
            return null
        }
        return c
    }

    private fun updateG2Settings(transform: (G2Settings) -> G2Settings) {
        _state.update { it.copy(g2 = it.g2.copy(settings = transform(it.g2.settings))) }
    }

    fun g2RefreshConfig() {
        val client = g2ClientOrNull() ?: return
        scope.launch { requestG2Config(client, 1) }
    }

    fun g2RequestInfo(infoType: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch { requestG2Config(client, infoType) }
    }

    fun g2SendTimeSync() {
        val client = g2ClientOrNull() ?: return
        scope.launch { sendTimeSync(client) }
    }

    fun g2SendHeartbeatNow() {
        val client = g2ClientOrNull() ?: return
        scope.launch { sendHeartbeat(client) }
    }

    fun g2RetryAuth() {
        val client = g2ClientOrNull() ?: return
        g2AuthSignal?.cancel()
        g2PromotionStarted = false
        startG2Session(client)
    }

    fun g2SetBrightness(level: Int, auto: Boolean? = null) {
        val client = g2ClientOrNull() ?: return
        val cur = state.value.g2.settings
        // Do not force autoAdjust=0 when automatic brightness state is still unknown.
        val useAuto: Boolean? = auto ?: cur.autoBrightness
        val lvl = level.coerceIn(2, 100)
        scope.launch {
            val info = InfoFromAppBuilder()
                .brightness(autoAdjust = useAuto?.let { if (it) 1 else 0 }, brightnessLevel = lvl)
                .build()
            if (sendG2SettingInfo(client, info, "BRIGHTNESS")) {
                updateG2Settings { it.copy(brightness = lvl, autoBrightness = useAuto ?: it.autoBrightness) }
            }
        }
    }

    fun g2SetAutoBrightness(auto: Boolean) {
        val client = g2ClientOrNull() ?: return
        val cur = state.value.g2.settings
        scope.launch {
            val info = InfoFromAppBuilder()
                .brightness(autoAdjust = if (auto) 1 else 0, brightnessLevel = cur.brightness)
                .build()
            if (sendG2SettingInfo(client, info, "AUTO_BRIGHT")) {
                updateG2Settings { it.copy(autoBrightness = auto) }
            }
        }
    }

    fun g2SetSilentMode(on: Boolean) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().silentMode(on).build()
            if (sendG2SettingInfo(client, info, "SILENT")) updateG2Settings { it.copy(silentMode = on) }
        }
    }

    fun g2SetWearDetection(on: Boolean) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().wearDetection(on).build()
            if (sendG2SettingInfo(client, info, "WEAR")) updateG2Settings { it.copy(wearDetection = on) }
        }
    }

    fun g2SetHeadUp(switch: Boolean?, angle: Int?) {
        val client = g2ClientOrNull() ?: return
        val cur = state.value.g2.settings
        val s = switch ?: cur.headUpSwitch
        val a = angle ?: cur.headUpAngle
        if (s == null && a == null) {
            log("SYS", "G2", "No head-up value yet. Refresh settings first")
            return
        }
        scope.launch {
            val info = InfoFromAppBuilder().headUp(s?.let { if (it) 1 else 0 }, a).build()
            if (sendG2SettingInfo(client, info, "HEADUP")) {
                updateG2Settings {
                    it.copy(
                        headUpSwitch = s ?: it.headUpSwitch,
                        headUpAngle = a ?: it.headUpAngle
                    )
                }
            }
        }
    }

    fun g2SetHeadUpCalibration(calibrationSwitch: Boolean?, calibration: Int? = null) {
        val client = g2ClientOrNull() ?: return
        val cur = state.value.g2.settings
        val s = calibrationSwitch ?: cur.headUpCalibrationSwitch
        val c = calibration ?: cur.headUpCalibration
        if (s == null && c == null) return
        scope.launch {
            val info = InfoFromAppBuilder().headUp(null, null, s?.let { if (it) 1 else 0 }, c).build()
            if (sendG2SettingInfo(client, info, "HEADUP_CAL")) {
                updateG2Settings {
                    it.copy(
                        headUpCalibrationSwitch = s ?: it.headUpCalibrationSwitch,
                        headUpCalibration = c ?: it.headUpCalibration
                    )
                }
            }
        }
    }

    fun g2SetXCoordinate(level: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().xCoordinate(level).build()
            if (sendG2SettingInfo(client, info, "X_COORD")) updateG2Settings { it.copy(xCoordinate = level) }
        }
    }

    fun g2SetYCoordinate(level: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().yCoordinate(level).build()
            if (sendG2SettingInfo(client, info, "Y_COORD")) updateG2Settings { it.copy(yCoordinate = level) }
        }
    }

    fun g2SetAppPage(page: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().appPage(page).build()
            if (sendG2SettingInfo(client, info, "APP_PAGE")) updateG2Settings { it.copy(appPage = page) }
        }
    }

    fun g2SetShortcutGlasses(application: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().shortcutGlasses(application).build()
            if (sendG2SettingInfo(client, info, "SHORTCUT")) updateG2Settings { it.copy(shortcutGlassesApp = application) }
        }
    }

    fun g2SetShortcutRing(application: Int, displayOffEnable: Boolean? = null) {
        val client = g2ClientOrNull() ?: return
        val current = state.value.g2.settings
        if (current.shortcutRingApp == null && displayOffEnable != null) {
            log("SYS", "G2", "Select a ring shortcut app first (avoids sending NONE in an unknown state)")
            return
        }
        val displayOff = displayOffEnable ?: current.shortcutRingDisplayOff
        scope.launch {
            val info = InfoFromAppBuilder().shortcutRing(application, displayOff).build()
            if (sendG2SettingInfo(client, info, "RING_SHORTCUT")) {
                updateG2Settings {
                    it.copy(
                        shortcutRingApp = application,
                        shortcutRingDisplayOff = displayOff ?: it.shortcutRingDisplayOff
                    )
                }
            }
        }
    }

    fun g2SetDominantHand(hand: Int) {
        val client = g2ClientOrNull() ?: return
        val ringMac = RingProtocol.macBytesReversedOrNull(
            state.value.r1.endpoint.address ?: store.pairedRingAddress
        )
        scope.launch {
            val info = InfoFromAppBuilder().dominantHand(hand, ringMac).build()
            if (sendG2SettingInfo(client, info, "DOMINANT")) updateG2Settings { it.copy(dominantHand = hand) }
        }
    }

    fun g2SetUniverse(unitFormat: Int, distanceUnit: Int, timeFormat: Int, dateFormat: Int, temperatureUnit: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val info = InfoFromAppBuilder().universe(unitFormat, distanceUnit, timeFormat, dateFormat, temperatureUnit).build()
            if (sendG2SettingInfo(client, info, "UNIVERSE")) {
                updateG2Settings {
                    it.copy(
                        unitFormat = unitFormat, distanceUnit = distanceUnit,
                        timeFormat = timeFormat, dateFormat = dateFormat,
                        temperatureUnit = temperatureUnit
                    )
                }
            }
        }
    }

    fun g2QuickRestart() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2DevCfg(
                client, DevCfgCmd.QUICK_RESTART, DevCfgCmd.FIELD_QUICK_RESTART,
                DevCfgProto.emptyResultMessage(), syncBoth = true, tag = "QUICK_RESTART"
            )
        }
    }

    fun g2RestoreFactory() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2DevCfg(
                client, DevCfgCmd.RESTORE_FACTORY, DevCfgCmd.FIELD_RESTORE_FACTORY,
                DevCfgProto.emptyResultMessage(), syncBoth = true, tag = "RESTORE_FACTORY"
            )
        }
    }

    fun g2UnpairGlasses() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val unpair = DevCfgProto.unpairInfo(DeviceKind.GLASSES)
            if (sendG2DevCfg(
                client, DevCfgCmd.UNPAIR, DevCfgCmd.FIELD_UNPAIR, unpair,
                syncBoth = true, tag = "UNPAIR"
            )) {
                val addr = state.value.g2.endpoint.address ?: store.lastDeviceAddress ?: state.value.g2.leftAddress
                removeOsBond(addr)
                store.clearLastDevice()
                _state.update { st -> st.copy(offlinePairing = OfflinePairingUiState()) }
                log("SYS", "G2", "G2 unpair command sent (cleared local storage/OS bonding)")
            }
        }
    }

    fun g2SendRingInfo() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            if (sendG2RingInfoInternal(client)) {
                log("SYS", "G2", "RING_INFO sent (reported R1 connection state to glasses)")
            }
        }
    }

    private suspend fun sendG2RingInfoInternal(client: BleGattClient): Boolean {
        if (client !== g2Client || !client.isReady) return false
        val r = state.value.r1
        val mac = RingProtocol.macBytesReversedOrNull(r.endpoint.address ?: store.pairedRingAddress)
        val name = r.endpoint.name ?: store.pairedRingName
        val payload = DevCfgProto.ringInfo(
            connectRing = r.ready || r.endpoint.connected,
            ringMac = mac,
            ringName = name
        )
        return sendG2DevCfg(
            client, DevCfgCmd.RING_INFO, DevCfgCmd.FIELD_RING_INFO, payload,
            syncBoth = true, tag = "RING_INFO"
        )
    }

    /** Full R1 unpair: removes the local ring binding and tells G2 to unpair dev=RING. */
    fun g2UnpairRing() = ringUnpair()

    fun g2SendRaw(bytes: ByteArray) {
        val client = g2ClientOrNull() ?: return
        if (bytes.isEmpty()) return
        scope.launch {
            g2SendMutex.withLock {
                if (client !== g2Client || !client.isReady) return@withLock
                log("TX", "RAW", "Raw frame ${bytes.size}B", Hex.encode(bytes))
                emitBridgeTraffic("tx", "g2", bytes, "raw ${bytes.size}B",
                    state.value.g2.endpoint.address, G2_SERVICE_UUID.toString(), G2_WRITE_UUID.toString())
                val ok = client.write(bytes).await()
                if (!ok) log("SYS", "RAW", "Raw write failed")
            }
        }
    }

    // ---------------- EvenHub page ----------------

    fun g2EvenHubShow(title: String, body: String) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val payload = EvenHubProto.createPage(title, body, nextMagic())
            if (sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "HUB_CREATE")) {
                _state.update { it.copy(g2 = it.g2.copy(pageOpen = true, lastEvenHubError = null)) }
                startEvenHubKeepalive(client)
            }
        }
    }

    fun g2EvenHubUpdate(body: String) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            if (!state.value.g2.pageOpen) {
                g2EvenHubShow("Even Kotlin", body)
                return@launch
            }
            val payload = EvenHubProto.textUpdate(body, nextMagic())
            sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "HUB_TEXT")
        }
    }

    fun g2EvenHubClose() {
        val client = g2ClientOrNull() ?: return
        g2EvenHubJob?.cancel()
        g2EvenHubJob = null
        scope.launch {
            val payload = EvenHubProto.shutdown(nextMagic(), 0)
            if (sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "HUB_CLOSE")) {
                _state.update { it.copy(g2 = it.g2.copy(pageOpen = false)) }
            }
        }
    }

    private fun startEvenHubKeepalive(client: BleGattClient) {
        g2EvenHubJob?.cancel()
        g2EvenHubJob = scope.launch {
            while (client === g2Client && client.isReady && state.value.g2.pageOpen) {
                delay(5000)
                if (client !== g2Client || !client.isReady) break
                g2HubCounter = (g2HubCounter + 1) and 0xFF
                val payload = EvenHubProto.heartbeat(g2HubCounter, nextMagic())
                sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "HUB_HB")
            }
        }
    }

    // ---------------- G2 left arm + mic stream (LC3) ----------------

    @SuppressLint("MissingPermission")
    private fun connectG2Left(scanned: ScannedDevice) {
        val ad = adapter ?: return
        if (!state.value.permissionsGranted) return
        val device = try {
            ad.getRemoteDevice(scanned.address)
        } catch (e: Exception) {
            log("SYS", "G2", "Left lens address error: ${e.message}")
            return
        }
        disconnectG2LeftInternal()
        _state.update {
            it.copy(g2 = it.g2.copy(
                leftAddress = scanned.address, leftConnected = false,
                leftStage = "Connecting", leftMtu = 0
            ))
        }
        val client = BleGattClient(
            appContext, device, G2_SERVICE_UUID, G2_WRITE_UUID, G2_NOTIFY_UUID,
            247, g2LeftListener, G2_RENDER_NOTIFY_UUID
        )
        g2LeftClient = client
        log("SYS", "G2", "Left (L) secondary connect: ${scanned.name} (${scanned.address})")
        client.connect()
    }

    private val g2LeftListener = object : BleGattClient.Listener {
        override fun onGattReady(client: BleGattClient, mtu: Int) {
            if (client !== g2LeftClient) return
            _state.update {
                it.copy(g2 = it.g2.copy(leftConnected = true, leftStage = "Ready", leftMtu = mtu))
            }
            // linkToGlasses needs both lens MACs (12B); retry after R1 init when L connects.
            val ring = ringClient
            if (!state.value.r1.linkedToGlasses && state.value.r1.ready &&
                state.value.r1.endpoint.address != null && state.value.g2.ready &&
                state.value.g2.leftConnected && ring?.isReady == true
            ) {
                g2RingBindJob?.cancel()
                g2RingBindJob = scope.launch {
                    delay(250)
                    if (ringClient === ring && ring.isReady && state.value.r1.ready &&
                        state.value.g2.ready && state.value.g2.leftConnected &&
                        !state.value.r1.linkedToGlasses
                    ) {
                        sendRingLinkToGlassesInternal()
                    }
                }
            }
            log("SYS", "G2", "Left (L) lens ready (MTU=$mtu) — waiting for 6450/6402 microphone stream")
        }

        override fun onGattNotification(client: BleGattClient, data: ByteArray) {
            if (client !== g2LeftClient) return
            // The left arm command channel is silent for async events; ignore for app state.
            emitBridgeTraffic("rx", "g2_left", data, "L lens notification ${data.size}B",
                state.value.g2.leftAddress, G2_SERVICE_UUID.toString(), G2_NOTIFY_UUID.toString())
        }

        override fun onGattRawNotification(client: BleGattClient, data: ByteArray) {
            if (client !== g2LeftClient) return
            val marker = data.firstOrNull()?.toInt()?.and(0xFF)
            val seq = data.getOrNull(1)?.toInt()?.and(0xFF)
            val summary = if (data.size >= 2 && (marker == 0xCC || marker == 0xCD)) {
                "mic marker=0x${marker.toString(16)} seq=$seq len=${data.size}"
            } else {
                "raw mic ${data.size}B"
            }
            emitBridgeTraffic("rx", "g2_left", data, summary, state.value.g2.leftAddress,
                BleGattClient.RAW_RENDER_SERVICE_UUID.toString(), G2_RENDER_NOTIFY_UUID.toString())
            handleG2MicPacket(data)
        }

        override fun onGattDisconnected(client: BleGattClient, reason: String) {
            if (client !== g2LeftClient) return
            g2LeftClient = null
            log("SYS", "G2", "Left (L) lens disconnected: $reason")
            _state.update {
                it.copy(g2 = it.g2.copy(
                    leftConnected = false, leftStage = "Disconnected", leftMtu = 0,
                    micStreaming = false
                ))
            }
        }

        override fun onGattError(client: BleGattClient, message: String) {
            if (client !== g2LeftClient) return
            g2LeftClient = null
            log("SYS", "G2", "Left (L) lens error: $message")
            _state.update {
                it.copy(g2 = it.g2.copy(
                    leftConnected = false, leftStage = "Error", leftMtu = 0,
                    micStreaming = false
                ))
            }
        }
    }

    private fun disconnectG2LeftInternal() {
        val c = g2LeftClient
        g2LeftClient = null
        if (c != null) c.disconnect()
        _state.update {
            it.copy(g2 = it.g2.copy(
                leftConnected = false, leftStage = "Disconnected", leftMtu = 0,
                leftAddress = null, micStreaming = false
            ))
        }
    }

    /**
     * Mic notification from the left arm's 6450/6402 characteristic.
     *
     * Official 2.5.0 handler (`BleG2CmdTransportPrivateExt._handleStreamResponse`):
     * accepts 204/205-byte notifications, slices bytes [0..199] as a 200-byte LC3
     * stream (5 x 40-byte frames, 16 kHz / 10 ms / mono) and calls liblc3 via
     * `flutter_ezw_lc3.decodeLc3`. We decode with the bundled liblc3 JNI wrapper
     * and keep the latest PCM in a capped ring buffer.
     */
    private fun handleG2MicPacket(data: ByteArray) {
        if (data.size < 2) return
        val marker = data[0].toInt() and 0xFF
        val hasHeader = marker == 0xCC || marker == 0xCD
        val seq = if (hasHeader) data[1].toInt() and 0xFF else null
        val now = timeFormat.format(Date())
        val isResync = marker == 0xCD

        var pcm: ByteArray? = null
        var pcmError: String? = null
        val parsed = G2MicCodec.parse(data)
        if (parsed != null) {
            val decoder = micLc3Decoder ?: Lc3Decoder().also { micLc3Decoder = it }
            if (decoder.available) {
                pcm = decoder.decode(parsed.stream, G2MicCodec.LC3_FRAME_BYTES)
                if (pcm == null) pcmError = decoder.lastError ?: "LC3 decode failed"
            } else {
                pcmError = decoder.lastError ?: "libeven_lc3 unavailable"
            }
        }

        _state.update { st ->
            val g = st.g2
            var dropped = g.micDropped
            val lastSeq = if (isResync) null else g.micLastSeq
            if (seq != null && lastSeq != null) {
                val diff = (seq - ((lastSeq + 1) and 0xFF)) and 0xFF
                if (diff in 1..127) dropped += diff
            }
            val pcmAdded = pcm?.size ?: 0
            val pcmFrames = if (pcm != null) pcm.size / (2 * 160) else 0
            st.copy(g2 = g.copy(
                micStreaming = true,
                micPackets = g.micPackets + 1,
                micBytes = g.micBytes + data.size,
                micLastSeq = seq ?: lastSeq,
                micDropped = dropped,
                micResets = g.micResets + if (isResync) 1 else 0,
                micLastHex = Hex.encode(data.copyOfRange(0, minOf(data.size, 24))),
                micLastAt = now,
                micPcmBytes = g.micPcmBytes + pcmAdded,
                micPcmFrames = g.micPcmFrames + pcmFrames,
                micPcmLastHex = if (pcm != null) Hex.encode(pcm.copyOfRange(0, minOf(pcm.size, 32))) else g.micPcmLastHex,
                micPcmError = pcmError,
                evenAiStatus = if (g.evenAiActive) {
                    if (pcm != null) "Listening (PCM ${g.micPcmBytes + pcmAdded}B)" else "Listening (LC3 ${data.size}B${pcmError?.let { " · $it" } ?: ""})"
                } else g.evenAiStatus
            ))
        }
        if (pcm != null) {
            micPcmTotal += pcm.size
            // Keep the latest ~8 seconds (256 KB) of S16LE PCM for inspection/export.
            val merged = ByteArray(micPcmBuffer.size + pcm.size)
            System.arraycopy(micPcmBuffer, 0, merged, 0, micPcmBuffer.size)
            System.arraycopy(pcm, 0, merged, micPcmBuffer.size, pcm.size)
            micPcmBuffer = if (merged.size > 256 * 1024) merged.copyOfRange(merged.size - 256 * 1024, merged.size) else merged
        }
        val packets = state.value.g2.micPackets
        if (packets == 1 || packets % 100 == 0) {
            log("RX", "MIC", "LC3 microphone packet #$packets ${data.size}B marker=0x${marker.toString(16)} seq=${seq ?: "-"} " +
                "pcm=${pcm?.size ?: 0}B total LC3=${state.value.g2.micBytes}B PCM=${state.value.g2.micPcmBytes}B")
        }
        if (pcmError != null && packets % 20 == 1) log("SYS", "MIC", "LC3→PCM failed: $pcmError")
    }

    /** Clears the decoded PCM ring buffer and resets LC3 decoder state (PLC history). */
    fun g2ResetMicPcm() {
        micPcmBuffer = ByteArray(0)
        micPcmTotal = 0L
        micLc3Decoder?.close()
        micLc3Decoder = null
        _state.update { it.copy(g2 = it.g2.copy(micPcmBytes = 0, micPcmFrames = 0, micPcmLastHex = "", micPcmError = null)) }
        log("SYS", "MIC", "LC3 decoder/PCM buffer reset")
    }

    fun g2MicPcmSnapshot(): ByteArray = micPcmBuffer.copyOf()

    private suspend fun ensureEvenHubPageInternal(client: BleGattClient) {
        if (state.value.g2.pageOpen) return
        val payload = EvenHubProto.createPage("Even AI", "Preparing microphone stream…", nextMagic())
        if (sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "HUB_CREATE")) {
            _state.update { it.copy(g2 = it.g2.copy(pageOpen = true, lastEvenHubError = null)) }
            startEvenHubKeepalive(client)
        }
    }

    private suspend fun enableAudioStreamInternal(client: BleGattClient): Boolean {
        ensureEvenHubPageInternal(client)
        if (client !== g2Client || !client.isReady) return false
        if (!state.value.g2.leftConnected) {
            log("SYS", "MIC", "Left (L) lens not connected; LC3 packets may not arrive")
        }
        val payload = EvenHubProto.audioCtr(true, nextMagic())
        val ok = sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "AUDIO_ON")
        if (ok) {
            _state.update { it.copy(g2 = it.g2.copy(evenAiStatus = "Requesting microphone stream enable")) }
        }
        return ok
    }

    private suspend fun disableAudioStreamInternal(client: BleGattClient) {
        if (client !== g2Client || !client.isReady) return
        val payload = EvenHubProto.audioCtr(false, nextMagic())
        sendG2(client, G2Sid.UI_EVENHUB, payload, syncBoth = true, tag = "AUDIO_OFF")
        _state.update { it.copy(g2 = it.g2.copy(micStreaming = false)) }
    }

    fun g2AudioStart() {
        val client = g2ClientOrNull() ?: return
        if (!state.value.g2.leftConnected) {
            log("SYS", "MIC", "Warning: left (L) lens not connected. Scan and connect the L lens together to receive the LC3 stream")
        }
        scope.launch { enableAudioStreamInternal(client) }
    }

    fun g2AudioStop() {
        val client = g2ClientOrNull() ?: return
        scope.launch { disableAudioStreamInternal(client) }
    }

    // ---------------- Even AI (service 0x07, mock responses) ----------------

    private suspend fun sendG2EvenAiInternal(client: BleGattClient, payload: ByteArray, tag: String): Boolean =
        sendG2(client, G2Sid.UI_EVEN_AI, payload, syncBoth = true, tag = tag)

    private suspend fun sendG2EvenAiConfigInternal(client: BleGattClient, enable: Boolean, logIt: Boolean = true): Boolean {
        val payload = EvenAiProto.config(
            magic = nextMagic(),
            voiceSwitch = if (enable) 1 else 0,
            streamSpeed = 1,
            duplexMode = 0,
            streamEnable = 1,
            autoExitTimeoutS = 30,
            sessionId = g2EvenAiSessionId
        )
        val ok = sendG2EvenAiInternal(client, payload, "AI_CONFIG")
        if (ok) {
            _state.update { it.copy(g2 = it.g2.copy(evenAiVoiceEnabled = enable, evenAiError = null)) }
            if (logIt) {
                log("SYS", "AI", if (enable) "Sending Even AI config: voice wake (\"Hey Even\") on, streaming responses enabled" else "Sending Even AI config: voice wake off")
            }
        }
        return ok
    }

    fun g2EvenAiSetVoiceWake(enable: Boolean) {
        val client = g2ClientOrNull() ?: return
        scope.launch { sendG2EvenAiConfigInternal(client, enable) }
    }

    /** UI button: simulate the glasses detecting "Hey Even" and open a mock AI session. */
    fun g2EvenAiSimulateHeyEven() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            if (!state.value.g2.evenAiActive) {
                g2EvenAiSessionId = if (g2EvenAiSessionId >= 999) 1 else g2EvenAiSessionId + 1
                g2EvenAiTurnId = 0L
                g2EvenAiHbCnt = 0
                val ctrl = EvenAiProto.ctrl(
                    magic = nextMagic(), status = EvenAiStatus.WAKE_UP,
                    sessionId = g2EvenAiSessionId, triggerSource = 1, displayLayer = 1
                )
                sendG2EvenAiInternal(client, ctrl, "AI_WAKE")
                onEvenAiWakeInternal(triggerSource = 1)
            }
        }
    }

    private fun onEvenAiWakeInternal(triggerSource: Int?) {
        val sourceLabel = when (triggerSource ?: 0) {
            1 -> "Hey Even (voice)"
            2 -> "Long press"
            3 -> "Menu"
            else -> "Unknown"
        }
        _state.update {
            it.copy(g2 = it.g2.copy(
                evenAiActive = true,
                evenAiStatus = "Invoked — listening",
                evenAiTrigger = sourceLabel,
                evenAiError = null,
                evenAiLastEvent = "WAKE_UP ($sourceLabel)"
            ))
        }
        log("SYS", "AI", "Even AI invoked: $sourceLabel (session=$g2EvenAiSessionId)")
        val client = g2Client ?: return
        g2EvenAiJob?.cancel()
        g2EvenAiJob = scope.launch {
            delay(80)
            if (client !== g2Client || !client.isReady || !state.value.g2.evenAiActive) return@launch
            sendG2EvenAiConfigInternal(client, enable = true, logIt = false)
            delay(60)
            if (client !== g2Client || !client.isReady || !state.value.g2.evenAiActive) return@launch
            enableAudioStreamInternal(client)
            if (client === g2Client && client.isReady && state.value.g2.evenAiActive) {
                startEvenAiHeartbeatLoop(client)
            }
        }
    }

    private fun startEvenAiHeartbeatLoop(client: BleGattClient) {
        g2EvenAiHeartbeatJob?.cancel()
        g2EvenAiHeartbeatJob = scope.launch {
            while (client === g2Client && client.isReady && state.value.g2.evenAiActive) {
                delay(5000)
                if (client !== g2Client || !client.isReady || !state.value.g2.evenAiActive) break
                g2EvenAiHbCnt = (g2EvenAiHbCnt + 1) and 0xFF
                val payload = EvenAiProto.heartbeat(nextMagic(), g2EvenAiSessionId, g2EvenAiHbCnt)
                sendG2EvenAiInternal(client, payload, "AI_HB")
            }
        }
    }

    /** UI button/text field: send a mock user question through the real Ask/Analyse/Reply packets. */
    fun g2EvenAiAskMock(question: String) {
        val client = g2ClientOrNull() ?: return
        val q = question.trim().ifEmpty { "Hello Even, what can you do?" }
        g2EvenAiReplyJob?.cancel()
        g2EvenAiReplyJob = scope.launch {
            if (!state.value.g2.evenAiActive) {
                g2EvenAiSessionId = if (g2EvenAiSessionId >= 999) 1 else g2EvenAiSessionId + 1
                g2EvenAiTurnId = 0L
                g2EvenAiHbCnt = 0
                val ctrl = EvenAiProto.ctrl(
                    magic = nextMagic(), status = EvenAiStatus.WAKE_UP,
                    sessionId = g2EvenAiSessionId, triggerSource = 1, displayLayer = 1
                )
                sendG2EvenAiInternal(client, ctrl, "AI_WAKE")
                onEvenAiWakeInternal(1)
                delay(300)
            }
            if (client !== g2Client || !client.isReady) return@launch
            val ask = EvenAiProto.ask(
                magic = nextMagic(), sessionId = g2EvenAiSessionId, text = q,
                cmdCnt = 0, streamEnable = 0, textMode = 0
            )
            sendG2EvenAiInternal(client, ask, "AI_ASK")
            _state.update {
                it.copy(g2 = it.g2.copy(
                    evenAiLastQuestion = q, evenAiLastAnswer = null,
                    evenAiStatus = "Analyzing", evenAiError = null
                ))
            }
            log("SYS", "AI", "Question (mock ASR): $q")
            mockEvenAiAnswer(client, q)
        }
    }

    private suspend fun mockEvenAiAnswer(client: BleGattClient, question: String) {
        if (client !== g2Client || !client.isReady) return
        val analyse = EvenAiProto.analyse(nextMagic(), g2EvenAiSessionId)
        sendG2EvenAiInternal(client, analyse, "AI_ANALYSE")
        delay(350)
        val turnId = ++g2EvenAiTurnId
        val answer = buildMockAiReply(question)
        log("SYS", "AI", "AI response (mock): ${answer.take(80)}")
        val chunks = EvenAiProto.splitText(answer, 512)
        val sb = StringBuilder()
        for ((i, chunk) in chunks.withIndex()) {
            if (client !== g2Client || !client.isReady) break
            val last = i == chunks.lastIndex
            val payload = EvenAiProto.reply(
                magic = nextMagic(), sessionId = g2EvenAiSessionId, text = chunk,
                cmdCnt = i, streamEnable = 1, textMode = 0,
                fTextEnd = if (last) 1 else 0, turnId = turnId, id = (i + 1).toLong()
            )
            val ok = sendG2EvenAiInternal(client, payload, "AI_REPLY")
            if (!ok) break
            sb.append(chunk)
            val partial = sb.toString()
            _state.update {
                it.copy(g2 = it.g2.copy(
                    evenAiLastAnswer = partial,
                    evenAiStatus = if (last) "Idle (response complete)" else "Streaming response (${i + 1}/${chunks.size})"
                ))
            }
            if (!last) delay(120)
        }
        // Keep the mock turn so HISTORY pages can be served over the real protocol.
        recordLocalAiHistory(question, answer)
    }

    private fun recordLocalAiHistory(question: String, answer: String) {
        ensureLocalHistorySeeded()
        val now = System.currentTimeMillis() / 1000
        localAiHistory.add(
            EvenAiHistoryRecord(
                createdAtUtcS = now,
                ask = com.even.kotlin.protocol.EvenAiAskInfo(text = question, turnId = g2EvenAiTurnId, id = (++evenAiRecordSeq).toLong()),
                reply = com.even.kotlin.protocol.EvenAiReplyInfo(text = answer, fTextEnd = 1, turnId = g2EvenAiTurnId, id = (++evenAiRecordSeq).toLong())
            )
        )
        while (localAiHistory.size > 100) localAiHistory.removeAt(0)
        refreshHistoryStateFromLocal()
    }

    private fun ensureLocalHistorySeeded() {
        if (localAiHistorySeeded) return
        localAiHistorySeeded = true
        val base = System.currentTimeMillis() / 1000 - 3 * 3600
        val seeds = listOf(
            "How is the weather today?" to "[Mock] It is sunny and 22°C today.",
            "What is on my schedule today?" to "[Mock] You have 3 events today: design review, walk, evening meeting.",
            "How to use translation" to "[Mock] You can enable live translation via the Translate service (0x05)."
        )
        seeds.forEachIndexed { i, (q, a) ->
            localAiHistory.add(
                EvenAiHistoryRecord(
                    createdAtUtcS = base + i * 600,
                    ask = com.even.kotlin.protocol.EvenAiAskInfo(text = q, turnId = (i + 1).toLong(), id = (++evenAiRecordSeq).toLong()),
                    reply = com.even.kotlin.protocol.EvenAiReplyInfo(text = a, fTextEnd = 1, turnId = (i + 1).toLong(), id = (++evenAiRecordSeq).toLong())
                )
            )
        }
        refreshHistoryStateFromLocal()
    }

    private fun historyRecordToUi(rec: EvenAiHistoryRecord, index: Int, topic: EvenAiHistoryTopic? = null, direction: Int = 0): EvenAiHistoryRecordUi {
        val timeText = if (rec.createdAtUtcS > 0) {
            java.text.SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(rec.createdAtUtcS * 1000))
        } else topic?.timeText ?: ""
        val stableId = (rec.reply?.id?.takeIf { it > 0 } ?: rec.ask?.id?.takeIf { it > 0 }?.plus(1) ?: (rec.createdAtUtcS and 0x7FFFFFFF)).toInt()
        return EvenAiHistoryRecordUi(
            id = stableId,
            createdAtUtcS = rec.createdAtUtcS,
            ask = rec.ask?.text ?: rec.prompt?.text ?: "",
            reply = rec.reply?.text ?: "",
            timeText = timeText,
            topicTitle = topic?.title ?: "",
            skillName = rec.skill?.let { EvenAiSkill.name(it.skillId) },
            agentName = rec.agentSwitchInfo?.primaryText,
            directionText = when (direction) {
                EvenAiHistoryDirection.LATEST -> "LATEST"
                EvenAiHistoryDirection.OLDER -> "OLDER"
                EvenAiHistoryDirection.NEWER -> "NEWER"
                else -> ""
            }
        )
    }

    private fun refreshHistoryStateFromLocal() {
        ensureLocalHistorySeeded()
        val ui = localAiHistory.mapIndexed { i, r -> historyRecordToUi(r, i + 1) }.reversed()
        _state.update { it.copy(g2 = it.g2.copy(evenAiHistoryRecords = ui)) }
    }

    private fun buildMockAiReply(question: String): String {
        val q = question.lowercase()
        val time = java.text.SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())
        return when {
            q.contains("weather") ->
                "[Mock] It is sunny and 22°C today. No live weather service is connected."
            q.contains("time") ->
                "[Mock] It is $time now."
            q.contains("schedule") || q.contains("calendar") ->
                "[Mock] You have 3 events today: design review, walk, evening meeting."
            q.contains("translate") || q.contains("translation") ->
                "[Mock] Translation is controlled via the Translate service (0x05). No real translation server is connected."
            q.contains("ring") || q.contains("r1") ->
                "[Mock] When the R1 ring is connected, you can check heart rate, steps, and battery in the app."
            q.contains("what can you do") || q.contains("what can") || q.contains("what do") ->
                "[Mock] You can test settings control, screen display, R1 ring status, and this Even AI conversation flow."
            else ->
                "[Mock] Sample response for \"$question\". Showing an in-app mock response instead of the Even AI server."
        }
    }

    // ---- Even AI HISTORY / SKILL (2.5.0 UI) ----

    private fun evenAiSkillToUi(info: EvenAiSkillInfo, active: Boolean = true): EvenAiSkillUi = EvenAiSkillUi(
        instanceId = info.skillInstanceId,
        skillId = info.skillId,
        skillName = EvenAiSkill.name(info.skillId),
        text = info.text,
        primaryText = info.actionUi?.primaryText ?: "",
        secondaryText = info.actionUi?.secondaryText ?: "",
        actions = info.actionUi?.actions?.map { it.actionId to it.text } ?: emptyList(),
        focusedActionId = info.actionUi?.focusedActionId ?: 0,
        selectionMode = info.actionUi?.selectionMode ?: 0,
        selectedActionIds = info.actionUi?.selectedActionIds ?: emptyList(),
        minSelectionCount = info.actionUi?.minSelectionCount ?: 0,
        maxSelectionCount = info.actionUi?.maxSelectionCount ?: 0,
        resultText = info.itemListUi?.resultText ?: "",
        textItems = info.itemListUi?.textList?.items ?: emptyList(),
        secondaryTexts = info.itemListUi?.textList?.secondaryTexts ?: emptyList(),
        todoItems = info.itemListUi?.todoList?.map { it.title to it.completed } ?: emptyList(),
        calendarItems = info.itemListUi?.calendarList?.map { "${it.title} / ${it.timeText} / ${it.locationText}" } ?: emptyList(),
        featureId = info.featureUi?.feature,
        featureName = info.featureUi?.let { EvenAiSkillFeature.name(it.feature) },
        featurePrimary = info.featureUi?.primaryText ?: "",
        featureSecondary = info.featureUi?.secondaryText ?: "",
        brightnessPercent = info.valueUi?.brightnessPercent,
        distance = info.valueUi?.distance,
        heightLevel = info.valueUi?.heightLevel,
        valueResultText = info.valueUi?.resultText ?: "",
        fTextEnd = info.fTextEnd,
        active = active,
        updatedAt = timeFormat.format(Date())
    )

    private fun mergeSkillUi(old: EvenAiSkillUi?, incoming: EvenAiSkillUi): EvenAiSkillUi {
        if (old == null) return incoming
        fun <T> pick(a: T, b: T, empty: T): T = if (b == empty) a else b
        return incoming.copy(
            skillId = if (incoming.skillId == EvenAiSkill.NONE) old.skillId else incoming.skillId,
            skillName = if (incoming.skillId == EvenAiSkill.NONE) old.skillName else incoming.skillName,
            text = pick(old.text, incoming.text, ""),
            primaryText = pick(old.primaryText, incoming.primaryText, ""),
            secondaryText = pick(old.secondaryText, incoming.secondaryText, ""),
            actions = if (incoming.actions.isEmpty()) old.actions else incoming.actions,
            focusedActionId = if (incoming.focusedActionId == 0) old.focusedActionId else incoming.focusedActionId,
            selectionMode = if (incoming.selectionMode == 0) old.selectionMode else incoming.selectionMode,
            selectedActionIds = if (incoming.selectedActionIds.isEmpty()) old.selectedActionIds else incoming.selectedActionIds,
            minSelectionCount = if (incoming.minSelectionCount == 0) old.minSelectionCount else incoming.minSelectionCount,
            maxSelectionCount = if (incoming.maxSelectionCount == 0) old.maxSelectionCount else incoming.maxSelectionCount,
            resultText = pick(old.resultText, incoming.resultText, ""),
            textItems = if (incoming.textItems.isEmpty()) old.textItems else incoming.textItems,
            secondaryTexts = if (incoming.secondaryTexts.isEmpty()) old.secondaryTexts else incoming.secondaryTexts,
            todoItems = if (incoming.todoItems.isEmpty()) old.todoItems else incoming.todoItems,
            calendarItems = if (incoming.calendarItems.isEmpty()) old.calendarItems else incoming.calendarItems,
            featureId = incoming.featureId ?: old.featureId,
            featureName = incoming.featureName ?: old.featureName,
            featurePrimary = pick(old.featurePrimary, incoming.featurePrimary, ""),
            featureSecondary = pick(old.featureSecondary, incoming.featureSecondary, ""),
            brightnessPercent = incoming.brightnessPercent ?: old.brightnessPercent,
            distance = incoming.distance ?: old.distance,
            heightLevel = incoming.heightLevel ?: old.heightLevel,
            valueResultText = pick(old.valueResultText, incoming.valueResultText, ""),
            fTextEnd = maxOf(old.fTextEnd, incoming.fTextEnd),
            active = old.active && incoming.active
        )
    }

    private fun upsertEvenAiSkillInternal(ui: EvenAiSkillUi, select: Boolean = true) {
        _state.update { st ->
            val old = st.g2.evenAiSkills.lastOrNull { it.instanceId == ui.instanceId }
            val merged = mergeSkillUi(old, ui)
            val list = st.g2.evenAiSkills.filterNot { it.instanceId == ui.instanceId } + merged
            st.copy(g2 = st.g2.copy(
                evenAiSkills = list.takeLast(20),
                evenAiSelectedSkill = if (select) merged else st.g2.evenAiSelectedSkill,
                evenAiStatus = "Skill UI: ${merged.skillName} (#${merged.instanceId})"
            ))
        }
    }

    /** Sends a HISTORY_PAGE_REQUEST (command 12, field 16) to the glasses. */
    fun g2EvenAiRequestHistory(direction: Int, anchorId: Long = 0, maxRecords: Int = 20) {
        val client = g2ClientOrNull() ?: return
        val reqId = (++evenAiHistoryReqId) and 0xFF
        scope.launch {
            val ok = sendG2(client, G2Sid.UI_EVEN_AI,
                EvenAiProto.historyPageRequest(nextMagic(), g2EvenAiSessionId, reqId, direction, anchorId, maxRecords),
                true, "AI_HISTORY_REQ")
            val dirLabel = when (direction) {
                EvenAiHistoryDirection.LATEST -> "LATEST"
                EvenAiHistoryDirection.OLDER -> "OLDER"
                EvenAiHistoryDirection.NEWER -> "NEWER"
                else -> "UNKNOWN"
            }
            _state.update { it.copy(g2 = it.g2.copy(
                evenAiHistoryStatus = if (ok) "Request sent: $dirLabel (requestId=$reqId)" else "Request send failed",
                evenAiLastHistoryRequestId = reqId
            )) }
            log("SYS", "AI", "HISTORY_PAGE_REQUEST direction=$dirLabel requestId=$reqId anchor=$anchorId max=$maxRecords → ${if (ok) "sent" else "failed"}")
        }
    }

    /** Serves the local mock history to the glasses using official PAGE_ITEM/PAGE_END packets. */
    fun g2EvenAiServeLocalHistory(request: EvenAiHistoryPageRequest? = null) {
        val client = g2ClientOrNull() ?: return
        ensureLocalHistorySeeded()
        val req = request ?: EvenAiHistoryPageRequest(
            requestId = ((++evenAiHistoryReqId) and 0xFF),
            direction = EvenAiHistoryDirection.LATEST, anchorId = 0, maxRecords = 20
        )
        scope.launch {
            sendHistoryPageInternal(client, req)
        }
    }

    private suspend fun sendHistoryPageInternal(client: BleGattClient, req: EvenAiHistoryPageRequest) {
        if (client !== g2Client || !client.isReady) return
        ensureLocalHistorySeeded()
        val sorted = localAiHistory.sortedBy { it.createdAtUtcS }
        val max = req.maxRecords.takeIf { it > 0 } ?: 20
        val page: List<EvenAiHistoryRecord> = when (req.direction) {
            EvenAiHistoryDirection.OLDER ->
                if (req.anchorId == 0L) sorted.take(max) else sorted.filter { it.createdAtUtcS < req.anchorId }.takeLast(max)
            EvenAiHistoryDirection.NEWER ->
                if (req.anchorId == 0L) sorted.takeLast(max) else sorted.filter { it.createdAtUtcS > req.anchorId }.take(max)
            else -> sorted.takeLast(max)
        }
        val oldest = sorted.minOfOrNull { it.createdAtUtcS } ?: 0
        val newest = sorted.maxOfOrNull { it.createdAtUtcS } ?: 0
        val hasOlder = page.isNotEmpty() && page.minOf { it.createdAtUtcS } > oldest
        val hasNewer = page.isNotEmpty() && page.maxOf { it.createdAtUtcS } < newest

        log("SYS", "AI", "HISTORY response: requestId=${req.requestId} direction=${req.direction} items=${page.size} hasOlder=$hasOlder hasNewer=$hasNewer")
        val topic = EvenAiHistoryTopic(
            topicId = 1, anchorId = page.maxOfOrNull { it.createdAtUtcS } ?: 0,
            title = "Even AI conversation history", startAtUtcS = page.minOfOrNull { it.createdAtUtcS } ?: 0,
            endAtUtcS = page.maxOfOrNull { it.createdAtUtcS } ?: 0,
            recordCount = page.size,
            timeText = if (page.isNotEmpty()) java.text.SimpleDateFormat("MM-dd HH:mm", Locale.getDefault())
                .format(Date((page.lastOrNull()?.createdAtUtcS ?: 0) * 1000)) else ""
        )
        var sent = 0
        page.forEachIndexed { idx, rec ->
            val pkt = EvenAiProto.historyPageItem(
                magic = nextMagic(), sessionId = g2EvenAiSessionId,
                requestId = req.requestId, direction = req.direction, itemIndex = idx,
                record = rec, topic = if (idx == 0) topic else null
            )
            if (sendG2EvenAiInternal(client, pkt, "AI_HISTORY_ITEM")) sent++ else return@forEachIndexed
            delay(40)
        }
        sendG2EvenAiInternal(client, EvenAiProto.historyPageEnd(
            magic = nextMagic(), sessionId = g2EvenAiSessionId,
            requestId = req.requestId, direction = req.direction,
            itemCount = sent, hasOlder = hasOlder, hasNewer = hasNewer
        ), "AI_HISTORY_END")
        _state.update { it.copy(g2 = it.g2.copy(
            evenAiHistoryStatus = "Local history sent: ${sent} items (requestId=${req.requestId})",
            evenAiHistoryPageInfo = "items=$sent hasOlder=$hasOlder hasNewer=$hasNewer"
        )) }
    }

    private fun handleEvenAiHistoryPacket(p: EvenAiPacket) {
        val hist = p.history ?: return
        when (hist.packetType) {
            EvenAiHistoryPacketType.PAGE_REQUEST -> {
                val req = hist.pageRequest ?: EvenAiHistoryPageRequest()
                log("SYS", "AI", "Glasses HISTORY request received: requestId=${req.requestId} direction=${req.direction} anchor=${req.anchorId} max=${req.maxRecords} → responding with local history")
                _state.update { it.copy(g2 = it.g2.copy(
                    evenAiHistoryStatus = "Glasses page request received (dir=${req.direction})",
                    evenAiLastHistoryRequestId = req.requestId
                )) }
                val client = g2Client
                if (client != null) {
                    scope.launch { sendHistoryPageInternal(client, req) }
                }
            }
            EvenAiHistoryPacketType.PAGE_ITEM -> hist.pageItem?.let { item ->
                val rec = item.record?.let { historyRecordToUi(it, item.itemIndex, item.topic, item.direction) }
                if (rec != null) {
                    _state.update { st ->
                        val cur = st.g2
                        val merged = (cur.evenAiHistoryRecords.filterNot { it.id == rec.id && it.createdAtUtcS == rec.createdAtUtcS } + rec)
                            .sortedBy { it.createdAtUtcS }
                        st.copy(g2 = cur.copy(
                            evenAiHistoryRecords = merged,
                            evenAiHistoryStatus = "Page item received #${item.itemIndex} (requestId=${item.requestId})"
                        ))
                    }
                }
                log("SYS", "AI", "HISTORY_PAGE_ITEM requestId=${item.requestId} dir=${item.direction} idx=${item.itemIndex} " +
                    "ask='${item.record?.ask?.text?.take(30) ?: ""}' reply='${item.record?.reply?.text?.take(30) ?: ""}' topic='${item.topic?.title ?: ""}'")
            }
            EvenAiHistoryPacketType.PAGE_END -> hist.pageEnd?.let { end ->
                val label = "Complete: ${end.itemCount} items (status=${end.status}, older=${end.hasOlder}, newer=${end.hasNewer})"
                _state.update { it.copy(g2 = it.g2.copy(
                    evenAiHistoryStatus = label,
                    evenAiHistoryPageInfo = "requestId=${end.requestId} dir=${end.direction} items=${end.itemCount} older=${end.hasOlder} newer=${end.hasNewer}"
                )) }
                log("SYS", "AI", "HISTORY_PAGE_END requestId=${end.requestId} direction=${end.direction} status=${end.status} " +
                    "items=${end.itemCount} hasOlder=${end.hasOlder} hasNewer=${end.hasNewer}")
            }
            EvenAiHistoryPacketType.UNKNOWN -> log("SYS", "AI", "HISTORY UNKNOWN packet payload=${Hex.encode(p.raw).take(48)}")
        }
        hist.deleteRecord?.let { d ->
            localAiHistory.removeAll { it.createdAtUtcS == d.createdAtUtcS && it.reply?.id == d.id }
            refreshHistoryStateFromLocal()
            _state.update { it.copy(g2 = it.g2.copy(evenAiHistoryStatus = "Record deleted id=${d.id} @${d.createdAtUtcS}")) }
        }
        hist.deleteTopic?.let { d ->
            localAiHistory.removeAll { it.createdAtUtcS in d.startAtUtcS..d.endAtUtcS }
            refreshHistoryStateFromLocal()
            _state.update { it.copy(g2 = it.g2.copy(evenAiHistoryStatus = "Topic deleted topic=${d.topicId} (${d.recordCount})")) }
        }
        hist.errorCode.takeIf { it != 0 }?.let { err ->
            _state.update { it.copy(g2 = it.g2.copy(evenAiHistoryStatus = "HISTORY error code=$err")) }
        }
    }

    private fun handleEvenAiSkillPacket(info: EvenAiSkillInfo) {
        val ui = evenAiSkillToUi(info)
        upsertEvenAiSkillInternal(ui)
        log("SYS", "AI", "SKILL_INFO #${info.skillInstanceId} ${EvenAiSkill.name(info.skillId)} " +
            "text='${info.text.take(40)}' action='${info.actionUi?.primaryText ?: ""}' " +
            "items=${info.itemListUi?.textList?.items?.size ?: 0} fTextEnd=${info.fTextEnd}")
    }

    /** Sends a demo SKILL packet (command 6, field 8) with realistic UI payload for the selected skill. */
    fun g2EvenAiSendDemoSkill(skillId: Int) {
        val client = g2ClientOrNull() ?: return
        val instanceId = ++evenAiSkillInstanceSeq
        val now = System.currentTimeMillis()
        val base = EvenAiSkillInfo(
            streamEnable = 0, skillId = skillId, skillInstanceId = instanceId,
            fTextEnd = 1, turnId = g2EvenAiTurnId, id = (instanceId % 1000).toLong()
        )
        val info: EvenAiSkillInfo = when (skillId) {
            EvenAiSkill.BRIGHTNESS, EvenAiSkill.AUTO_BRIGHTNESS -> base.copy(
                text = "Adjust brightness?",
                actionUi = EvenAiSkillActionUI(
                    primaryText = "Brightness", secondaryText = "Current ${state.value.g2.settings.brightness}%",
                    actions = listOf(
                        EvenAiSkillActionItem(1, "Brighter"), EvenAiSkillActionItem(2, "Darker"), EvenAiSkillActionItem(3, "Auto")
                    ),
                    focusedActionId = 1, selectionMode = 0, minSelectionCount = 1, maxSelectionCount = 1
                ),
                valueUi = EvenAiSkillValueUI(
                    brightnessPercent = state.value.g2.settings.brightness,
                    distance = 0, heightLevel = 1, resultText = "Brightness ${state.value.g2.settings.brightness}%"
                ),
                featureUi = EvenAiSkillFeatureUI(EvenAiSkillFeature.NONE, "Brightness", "Glasses brightness control")
            )
            EvenAiSkill.TRANSLATE_CTRL -> base.copy(
                text = "Select a translation language pair",
                featureUi = EvenAiSkillFeatureUI(EvenAiSkillFeature.TRANSLATE, "Translate", "Live translation"),
                itemListUi = EvenAiSkillItemListUI(
                    resultText = "Translation language",
                    textList = EvenAiSkillTextList(
                        items = listOf("Korean → English", "Korean → Japanese", "Korean → Chinese", "English → Korean"),
                        secondaryTexts = listOf("Current pair: ${state.value.apps.translate.languagePair}")
                    )
                ),
                actionUi = EvenAiSkillActionUI("Start translation", "Select a language, then confirm", focusedActionId = 1)
            )
            EvenAiSkill.QUICKLIST -> base.copy(
                text = "Quicklist items",
                featureUi = EvenAiSkillFeatureUI(EvenAiSkillFeature.NONE, "Quicklist", "To-do list"),
                itemListUi = EvenAiSkillItemListUI(
                    resultText = "Today's tasks",
                    todoList = state.value.quicklist.take(5).map { EvenAiSkillTodoItem(it.text, "", it.done) }
                        .ifEmpty { listOf(EvenAiSkillTodoItem("Drink water", "Today", false), EvenAiSkillTodoItem("Bring an umbrella", "Today", true)) }
                )
            )
            EvenAiSkill.NOTE -> base.copy(
                text = "Recent notes",
                featureUi = EvenAiSkillFeatureUI(EvenAiSkillFeature.NONE, "Notes", "Notes list"),
                itemListUi = EvenAiSkillItemListUI(
                    resultText = "Notes: ${state.value.notes.size}",
                    textList = EvenAiSkillTextList(
                        items = state.value.notes.take(4).map { it.title }.ifEmpty { listOf("Welcome", "Meeting notes") },
                        secondaryTexts = state.value.notes.take(4).map { it.body.take(24) }
                    )
                ),
                actionUi = EvenAiSkillActionUI("Open note", "Shows the selected note", focusedActionId = 1)
            )
            EvenAiSkill.CALENDAR -> base.copy(
                text = "Today's schedule",
                featureUi = EvenAiSkillFeatureUI(EvenAiSkillFeature.NONE, "schedule", "Calendar"),
                itemListUi = EvenAiSkillItemListUI(
                    resultText = "Today's schedule",
                    calendarList = state.value.events.take(4).map { EvenAiSkillCalendarItem(it.title, it.time, it.location) }
                        .ifEmpty { listOf(EvenAiSkillCalendarItem("Design review", "10:00-11:00", "Meeting room A")) }
                ),
                actionUi = EvenAiSkillActionUI("View schedule", "Shows the schedule on the glasses", focusedActionId = 1)
            )
            else -> base.copy(
                text = "${EvenAiSkill.name(skillId)} — run this skill?",
                actionUi = EvenAiSkillActionUI(
                    primaryText = "${EvenAiSkill.name(skillId)} Run",
                    secondaryText = "Confirm to run the selected action",
                    actions = listOf(EvenAiSkillActionItem(1, "Confirm"), EvenAiSkillActionItem(2, "Cancel")),
                    focusedActionId = 1, minSelectionCount = 1, maxSelectionCount = 1
                ),
                itemListUi = EvenAiSkillItemListUI(
                    resultText = EvenAiSkill.name(skillId),
                    textList = EvenAiSkillTextList(listOf("Feature 1", "Feature 2", "Feature 3"))
                )
            )
        }
        scope.launch {
            val ok = sendG2EvenAiInternal(client, EvenAiProto.skill(nextMagic(), g2EvenAiSessionId, info), "AI_SKILL")
            val ui = evenAiSkillToUi(info)
            upsertEvenAiSkillInternal(ui)
            log("SYS", "AI", "Demo SKILL sent: ${ui.skillName} #$instanceId (actions=${ui.actions.size}, textList=${ui.textItems.size}) → ${if (ok) "sent" else "failed"}")
        }
    }

    fun g2EvenAiConfirmSkill(instanceId: Int, selectedActionIds: List<Int>) {
        val client = g2ClientOrNull() ?: return
        val skill = state.value.g2.evenAiSelectedSkill?.takeIf { it.instanceId == instanceId }
            ?: state.value.g2.evenAiSkills.lastOrNull { it.instanceId == instanceId }
        scope.launch {
            val ok = sendG2EvenAiInternal(client, EvenAiProto.skillActionConfirm(
                nextMagic(), g2EvenAiSessionId, instanceId, selectedActionIds
            ), "AI_SKILL_CONFIRM")
            val actionText = selectedActionIds.joinToString(",") { id ->
                skill?.actions?.firstOrNull { it.first == id }?.second ?: "#$id"
            }
            val updated = skill?.copy(selectedActionIds = selectedActionIds, active = false, updatedAt = timeFormat.format(Date()))
            if (updated != null) upsertEvenAiSkillInternal(updated)
            _state.update { it.copy(g2 = it.g2.copy(
                evenAiSkillEvent = "SKILL_ACTION_CONFIRM #$instanceId actions=[$actionText] (${if (ok) "sent" else "failed"})"
            )) }
            log("SYS", "AI", "SKILL_ACTION_CONFIRM #$instanceId actions=$selectedActionIds ($actionText) → ${if (ok) "sent" else "failed"}")
            // Mock side effects for demo skills
            if (skill?.skillId == EvenAiSkill.BRIGHTNESS || skill?.skillId == EvenAiSkill.AUTO_BRIGHTNESS) {
                val cur = state.value.g2.settings.brightness ?: 60
                val target = when (selectedActionIds.firstOrNull()) {
                    1 -> (cur + 10).coerceAtMost(100)
                    2 -> (cur - 10).coerceAtLeast(0)
                    else -> 60
                }
                log("SYS", "AI", "Brightness skill confirmed → mock brightness ${cur}% → ${target}%")
            } else if (skill?.skillId == EvenAiSkill.TRANSLATE_CTRL) {
                log("SYS", "AI", "Translation skill confirmed → Translate service state: ${state.value.apps.translate.status}")
            }
        }
    }

    fun g2EvenAiCancelSkill(instanceId: Int) {
        val client = g2ClientOrNull() ?: return
        val skill = state.value.g2.evenAiSelectedSkill?.takeIf { it.instanceId == instanceId }
            ?: state.value.g2.evenAiSkills.lastOrNull { it.instanceId == instanceId }
        scope.launch {
            val ok = sendG2EvenAiInternal(client, EvenAiProto.skillActionCancel(nextMagic(), g2EvenAiSessionId, instanceId), "AI_SKILL_CANCEL")
            skill?.let { upsertEvenAiSkillInternal(it.copy(active = false, updatedAt = timeFormat.format(Date()))) }
            _state.update { it.copy(g2 = it.g2.copy(evenAiSkillEvent = "SKILL_ACTION_CANCEL #$instanceId (${if (ok) "sent" else "failed"})")) }
            log("SYS", "AI", "SKILL_ACTION_CANCEL #$instanceId → ${if (ok) "sent" else "failed"}")
        }
    }

    fun g2EvenAiSkillTimeout(instanceId: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val ok = sendG2EvenAiInternal(client, EvenAiProto.skillActionConfirmTimeout(nextMagic(), g2EvenAiSessionId, instanceId), "AI_SKILL_TIMEOUT")
            _state.update { it.copy(g2 = it.g2.copy(evenAiSkillEvent = "SKILL_ACTION_CONFIRM_TIMEOUT #$instanceId (${if (ok) "sent" else "failed"})")) }
            log("SYS", "AI", "SKILL_ACTION_CONFIRM_TIMEOUT #$instanceId → ${if (ok) "sent" else "failed"}")
        }
    }

    fun g2EvenAiSuggestionConfirm(suggestionId: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val ok = sendG2EvenAiInternal(client, EvenAiProto.suggestionConfirm(nextMagic(), g2EvenAiSessionId, suggestionId), "AI_SUGGESTION_CONFIRM")
            _state.update { it.copy(g2 = it.g2.copy(evenAiLastSuggestionId = suggestionId, evenAiSkillEvent = "SUGGESTION_CONFIRM #$suggestionId (${if (ok) "sent" else "failed"})")) }
            log("SYS", "AI", "SUGGESTION_CONFIRM #$suggestionId → ${if (ok) "sent" else "failed"}")
        }
    }

    fun g2EvenAiSendAgentMenu() {
        val client = g2ClientOrNull() ?: return
        val agents = listOf(
            EvenAiAgentItem(1, "Even AI"),
            EvenAiAgentItem(2, "Muse"),
            EvenAiAgentItem(3, "Grok Bot"),
            EvenAiAgentItem(4, "Hark Pro"),
            EvenAiAgentItem(5, "Custom agent")
        )
        val menu = EvenAiAgentMenuInfo(revision = 1, currentAgentId = 1, items = agents)
        scope.launch {
            sendG2(client, G2Sid.UI_EVEN_AI, EvenAiProto.agentMenu(nextMagic(), 0, menu), true, "AI_AGENT_MENU")
            _state.update { st -> st.copy(g2 = st.g2.copy(
                evenAiAgents = agents.map { it.name }, evenAiCurrentAgent = "Even AI"
            )) }
            log("SYS", "AI", "Demo agent menu sent (${agents.joinToString { it.name }})")
        }
    }

    fun g2EvenAiSelectAgent(agentId: Int, agentName: String) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_EVEN_AI, EvenAiProto.agentSwitchRequest(
                nextMagic(), g2EvenAiSessionId,
                EvenAiAgentSwitchRequest(requestId = nextMagic(), revision = 1, agentId = agentId)
            ), true, "AI_AGENT_REQ")
            _state.update { st -> st.copy(g2 = st.g2.copy(evenAiCurrentAgent = agentName, evenAiStatus = "Agent switch request: $agentName")) }
        }
    }

    fun g2EvenAiHome() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_EVEN_AI, EvenAiProto.home(
                nextMagic(), g2EvenAiSessionId, "How can I help?",
                listOf(1 to "What is on my schedule today?", 2 to "How is the weather", 3 to "Translate this")
            ), true, "AI_HOME")
        }
    }

    fun g2EvenAiExit() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val payload = EvenAiProto.ctrl(
                magic = nextMagic(), status = EvenAiStatus.EXIT, sessionId = g2EvenAiSessionId
            )
            sendG2EvenAiInternal(client, payload, "AI_EXIT")
            finishEvenAiInternal(client, "Ended")
        }
    }

    fun g2EvenAiSendEvent(event: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val payload = EvenAiProto.event(nextMagic(), g2EvenAiSessionId, event)
            sendG2EvenAiInternal(client, payload, "AI_EVENT")
        }
    }

    private suspend fun finishEvenAiInternal(client: BleGattClient, reason: String) {
        g2EvenAiJob?.cancel()
        g2EvenAiJob = null
        g2EvenAiReplyJob?.cancel()
        g2EvenAiReplyJob = null
        g2EvenAiHeartbeatJob?.cancel()
        g2EvenAiHeartbeatJob = null
        val wasStreaming = state.value.g2.micStreaming || state.value.g2.evenAiActive
        _state.update {
            it.copy(g2 = it.g2.copy(
                evenAiActive = false, evenAiStatus = reason, micStreaming = false
            ))
        }
        if (wasStreaming) disableAudioStreamInternal(client)
        log("SYS", "AI", "Even AI session ended: $reason")
    }

    private fun handleG2EvenAi(message: G2Message) {
        val p = EvenAiProto.parse(message.payload)
        val summary = buildString {
            append("EvenAI cmd=${p.commandId} magic=${p.magic} session=${p.sessionId}")
            p.ctrl?.let { append(" ctrl(status=${it.status}, err=${it.errorCode}, src=${it.triggerSource}, layer=${it.displayLayer})") }
            p.vad?.let { append(" vad(${it.vadStatus}, err=${it.errorCode})") }
            p.ask?.let { append(" ask('${it.text.take(40)}', cmd=${it.cmdCnt}, end=${it.replaceFrom}, turn=${it.turnId}, id=${it.id})") }
            p.analyseError?.let { append(" analyse(err=$it)") }
            p.reply?.let { append(" reply('${it.text.take(40)}', end=${it.fTextEnd}, cmd=${it.cmdCnt}, turn=${it.turnId}, id=${it.id})") }
            p.event?.let { append(" event(${it.event}, err=${it.errorCode})") }
            p.heartbeat?.let { append(" hb(${it.hbCnt}, err=${it.errorCode})") }
            p.prompt?.let { append(" prompt(type=${it.promptType}, text='${it.text.take(40)}')") }
            p.home?.let { append(" home(greeting='${it.greeting.take(40)}', suggestions=${it.suggestions.size})") }
            p.commError?.let { append(" commErr=$it") }
            p.config?.let { append(" cfg(voice=${it.voiceSwitch}, speed=${it.streamSpeed}, duplex=${it.duplexMode}, stream=${it.streamEnable}, autoExit=${it.autoExitTimeoutS})") }
            p.agentMenu?.let { append(" agentMenu(rev=${it.revision}, cur=${it.currentAgentId}, items=${it.items.joinToString { a -> a.name }})") }
            p.agentMenuReq.takeIf { it }?.let { append(" agentMenuReq") }
            p.agentSwitchReq?.let { append(" agentSwitchReq(req=${it.requestId}, agent=${it.agentId}, rev=${it.revision})") }
            p.agentSwitchRsp?.let { append(" agentSwitchRsp(req=${it.requestId}, result=${it.result}, cur=${it.currentAgentId})") }
            p.agentSwitchInfo?.let { append(" agentSwitchInfo(${it.primaryText}/${it.secondaryText})") }
            p.skill?.let { append(" skill(#${it.skillInstanceId}, id=${it.skillId}/${EvenAiSkill.name(it.skillId)}, text='${it.text.take(30)}', actions=${it.actionUi?.actions?.size ?: 0}, items=${it.itemListUi?.textList?.items?.size ?: 0}, end=${it.fTextEnd})") }
            p.history?.let { h ->
                append(" history(type=${h.packetType}")
                h.pageRequest?.let { append(" req=${it.requestId} dir=${it.direction} anchor=${it.anchorId} max=${it.maxRecords}") }
                h.pageItem?.let { append(" item=${it.itemIndex}/${it.requestId} ask='${it.record?.ask?.text?.take(24) ?: ""}' reply='${it.record?.reply?.text?.take(24) ?: ""}'") }
                h.pageEnd?.let { append(" end=${it.itemCount} status=${it.status} older=${it.hasOlder} newer=${it.hasNewer}") }
                append(")")
            }
        }
        log("RX", "AI", summary, Hex.encode(message.payload))

        p.ctrl?.let { ctrl ->
            when (ctrl.status) {
                EvenAiStatus.WAKE_UP -> {
                    if (!state.value.g2.evenAiActive) onEvenAiWakeInternal(ctrl.triggerSource)
                }
                EvenAiStatus.EXIT, EvenAiStatus.STANDBY -> {
                    val client = g2Client
                    if (client != null) {
                        scope.launch {
                            finishEvenAiInternal(client, if (ctrl.status == EvenAiStatus.EXIT) "Ended from glasses" else "Idle")
                        }
                    }
                }
            }
            if (ctrl.errorCode != 0) {
                _state.update { it.copy(g2 = it.g2.copy(evenAiError = "EvenAI ctrl error ${ctrl.errorCode}")) }
            }
        }
        p.vad?.let { vad ->
            when (vad.vadStatus) {
                1 -> {
                    _state.update { it.copy(g2 = it.g2.copy(evenAiStatus = "Voice detected (VAD start)", evenAiLastEvent = "VAD_START")) }
                    log("SYS", "AI", "VAD start — speak now")
                }
                2 -> {
                    _state.update { it.copy(g2 = it.g2.copy(evenAiStatus = "Voice input complete (VAD end)", evenAiLastEvent = "VAD_END")) }
                    log("SYS", "AI", "VAD end — generating mock ASR/response")
                    if (state.value.g2.evenAiActive) {
                        g2EvenAiAskMock("Hey Even, what's on my schedule today?")
                    }
                }
                3 -> {
                    _state.update { it.copy(g2 = it.g2.copy(evenAiStatus = "Input timed out (VAD timeout)", evenAiLastEvent = "VAD_TIMEOUT")) }
                }
            }
        }
        p.event?.let { ev ->
            val name = when (ev.event) {
                EvenAiEventType.SCROLL -> "SCROLL"
                EvenAiEventType.STREAM_COMPLETE -> "STREAM_COMPLETE"
                EvenAiEventType.DOUBLE_CLICK -> "DOUBLE_CLICK"
                EvenAiEventType.LONG_PRESS -> "LONG_PRESS"
                EvenAiEventType.SKILL_ACTION_CONFIRM -> "SKILL_ACTION_CONFIRM"
                EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT -> "SKILL_ACTION_CONFIRM_TIMEOUT"
                EvenAiEventType.SKILL_ACTION_CANCEL -> "SKILL_ACTION_CANCEL"
                EvenAiEventType.SUGGESTION_CONFIRM -> "SUGGESTION_CONFIRM"
                EvenAiEventType.HOME_REQUEST -> "HOME_REQUEST"
                else -> "EVENT_${ev.event}"
            }
            _state.update { it.copy(g2 = it.g2.copy(evenAiLastEvent = name)) }
            log("SYS", "AI", "Even AI event: $name (src=${ev.errorCode})")
            when (ev.event) {
                EvenAiEventType.SKILL_ACTION_CONFIRM -> {
                    val sa = ev.skillAction
                    val id = sa?.skillInstanceId ?: 0
                    val actions = sa?.selectedActionIds ?: emptyList()
                    val skill = state.value.g2.evenAiSelectedSkill?.takeIf { it.instanceId == id }
                        ?: state.value.g2.evenAiSkills.lastOrNull { it.instanceId == id }
                    skill?.let { upsertEvenAiSkillInternal(it.copy(selectedActionIds = actions, active = false, updatedAt = timeFormat.format(Date()))) }
                    val actionText = actions.joinToString(",") { a -> skill?.actions?.firstOrNull { it.first == a }?.second ?: "#$a" }
                    _state.update { it.copy(g2 = it.g2.copy(evenAiSkillEvent = "SKILL_ACTION_CONFIRM received #$id [$actionText]")) }
                    log("SYS", "AI", "Skill confirm received #$id actions=$actions ($actionText)")
                }
                EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT -> {
                    val id = ev.skillActionConfirmTimeout?.skillInstanceId ?: 0
                    state.value.g2.evenAiSkills.lastOrNull { it.instanceId == id }?.let {
                        upsertEvenAiSkillInternal(it.copy(active = false, updatedAt = timeFormat.format(Date())))
                    }
                    _state.update { it.copy(g2 = it.g2.copy(evenAiSkillEvent = "SKILL_ACTION_CONFIRM_TIMEOUT received #$id")) }
                    log("SYS", "AI", "Skill confirm timeout received #$id")
                }
                EvenAiEventType.SKILL_ACTION_CANCEL -> {
                    val id = ev.skillActionCancel?.skillInstanceId ?: 0
                    state.value.g2.evenAiSkills.lastOrNull { it.instanceId == id }?.let {
                        upsertEvenAiSkillInternal(it.copy(active = false, updatedAt = timeFormat.format(Date())))
                    }
                    _state.update { it.copy(g2 = it.g2.copy(evenAiSkillEvent = "SKILL_ACTION_CANCEL received #$id")) }
                    log("SYS", "AI", "Skill cancel received #$id")
                }
                EvenAiEventType.SUGGESTION_CONFIRM -> {
                    val sid = ev.suggestionConfirm?.suggestionId ?: 0
                    _state.update { it.copy(g2 = it.g2.copy(
                        evenAiLastSuggestionId = sid,
                        evenAiSkillEvent = "SUGGESTION_CONFIRM received #$sid"
                    )) }
                    log("SYS", "AI", "Suggestion confirm received suggestionId=$sid")
                }
                EvenAiEventType.STREAM_COMPLETE ->
                    _state.update { it.copy(g2 = it.g2.copy(evenAiStatus = "Idle (response complete)")) }
                EvenAiEventType.HOME_REQUEST -> {
                    if (state.value.g2.evenAiActive && g2EvenAiReplyJob?.isActive != true) {
                        val client = g2Client
                        if (client != null) {
                            scope.launch {
                                sendG2(client, G2Sid.UI_EVEN_AI, EvenAiProto.home(
                                    nextMagic(), p.sessionId, "How can I help?",
                                    listOf(1 to "What is on my schedule today?", 2 to "How is the weather", 3 to "Translate this")
                                ), true, "AI_HOME")
                                log("SYS", "AI", "EvenAI home screen response sent")
                            }
                        } else g2EvenAiAskMock("Back at the home screen. What can I help with?")
                    }
                }
            }
        }
        p.heartbeat?.let {
            _state.update { st -> st.copy(g2 = st.g2.copy(evenAiLastEvent = "HEARTBEAT ${it.hbCnt}")) }
        }
        p.prompt?.let { pr ->
            val label = when (pr.promptType) {
                1 -> "Network error"
                4 -> "Not understood"
                7 -> "ASR server error"
                8 -> "AI server error"
                10 -> "Agent disconnected"
                else -> "Prompt ${pr.promptType}"
            }
            _state.update { it.copy(g2 = it.g2.copy(evenAiError = label, evenAiStatus = label)) }
        }
        p.reply?.let { rep ->
            if (rep.text.isNotEmpty()) {
                _state.update { it.copy(g2 = it.g2.copy(evenAiLastAnswer = rep.text)) }
            }
        }
        p.ask?.let { ask ->
            if (ask.text.isNotEmpty()) {
                _state.update { it.copy(g2 = it.g2.copy(evenAiLastQuestion = ask.text)) }
            }
        }
        p.skill?.let { handleEvenAiSkillPacket(it) }
        p.history?.let { handleEvenAiHistoryPacket(p) }
        if (p.agentMenuReq) {
            log("SYS", "AI", "EvenAI agent menu request received → sending demo agent menu")
            g2EvenAiSendAgentMenu()
        }
        p.agentMenu?.let { menu ->
            _state.update { st ->
                val cur = st.g2
                st.copy(g2 = cur.copy(
                    evenAiAgents = menu.items.map { it.name },
                    evenAiCurrentAgent = menu.items.firstOrNull { it.agentId == menu.currentAgentId }?.name,
                    evenAiStatus = "Agent menu: ${menu.items.size}"
                ))
            }
        }
        p.agentSwitchReq?.let { req ->
            val client = g2Client
            if (client != null) {
                scope.launch {
                    val agentName = state.value.g2.evenAiAgents.getOrNull(req.agentId - 1) ?: "Agent ${req.agentId}"
                    sendG2(client, G2Sid.UI_EVEN_AI, EvenAiProto.agentSwitchResponse(
                        nextMagic(), p.sessionId,
                        EvenAiAgentSwitchResponse(req.requestId, 0, 1, req.agentId)
                    ), true, "AI_AGENT_RSP")
                    delay(30)
                    sendG2(client, G2Sid.UI_EVEN_AI, EvenAiProto.agentSwitchInfo(
                        nextMagic(), p.sessionId,
                        EvenAiAgentSwitchInfo(req.agentId.toLong(), agentName, "Switched to demo agent", 0)
                    ), true, "AI_AGENT_INFO")
                    _state.update { st -> st.copy(g2 = st.g2.copy(evenAiCurrentAgent = agentName, evenAiStatus = "Agent switched: $agentName")) }
                    log("SYS", "AI", "Agent switch response: ${req.agentId} → $agentName")
                }
            }
        }
        p.agentSwitchRsp?.let { rsp ->
            if (rsp.result != 0) {
                _state.update { st -> st.copy(g2 = st.g2.copy(evenAiError = "Agent switch failed result=${rsp.result}")) }
            }
        }
        p.agentSwitchInfo?.let { info ->
            _state.update { st -> st.copy(g2 = st.g2.copy(evenAiCurrentAgent = info.primaryText, evenAiStatus = "Agent: ${info.primaryText}")) }
        }
        p.commError?.let { err ->
            if (err != 0) _state.update { it.copy(g2 = it.g2.copy(evenAiError = "EvenAI response error $err")) }
        }
        p.ctrl?.errorCode?.takeIf { it != 0 }?.let { err ->
            _state.update { it.copy(g2 = it.g2.copy(evenAiError = "EvenAI control error $err")) }
        }
    }

    private fun handleG2Translate(message: G2Message) {
        val p = TranslateProto.parse(message.payload)
        val desc = buildString {
            append("Translate cmd=${p.cmd} magic=${p.magic}")
            p.control?.let { append(" ctrl(${it.cmd}, pair=${it.languagePair?.toString(Charsets.UTF_8) ?: "-"}, useAudio=${it.useAudio}, err=${it.errorCode})") }
            p.result?.let { append(" result(src='${it.srcText.take(40)}', dst='${it.dstText.take(40)}', err=${it.errorCode}, end=${it.endFlag}, speaker='${it.speaker}')") }
            p.notify?.let { append(" notify(cmd=${it.cmd}, err=${it.errorCode})") }
            p.mode?.let { append(" mode=$it") }
            p.resp?.let { append(" resp(err=${it.errorCode})") }
            p.langSwitchKey?.let { append(" langReq=$it") }
            p.langSwitchError?.let { append(" langRsp(err=$it)") }
        }
        log("RX", "TRANS", desc, Hex.encode(message.payload))
        val result = p.result
        val notify = p.notify
        val err = result?.errorCode ?: notify?.errorCode ?: p.resp?.errorCode ?: p.langSwitchError ?: p.control?.errorCode
        val ctrlCmd = p.control?.cmd ?: notify?.cmd
        _state.update { st ->
            val cur = st.apps.translate
            st.copy(apps = st.apps.copy(translate = cur.copy(
                active = when {
                    ctrlCmd == TranslateProto.Ctrl.CLOSE && err == 0 -> false
                    ctrlCmd == TranslateProto.Ctrl.OPEN && err == 0 -> true
                    result != null && result.endFlag != 0 -> true
                    else -> cur.active
                },
                paused = when {
                    ctrlCmd == TranslateProto.Ctrl.PAUSE && err == 0 -> true
                    ctrlCmd == TranslateProto.Ctrl.RESUME && err == 0 -> false
                    ctrlCmd == TranslateProto.Ctrl.CLOSE && err == 0 -> false
                    else -> cur.paused
                },
                status = when {
                    err != null && err != 0 -> "Error $err"
                    result != null -> if (result.endFlag != 0) "Translation result received" else "Streaming translation"
                    notify != null -> "Notification cmd=${notify.cmd}"
                    p.control != null -> "Control cmd=${p.control?.cmd}"
                    p.langSwitchKey != null -> "Language switch request: ${p.langSwitchKey}"
                    else -> cur.status
                },
                lastSrc = result?.srcText?.takeIf { it.isNotEmpty() } ?: cur.lastSrc,
                lastDst = result?.dstText?.takeIf { it.isNotEmpty() } ?: cur.lastDst,
                lastError = if (err != null && err != 0) "Translate error $err" else null
            )))
        }
        if (result != null && result.dstText.isNotEmpty()) {
            log("SYS", "TRANS", "Translation result: '${result.srcText}' → '${result.dstText}' (end=${result.endFlag})")
        }
        val client = g2Client
        if (client != null && client.isReady) {
            // Glasses-initiated start: notify 161 carrying ctrl OPEN with SUCCESS.
            if (p.cmd == TranslateProto.Cmd.NOTIFY && p.control?.cmd == TranslateProto.Ctrl.OPEN && (p.control.errorCode ?: 0) == 0) {
                startTranslateSession(client, p.control.languagePair?.toString(Charsets.UTF_8) ?: "en-ja", (p.control.useAudio ?: 1) != 0, announce = false)
            }
            if (p.cmd == TranslateProto.Cmd.CTRL) {
                // Glasses ack of app control; update the pair if echoed.
                p.control?.languagePair?.toString(Charsets.UTF_8)?.let { pair ->
                    _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(languagePair = pair))) }
                }
            }
            if (p.langSwitchKey != null) {
                scope.launch {
                    sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.langSwitchResponse(nextMagic(), 0), true, "TRANS_LANG_RSP")
                }
            }
        }
    }

    private fun translateTargetLang(pair: String): String {
        val parts = pair.split('-', '_', '>')
        return parts.getOrNull(1)?.takeIf { it.isNotBlank() } ?: "en"
    }

    private fun startTranslateSession(client: BleGattClient, pair: String, useAudio: Boolean, announce: Boolean) {
        translateJob?.cancel()
        _state.update { st ->
            val cur = st.apps.translate
            st.copy(apps = st.apps.copy(translate = cur.copy(
                active = true, paused = false, status = "Starting translation session", languagePair = pair, useAudio = useAudio, lastError = null
            )))
        }
        translateJob = scope.launch {
            if (announce) {
                sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.open(nextMagic(), pair, useAudio), true, "TRANS_OPEN")
            }
            _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(active = true, status = "Translation session active"))) }
            val samples = listOf("Hello", "How is the weather today", "Tell me today's schedule")
            var idx = 0
            while (client === g2Client && client.isReady && state.value.apps.translate.active) {
                if (state.value.apps.translate.paused) {
                    sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.heartbeat(nextMagic()), true, "TRANS_HB")
                    delay(500)
                    continue
                }
                if (idx < samples.size) {
                    val src = samples[idx]
                    val dst = MockBackend.translate(src, translateTargetLang(pair))
                    val end = idx == samples.lastIndex
                    val pkg = G2Package.build(TranslateProto.Cmd.RESULT, nextMagic(), 4, ProtoWriter().apply {
                        bytesAlways(1, src.toByteArray(Charsets.UTF_8))
                        bytesAlways(2, dst.toByteArray(Charsets.UTF_8))
                        intAlways(3, 0)
                        intAlways(4, if (end) 1 else 0)
                    }.toByteArray())
                    sendG2(client, G2Sid.UI_TRANSLATE, pkg, true, "TRANS_RESULT")
                    _state.update { st ->
                        st.copy(
                            lastTranslation = TranslationState(src, dst, translateTargetLang(pair)),
                            apps = st.apps.copy(translate = st.apps.translate.copy(
                                lastSrc = src, lastDst = dst, status = if (end) "Translation result sent" else "Streaming translation result"
                            ))
                        )
                    }
                    log("SYS", "TRANS", "Demo translation result sent: '$src' → '$dst' (pair=$pair, end=$end)")
                    idx++
                    delay(900)
                } else {
                    sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.heartbeat(nextMagic()), true, "TRANS_HB")
                    delay(3000)
                }
            }
        }
    }

    fun g2TranslateOpen(languagePair: String = "en-ja", useAudio: Boolean = true) {
        val client = g2ClientOrNull() ?: return
        startTranslateSession(client, languagePair, useAudio, announce = true)
    }

    fun g2TranslateSendResult(source: String, target: String? = null) {
        val client = g2ClientOrNull() ?: return
        val pair = state.value.apps.translate.languagePair
        val lang = target ?: translateTargetLang(pair)
        val dst = MockBackend.translate(source, lang)
        scope.launch {
            val pkg = G2Package.build(TranslateProto.Cmd.RESULT, nextMagic(), 4, ProtoWriter().apply {
                bytesAlways(1, source.toByteArray(Charsets.UTF_8))
                bytesAlways(2, dst.toByteArray(Charsets.UTF_8))
                intAlways(3, 0)
                intAlways(4, 1)
            }.toByteArray())
            sendG2(client, G2Sid.UI_TRANSLATE, pkg, true, "TRANS_RESULT")
            _state.update { st ->
                st.copy(
                    lastTranslation = TranslationState(source, dst, lang),
                    apps = st.apps.copy(translate = st.apps.translate.copy(
                        lastSrc = source, lastDst = dst, active = true, status = "Translation result sent", lastError = null
                    ))
                )
            }
            log("SYS", "TRANS", "Translation result sent: '$source' → '$dst' ($lang)")
        }
    }

    fun g2TranslateSetLanguagePair(pair: String) {
        val client = g2ClientOrNull() ?: return
        _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(languagePair = pair))) }
        if (state.value.apps.translate.active) {
            translateJob?.cancel()
            startTranslateSession(client, pair, state.value.apps.translate.useAudio, announce = true)
        }
    }

    fun g2TranslateControl(cmd: Int) {
        val client = g2ClientOrNull() ?: return
        when (cmd) {
            TranslateProto.Ctrl.OPEN -> g2TranslateOpen(state.value.apps.translate.languagePair, state.value.apps.translate.useAudio)
            TranslateProto.Ctrl.CLOSE -> {
                translateJob?.cancel()
                scope.launch {
                    sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.close(nextMagic()), true, "TRANS_CLOSE")
                    _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(active = false, status = "Translation stopped"))) }
                }
            }
            TranslateProto.Ctrl.PAUSE -> scope.launch {
                sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.pause(nextMagic()), true, "TRANS_PAUSE")
                _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(paused = true, status = "Translation paused"))) }
            }
            TranslateProto.Ctrl.RESUME -> scope.launch {
                sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.resume(nextMagic()), true, "TRANS_RESUME")
                _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(paused = false, status = "Translation resumed"))) }
            }
        }
    }

    fun g2TranslateModeSwitch(mode: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.modeSwitch(nextMagic(), mode), true, "TRANS_MODE")
            _state.update { st -> st.copy(apps = st.apps.copy(translate = st.apps.translate.copy(status = "Mode switch: $mode"))) }
        }
    }

    fun g2TranslateRequestLangSwitch(langKey: String) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_TRANSLATE, TranslateProto.langSwitchRequest(nextMagic(), langKey), true, "TRANS_LANG_REQ")
        }
    }

    private var noteDraftVoiceJob: Job? = null

    private fun noteIdBytes(noteId: Long): ByteArray = "n$noteId".toByteArray(Charsets.UTF_8)

    private fun parseNoteId(bytes: ByteArray): Long? =
        bytes.toString(Charsets.UTF_8).removePrefix("n").toLongOrNull()
            ?: bytes.toString(Charsets.UTF_8).toLongOrNull()

    private fun currentNoteSource(): List<MockNote> = state.value.notes

    private fun findNote(noteIdBytes: ByteArray): MockNote? {
        val id = parseNoteId(noteIdBytes)
        val src = currentNoteSource()
        return (if (id != null) src.firstOrNull { it.id == id } else null)
            ?: src.firstOrNull { noteIdBytes.contentEquals(noteIdBytes(it.id)) }
    }

    private fun noteLines(note: MockNote): List<String> =
        note.body.replace("\r\n", "\n").split('\n')

    private fun notePages(note: MockNote, linesPerPage: Int = 8): List<List<String>> {
        val lines = noteLines(note)
        if (lines.isEmpty()) return listOf(listOf(""))
        return lines.chunked(linesPerPage)
    }

    private fun sendNoteListResponse(client: BleGattClient, req: NoteProto.NoteListRequest) {
        val notes = currentNoteSource()
        val items = notes.map { note ->
            NoteProto.NoteItem(
                noteId = noteIdBytes(note.id),
                displayTime = "",
                isPinned = false,
                title = note.title,
                summary = note.body.replace('\n', ' ').take(80)
            )
        }
        val dir = req.dir ?: NoteProto.BatchDir.INIT
        val requestId = req.requestId ?: 0
        scope.launch {
            val p1 = NoteProto.listItem(
                nextMagic(), sessionId = 1, updateType = NoteProto.UpdateType.FULL,
                dir = dir, batchStatus = NoteProto.BatchStatus.OK,
                items = items, requestId = requestId
            )
            sendG2(client, G2Sid.UI_NOTE, p1, true, "NOTE_LIST")
            delay(40)
            val p2 = NoteProto.listItem(
                nextMagic(), sessionId = 1, updateType = NoteProto.UpdateType.FULL,
                dir = dir, batchStatus = NoteProto.BatchStatus.NO_MORE,
                items = emptyList(), requestId = requestId
            )
            sendG2(client, G2Sid.UI_NOTE, p2, true, "NOTE_LIST_END")
        }
    }

    private fun sendNoteDetailMeta(client: BleGattClient, req: NoteProto.NoteDetailRequest) {
        val note = findNote(req.noteId)
        val magic = nextMagic()
        val requestId = req.requestId ?: 0
        scope.launch {
            if (note == null) {
                sendG2(client, G2Sid.UI_NOTE, NoteProto.detailMeta(
                    magic, req.noteId, "", "", false, 0, 0, errorCode = 7, requestId = requestId
                ), true, "NOTE_META")
                return@launch
            }
            val pages = notePages(note)
            val totalLines = noteLines(note).size
            val pkg = NoteProto.detailMeta(
                magic, noteIdBytes(note.id), note.title, "", false,
                pages.size, totalLines, errorCode = 0, requestId = requestId
            )
            sendG2(client, G2Sid.UI_NOTE, pkg, true, "NOTE_META")
        }
    }

    private fun sendNotePage(client: BleGattClient, req: NoteProto.NotePageRequest) {
        val note = findNote(req.noteId)
        val magic = nextMagic()
        val requestId = req.requestId ?: 0
        scope.launch {
            if (note == null) {
                sendG2(client, G2Sid.UI_NOTE, NoteProto.detailPage(
                    magic, req.noteId, req.pageId, 0, "", 0, requestId = requestId, errorCode = 7
                ), true, "NOTE_PAGE")
                return@launch
            }
            val pages = notePages(note)
            val page = pages.getOrNull(req.pageId) ?: emptyList()
            val startLine = pages.take(req.pageId).sumOf { it.size }
            val pkg = NoteProto.detailPage(
                magic, noteIdBytes(note.id), req.pageId, page.size,
                page.joinToString("\n"), startLine, requestId = requestId, errorCode = 0
            )
            sendG2(client, G2Sid.UI_NOTE, pkg, true, "NOTE_PAGE")
        }
    }

    private fun handleG2Note(message: G2Message) {
        val p = NoteProto.parse(message.payload)
        val client = g2Client ?: g2ClientOrNull()
        log("RX", "NOTE", noteSummary(p), Hex.encode(message.payload))
        var pendingNoteSave: MockNote? = null
        _state.update { st ->
            val cur = st.apps.note
            var next = cur
            when (p.cmd) {
                NoteProto.OsCmd.LIST_REQUEST -> {
                    next = next.copy(
                        active = true, status = "Glasses list request (dir=${p.listReq?.dir ?: 0}, req=${p.listReq?.requestId ?: 0})",
                        error = null
                    )
                }
                NoteProto.OsCmd.DETAIL_REQUEST -> {
                    next = next.copy(
                        active = true, status = "Glasses detail request (note=${Hex.encode(p.detailReq?.noteId ?: ByteArray(0))})",
                        selectedNoteId = Hex.encode(p.detailReq?.noteId ?: ByteArray(0)),
                        error = null
                    )
                }
                NoteProto.OsCmd.PAGE_REQUEST -> {
                    next = next.copy(
                        active = true, status = "Glasses page request (page=${p.pageReq?.pageId ?: 0})",
                        currentPage = p.pageReq?.pageId ?: 0,
                        error = null
                    )
                }
                NoteProto.OsCmd.STATUS_NOTIFY -> {
                    val sn = p.statusNotify
                    val closing = sn?.cmd == NoteProto.Ctrl.CLOSE
                    next = next.copy(
                        active = !closing,
                        status = when (sn?.cmd) {
                            NoteProto.Ctrl.CLOSE -> "Note closed on glasses"
                            NoteProto.Ctrl.REFRESH -> "Glasses requested refresh"
                            NoteProto.Ctrl.DETAIL_INVALID -> "Detail invalidated notification"
                            else -> "State notification cmd=${sn?.cmd ?: 0} entry=${sn?.entry ?: 0}"
                        },
                        error = sn?.errorCode?.takeIf { it != 0 }?.let { "Note error $it" }
                    )
                }
                NoteProto.OsCmd.PAGE_LOAD_DONE -> {
                    val ld = p.loadDone
                    next = next.copy(status = "Page render complete ${ld?.startPageId ?: 0}..${ld?.endPageId ?: 0}")
                }
                NoteProto.OsCmd.COMM_RESP -> {
                    val cr = p.commResp
                    next = next.copy(status = "Command response: acked=${cr?.ackedCommand ?: 0}, err=${cr?.errorCode ?: 0}")
                }
                NoteProto.OsCmd.DRAFT_CONTROL -> {
                    val dc = p.draftControl
                    when (dc?.action) {
                        NoteProto.DraftAction.CREATE -> next = next.copy(draft = "", status = "New draft created")
                        NoteProto.DraftAction.UNDO -> next = next.copy(
                            draft = next.draft.replaceAfterLast('\n', "").trimEnd(),
                            status = "Draft undo"
                        )
                        NoteProto.DraftAction.SAVE -> {
                            val body = next.draft.ifBlank { cur.draft }
                            if (body.isNotBlank()) {
                                val newId = (st.notes.maxOfOrNull { it.id } ?: 0L) + 1L
                                val saved = MockNote(newId, "Voice note $newId", body)
                                pendingNoteSave = saved
                                next = next.copy(draft = "", status = "Draft saved: ${saved.title}", selectedNoteId = Hex.encode(noteIdBytes(newId)))
                            } else next = next.copy(status = "Draft saved (empty)")
                        }
                        NoteProto.DraftAction.DISCARD -> next = next.copy(draft = "", status = "Draft discarded")
                        else -> next = next.copy(status = "Draft control action=${dc?.action ?: 0}")
                    }
                }
                NoteProto.OsCmd.DRAFT_VOICE_CONTROL -> {
                    val action = p.draftVoice?.action ?: 0
                    next = next.copy(status = if (action == NoteProto.DraftVoiceAction.START) "Draft dictation started" else "Draft dictation stopped")
                }
                else -> {
                    // Defensive: handle app-side packets echoed by unusual firmware.
                    p.listItem?.items?.firstOrNull()?.let { item ->
                        next = next.copy(selectedTitle = item.title, active = true)
                    }
                    p.detailMeta?.let { meta ->
                        next = next.copy(
                            selectedTitle = meta.title,
                            selectedNoteId = Hex.encode(meta.noteId),
                            totalPages = meta.totalPages,
                            totalLines = meta.totalLines,
                            error = meta.errorCode?.takeIf { it != 0 }?.let { "Note error $it" }
                        )
                    }
                    p.detailPage?.let { page ->
                        next = next.copy(currentText = page.pageText, currentPage = page.pageId)
                    }
                }
            }
            st.copy(
                notes = pendingNoteSave?.let { saved -> st.notes + saved } ?: st.notes,
                apps = st.apps.copy(note = next)
            )
        }
        if (client == null) return
        when (p.cmd) {
            NoteProto.OsCmd.LIST_REQUEST -> p.listReq?.let { sendNoteListResponse(client, it) }
            NoteProto.OsCmd.DETAIL_REQUEST -> p.detailReq?.let { sendNoteDetailMeta(client, it) }
            NoteProto.OsCmd.PAGE_REQUEST -> p.pageReq?.let { sendNotePage(client, it) }
            NoteProto.OsCmd.DRAFT_CONTROL -> handleNoteDraftControl(client, p.draftControl)
            NoteProto.OsCmd.DRAFT_VOICE_CONTROL -> handleNoteDraftVoice(client, p.draftVoice)
            NoteProto.OsCmd.STATUS_NOTIFY -> {
                if (p.statusNotify?.cmd == NoteProto.Ctrl.REFRESH) {
                    scope.launch {
                        sendG2(client, G2Sid.UI_NOTE, NoteProto.commResp(nextMagic(), NoteProto.OsCmd.STATUS_NOTIFY, 0), true, "NOTE_ACK")
                    }
                }
            }
        }
    }

    private fun handleNoteDraftControl(client: BleGattClient, dc: NoteProto.NoteDraftControl?) {
        val action = dc?.action ?: return
        when (action) {
            NoteProto.DraftAction.CREATE, NoteProto.DraftAction.UNDO, NoteProto.DraftAction.SAVE,
            NoteProto.DraftAction.DISCARD -> {
                scope.launch {
                    sendG2(client, G2Sid.UI_NOTE, NoteProto.commResp(nextMagic(), NoteProto.OsCmd.DRAFT_CONTROL, 0), true, "NOTE_ACK")
                    if (action == NoteProto.DraftAction.SAVE) {
                        // Refresh the glasses list with the newly saved note.
                        val notes = currentNoteSource()
                        val items = notes.map { note ->
                            NoteProto.NoteItem(noteIdBytes(note.id), "", false, note.title, note.body.take(80))
                        }
                        sendG2(client, G2Sid.UI_NOTE, NoteProto.listItem(
                            nextMagic(), 1, NoteProto.UpdateType.MODIFY, NoteProto.BatchDir.INIT,
                            NoteProto.BatchStatus.OK, items, requestId = 0
                        ), true, "NOTE_LIST_MOD")
                    }
                }
            }
        }
    }

    private fun handleNoteDraftVoice(client: BleGattClient, voice: NoteProto.NoteDraftVoiceControl?) {
        val action = voice?.action ?: return
        if (action == NoteProto.DraftVoiceAction.START) {
            noteDraftVoiceJob?.cancel()
            noteDraftVoiceJob = scope.launch {
                sendG2(client, G2Sid.UI_NOTE, NoteProto.commResp(nextMagic(), NoteProto.OsCmd.DRAFT_VOICE_CONTROL, 0), true, "NOTE_ACK")
                val full = MockBackend.transcribeText("Today's meeting starts at 10 AM with the design review.")
                val chunks = full.chunked(12)
                var acc = ""
                chunks.forEachIndexed { idx, chunk ->
                    acc += chunk
                    _state.update { st -> st.copy(apps = st.apps.copy(note = st.apps.note.copy(draft = acc, status = "Receiving draft dictation"))) }
                    val done = idx == chunks.lastIndex
                    val pkg = NoteProto.draftAsrResult(
                        nextMagic(), replaceFrom = acc.length - chunk.length, text = acc,
                        lineCount = acc.count { it == '\n' } + 1, isFinal = done
                    )
                    sendG2(client, G2Sid.UI_NOTE, pkg, true, "NOTE_ASR")
                    delay(180)
                }
                _state.update { st -> st.copy(apps = st.apps.copy(note = st.apps.note.copy(status = "Draft dictation complete"))) }
            }
        } else if (action == NoteProto.DraftVoiceAction.STOP_MANUAL || action == NoteProto.DraftVoiceAction.STOP_TIMEOUT) {
            noteDraftVoiceJob?.cancel()
            scope.launch {
                sendG2(client, G2Sid.UI_NOTE, NoteProto.commResp(nextMagic(), NoteProto.OsCmd.DRAFT_VOICE_CONTROL, 0), true, "NOTE_ACK")
            }
        }
    }

    private fun noteSummary(p: NoteProto.NotePacket): String = buildString {
        append("Note cmd=${p.cmd} magic=${p.magic}")
        p.listItem?.let { append(" listItem(items=${it.items.size}, batch=${it.batchStatus}, err=${it.errorCode})") }
        p.detailMeta?.let { append(" meta(title='${it.title.take(30)}', pages=${it.totalPages}, lines=${it.totalLines})") }
        p.detailPage?.let { append(" page(id=${it.pageId}, lines=${it.pageLineCount}, text='${it.pageText.take(30)}')") }
        p.listReq?.let { append(" listReq(dir=${it.dir}, req=${it.requestId})") }
        p.detailReq?.let { append(" detailReq(note=${Hex.encode(it.noteId)}, req=${it.requestId})") }
        p.pageReq?.let { append(" pageReq(note=${Hex.encode(it.noteId)}, page=${it.pageId}, req=${it.requestId})") }
        p.loadDone?.let { append(" loadDone(${it.startPageId}..${it.endPageId})") }
        p.statusNotify?.let { append(" status(cmd=${it.cmd}, entry=${it.entry}, err=${it.errorCode})") }
        p.commResp?.let { append(" resp(acked=${it.ackedCommand}, err=${it.errorCode})") }
        p.draftControl?.let { append(" draftCtrl(action=${it.action})") }
        p.draftVoice?.let { append(" draftVoice(action=${it.action})") }
        p.control?.let { append(" control(cmd=${it.cmd})") }
        p.networkDisconnected?.let { append(" netDisconnected=$it") }
    }

    private fun quicklistItemFromMock(item: MockQuickItem, index: Int): QuicklistProto.QuicklistItem =
        QuicklistProto.QuicklistItem(
            uid = item.id.toInt(), index = index, isCompleted = item.done,
            timestamp = 0L, title = item.text, errorCode = 0, tsType = QuicklistProto.TsType.DATETIME
        )

    private fun sendQuicklistFullSync(client: BleGattClient, dataType: Int = QuicklistProto.DataType.FULL_UPDATE) {
        val items = state.value.quicklist.mapIndexed { idx, item -> quicklistItemFromMock(item, idx) }
        scope.launch {
            val pkg = QuicklistProto.multItems(nextMagic(), dataType, items)
            sendG2(client, G2Sid.UI_QUICKLIST, pkg, true, "QUICK_FULL")
            log("SYS", "QUICK", "Quicklist full sync sent: ${items.size} items (type=$dataType)")
        }
    }

    private fun handleG2Quicklist(message: G2Message) {
        val p = QuicklistProto.parse(message.payload)
        val desc = buildString {
            append("Quicklist cmd=${p.cmd} magic=${p.magic}")
            p.item?.let { append(" item(uid=${it.uid}, idx=${it.index}, done=${it.isCompleted}, title='${it.title}')") }
            p.multItems?.let { append(" mult(type=${it.dataType}, total=${it.totalCount}, items=${it.items.size})") }
            p.event?.let { append(" event(${it.event}, uid=${it.uid}, err=${it.errorCode})") }
            p.foregroundResult?.let { append(" fgResult(created=${it.createdCount}, outcome=${it.outcome}, text='${it.resultText.take(30)}')") }
            p.foregroundAsr?.let { append(" fgAsr(final=${it.isFinal}, text='${it.text.take(20)}')") }
            p.commRespAcked?.let { append(" commResp(acked=$it, err=${p.commRespError})") }
        }
        log("RX", "QUICK", desc, Hex.encode(message.payload))
        var toggleUid: Int? = null
        var toggleEvent = 0
        var downEvent = false
        _state.update { st ->
            var ql = st.quicklist
            var appState = st.apps.quicklist
            p.multItems?.let { mult ->
                ql = mult.items.map { item ->
                    MockQuickItem(id = (item.uid.toLong() and 0xFFFFFFFFL), text = item.title, done = item.isCompleted)
                }
                appState = appState.copy(active = true, status = "List ${mult.items.size} items (type=${mult.dataType}, err=${mult.errorCode ?: 0})")
            }
            p.item?.let { item ->
                val newItem = MockQuickItem((item.uid.toLong() and 0xFFFFFFFFL), item.title, item.isCompleted)
                ql = if (ql.any { it.id == newItem.id }) ql.map { if (it.id == newItem.id) newItem else it } else ql + newItem
                appState = appState.copy(active = true, status = "Item uid=${item.uid} '${item.title}'")
            }
            p.event?.let { ev ->
                val target = ql.firstOrNull { it.id == (ev.uid.toLong() and 0xFFFFFFFFL) }
                if (target != null) {
                    // UPDATE_DATA_UP toggles the item; DOWN requests a refresh of the page.
                    if (ev.event == QuicklistProto.EventType.UPDATE_DATA_UP) {
                        ql = ql.map {
                            if (it.id == target.id) it.copy(done = !it.done) else it
                        }
                        toggleUid = ev.uid
                        toggleEvent = ev.event
                    } else if (ev.event == QuicklistProto.EventType.UPDATE_DATA_DOWN) {
                        downEvent = true
                        toggleEvent = ev.event
                    }
                }
                appState = appState.copy(
                    active = true,
                    lastEvent = when (ev.event) {
                        QuicklistProto.EventType.UPDATE_DATA_UP -> "UPDATE_DATA_UP (uid=${ev.uid})"
                        QuicklistProto.EventType.UPDATE_DATA_DOWN -> "UPDATE_DATA_DOWN (uid=${ev.uid})"
                        else -> "EVENT_${ev.event} (uid=${ev.uid})"
                    },
                    status = "Event uid=${ev.uid} — " + if (toggleUid != null) "Toggle item then reply" else "Waiting to reply",
                    error = ev.errorCode?.takeIf { it != 0 }?.let { "Quicklist error $it" }
                )
            }
            p.foregroundResult?.let { res ->
                appState = appState.copy(
                    active = true,
                    resultText = res.resultText.takeIf { s -> s.isNotEmpty() },
                    status = "Foreground result created=${res.createdCount} outcome=${res.outcome}",
                    error = res.errorCode?.takeIf { it != 0 }?.let { "Quicklist error $it" }
                )
            }
            p.foregroundAsr?.let { asr ->
                appState = appState.copy(asrText = asr.text, status = "Foreground ASR ${if (asr.isFinal) "Complete" else "Receiving"}")
            }
            if (p.commRespAcked != null) {
                appState = appState.copy(status = "Command response acked=${p.commRespAcked} err=${p.commRespError}")
            }
            st.copy(quicklist = ql, apps = st.apps.copy(quicklist = appState))
        }
        val client = g2Client
        val uid = toggleUid
        if (client != null && client.isReady && downEvent && uid == null) {
            scope.launch {
                sendG2(client, G2Sid.UI_QUICKLIST, QuicklistProto.commResp(nextMagic(), toggleEvent, 0), true, "QUICK_ACK")
                _state.update { st -> st.copy(apps = st.apps.copy(quicklist = st.apps.quicklist.copy(
                    active = true, status = "UPDATE_DATA_DOWN response (commResp) sent"
                ))) }
            }
        }
        if (client != null && client.isReady && uid != null) {
            val updated = state.value.quicklist
            val idx = updated.indexOfFirst { it.id == (uid.toLong() and 0xFFFFFFFFL) }
            val item = updated.getOrNull(idx)
            if (item != null) {
                scope.launch {
                    val itemPkg = QuicklistProto.item(nextMagic(), quicklistItemFromMock(item, idx))
                    sendG2(client, G2Sid.UI_QUICKLIST, itemPkg, true, "QUICK_ITEM")
                    delay(30)
                    val ack = QuicklistProto.commResp(nextMagic(), toggleEvent, 0)
                    sendG2(client, G2Sid.UI_QUICKLIST, ack, true, "QUICK_ACK")
                    log("SYS", "QUICK", "Glasses event response: ITEM(uid=$uid, done=${item.done}) + commResp")
                }
            }
        }
    }

    private fun metricUi(d: HealthProto.SingleData, historyState: Int? = null, updatedAt: Int? = null): HealthMetricUi =
        HealthMetricUi(
            type = d.dataType,
            label = HealthProto.dataTypeLabel(d.dataType),
            value = d.value,
            goal = d.goal.takeIf { it != 0 },
            avgValue = d.avgValue,
            duration = d.duration.takeIf { it != 0 },
            trend = d.trend,
            minValue = d.minValue,
            maxValue = d.maxValue,
            historyState = historyState,
            updatedAt = updatedAt
        )

    private fun handleG2Health(message: G2Message) {
        val p = HealthProto.parse(message.payload)
        val desc = HealthProto.describe(message.payload)
        log("RX", "HEALTH", desc, Hex.encode(message.payload))
        val now = timeFormat.format(Date())
        _state.update { st ->
            val cur = st.apps.health
            var next = cur.copy(lastUpdated = now, lastSummary = desc)
            p.single?.let { d ->
                next = next.copy(single = metricUi(d))
            }
            p.mult?.let { m ->
                next = next.copy(
                    multi = m.dataSet.map { metricUi(it, m.historyState, m.updatedAt) }
                )
            }
            p.singleHighlight?.let { h ->
                next = next.copy(highlight = "${HealthProto.dataTypeLabel(h.dataType)}: ${h.text}")
            }
            p.multHighlight?.let { h ->
                val text = h.highlights.joinToString(" / ") { hl ->
                    "${HealthProto.dataTypeLabel(hl.dataType)}: ${hl.text}"
                }
                if (text.isNotEmpty()) next = next.copy(highlight = text)
            }
            p.sleep?.let { s ->
                next = next.copy(
                    sleepGrade = s.gradeText,
                    sleepStart = s.startAt,
                    sleepEnd = s.endAt,
                    sleepSegments = s.segments.map { seg ->
                        SleepSegmentUi(
                            state = seg.state,
                            label = HealthProto.sleepStateLabel(seg.state),
                            durationSec = seg.durationSec
                        )
                    }
                )
            }
            st.copy(apps = st.apps.copy(health = next))
        }
    }

    private fun handleG2AudioReport(message: G2Message) {
        val p = AudioReportProto.parse(message.payload)
        log("RX", "AUDIO", "AudioReport cmd=${p.cmd} magic=${p.magic} ctrl=${p.ctrlCmd} notify=${p.notify?.result} commErr=${p.commError}", Hex.encode(message.payload))
        val d = pendingAudioReportResponse
        if (d != null && !d.isCompleted && p.cmd == AudioReportProto.Cmd.CONTROL) {
            pendingAudioReportResponse = null
            d.complete(p)
        }
        val notify = if (p.cmd == AudioReportProto.Cmd.STATUS_NOTIFY) p.notify else null
        _state.update { st ->
            val cur = st.apps.audioReport
            val resultLabel = notify?.result?.let { r ->
                when (r) {
                    AudioReportProto.Result.COMPLETED -> "Complete"
                    AudioReportProto.Result.CANCELED -> "Canceled"
                    else -> "failed"
                }
            }
            st.copy(apps = st.apps.copy(audioReport = cur.copy(
                active = when {
                    notify != null -> false
                    p.ctrlCmd == AudioReportProto.Ctrl.START -> true
                    p.ctrlCmd == AudioReportProto.Ctrl.STOP -> false
                    else -> cur.active
                },
                status = when {
                    p.commError != null && p.commError != 0 -> "Rejected (error ${p.commError})"
                    p.commError == 0 && p.cmd == AudioReportProto.Cmd.CONTROL -> "Device response OK"
                    notify != null -> "Glasses ended: $resultLabel"
                    p.ctrlCmd == AudioReportProto.Ctrl.START -> "Start recording"
                    p.ctrlCmd == AudioReportProto.Ctrl.STOP -> "Stop recording"
                    else -> cur.status
                },
                lastResult = notify?.result ?: cur.lastResult,
                error = when {
                    p.commError != null && p.commError != 0 -> "AudioReport error ${p.commError}"
                    notify != null && notify.result != AudioReportProto.Result.COMPLETED -> "AudioReport ${resultLabel}"
                    else -> null
                }
            )))
        }
    }

    private fun handleG2SyncInfo(message: G2Message) {
        val ids = SyncInfoProto.parse(message.payload)
        val cmd = G2Package.commandId(message.payload)
        log("RX", "SYNC", "SyncInfo cmd=$cmd bg=${ids?.backgroundAppId} fg=${ids?.foregroundAppId}", Hex.encode(message.payload))
        if (ids != null) {
            _state.update { st ->
                st.copy(apps = st.apps.copy(syncInfo = st.apps.syncInfo.copy(
                    backgroundAppId = ids.backgroundAppId,
                    foregroundAppId = ids.foregroundAppId
                )))
            }
            val client = g2Client
            if (client != null && client.isReady) {
                when (ids.foregroundAppId) {
                    0x0C -> sendQuicklistFullSync(client)
                    0x03 -> sendMenuInfo(client)
                    0x01 -> log("SYS", "SYNC", "Glasses foreground: dashboard")
                    0x05 -> if (state.value.apps.translate.active) log("SYS", "SYNC", "Glasses foreground: Translate")
                    0x12 -> log("SYS", "SYNC", "Glasses foreground: Notes")
                }
            }
        }
    }

    private fun handleG2GlassesCase(message: G2Message) {
        val info = GlassesCaseProto.parse(message.payload)
        log("RX", "CASE", "Case soc=${info?.soc} charge=${info?.chargeStatus} lid=${info?.lidStatus} inCase=${info?.inCase}", Hex.encode(message.payload))
        if (info != null) {
            val now = timeFormat.format(Date())
            _state.update { st ->
                st.copy(apps = st.apps.copy(glassesCase = GlassesCaseUiState(
                    soc = info.soc, chargeStatus = info.chargeStatus, lidStatus = info.lidStatus,
                    inCase = info.inCase, errorCode = info.errorCode, lastAt = now
                )))
            }
        }
    }

    private fun handleG2ModuleConfig(message: G2Message) {
        val p = ModuleConfigProto.parse(message.payload)
        log("RX", "CFG", "ModuleConfig cmd=${p.cmd} magic=${p.magic} language=${p.languageIndex} autoClose=${p.autoCloseValue}", Hex.encode(message.payload))
        _state.update { st ->
            st.copy(apps = st.apps.copy(syncInfo = st.apps.syncInfo.copy(
                languageIndex = p.languageIndex ?: st.apps.syncInfo.languageIndex,
                dashboardAutoClose = p.autoCloseValue ?: st.apps.syncInfo.dashboardAutoClose
            )))
        }
    }

    private fun handleG2NotificationPacket(message: G2Message) {
        val p = NotificationProto.parsePacket(message.payload)
        val desc = buildString {
            append("Notification cmd=${p.cmd} magic=${p.magic}")
            p.ctrl?.let { append(" ctrl(en=${it.enabled}, auto=${it.autoDisp}, time=${it.dispTime}, avoid=${it.avoidDisturb}, err=${it.errorCode})") }
            p.commRespCmd?.let { append(" resp(cmd=$it, err=${p.commRespError})") }
            p.whitelistCtrlDisable?.let { append(" wlCtrl(disable=$it, err=${p.whitelistCtrlError})") }
            p.whitelistCheck?.let { append(" wlChk(crc=${it.crc}, status=${it.status}, err=${it.errorCode})") }
        }
        log("RX", "NOTI", desc, Hex.encode(message.payload))
        p.whitelistCheck?.let { chk ->
            _state.update { st ->
                st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                    whitelistCrc = chk.crc ?: st.apps.fileService.whitelistCrc,
                    whitelistStatus = chk.status ?: st.apps.fileService.whitelistStatus
                )))
            }
        }
        val d = pendingNotificationResponse
        pendingNotificationResponse = null
        if (d != null && !d.isCompleted) d.complete(p)
    }

    private fun handleG2FileResponse(message: G2Message, export: Boolean) {
        val resp = if (export) EfsTransmitProto.parseExportResponse(message.payload) else EfsTransmitProto.parseSendResponse(message.payload)
        val sidName = if (export) "EXPORT" else "SEND"
        if (resp == null) {
            log("RX", "FILE", "$sidName response parse failed (${message.payload.size}B)", Hex.encode(message.payload))
            return
        }
        val rspLabel = EfsTransmitProto.Rsp.label(resp.rsp)
        log("RX", "FILE", "$sidName cid=${resp.cid} rsp=$rspLabel extra=${resp.extra.size}B", Hex.encode(message.payload))
        _state.update { st ->
            st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                lastRsp = resp.rsp,
                status = if (resp.ok) "Device response OK (cid=${resp.cid})" else "Device response $rspLabel (cid=${resp.cid})",
                lastError = if (resp.ok) st.apps.fileService.lastError else "File service response $rspLabel"
            )))
        }
        if (!export) {
            try {
                pendingFileResponses.remove(resp.cid)?.complete(resp)
            } catch (_: Exception) {
            }
        }
    }

    private fun handleG2FileRawResponse(message: G2Message) {
        val resp = EfsTransmitProto.parseSendResponse(message.payload)
        log("RX", "FILE", "DATA response cid=${resp?.cid} rsp=${resp?.rsp?.let { EfsTransmitProto.Rsp.label(it) } ?: "?"}", Hex.encode(message.payload))
        if (resp != null && resp.rsp != EfsTransmitProto.Rsp.SUCCESS) {
            _state.update { st ->
                st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                    lastRsp = resp.rsp,
                    status = "Data response ${EfsTransmitProto.Rsp.label(resp.rsp)}",
                    lastError = "File data response ${EfsTransmitProto.Rsp.label(resp.rsp)}"
                )))
            }
        }
    }

    private fun completeEvenHubAckIfPending(ev: EvenHubEvent) {
        val expected = pendingEvenHubAckField ?: return
        if (ev.responseField != expected) return
        val d = pendingEvenHubAck
        pendingEvenHubAck = null
        pendingEvenHubAckField = null
        if (d != null && !d.isCompleted) d.complete(ev)
    }

    private fun updateEvenHubExtraState(ev: EvenHubEvent, desc: String?) {
        var cur = state.value.apps.evenHub
        var changed = false
        ev.responseField?.let { f ->
            if (f in listOf(4, 6, 8, 10, 12, 15, 19, 21, 23, 26)) {
                cur = cur.copy(lastAckField = f, lastAckCode = ev.responseError)
                changed = true
            }
        }
        ev.sysEvent?.let { s ->
            if (s.eventType == 8) {
                val fmt = { v: Double? -> v?.let { String.format(Locale.US, "%.3f", it) } ?: "-" }
                cur = cur.copy(
                    lastImu = "x=${fmt(s.imuX)} y=${fmt(s.imuY)} z=${fmt(s.imuZ)}",
                    lastImuAt = timeFormat.format(Date())
                )
                changed = true
            }
        }
        ev.imuEnabled?.let { cur = cur.copy(imuEnabled = it != 0); changed = true }
        if (changed) _state.update { st -> st.copy(apps = st.apps.copy(evenHub = cur)) }
    }

    // ---------------- Even R1 ring (direct BLE + G2 relay) ----------------

    private var micLc3Decoder: Lc3Decoder? = null
    private var micPcmBuffer: ByteArray = ByteArray(0)
    private var micPcmTotal: Long = 0L

    private var ringClient: BleGattClient? = null
    private var ringSeq = 0
    private val ringSendMutex = Mutex()
    private var goMoreAutoAttempted = false

    private fun nextRingSeq(): Int {
        ringSeq = (ringSeq + 1) and 0xFF
        _state.update { it.copy(r1 = it.r1.copy(seq = ringSeq)) }
        return ringSeq
    }

    @SuppressLint("MissingPermission")
    fun connectRing(scanned: ScannedDevice) {
        stopScan()
        refreshSystemState()
        if (!state.value.permissionsGranted) {
            log("SYS", "R1", "Bluetooth permission not granted")
            return
        }
        val ad = adapter
        if (ad == null || !ad.isEnabled) {
            log("SYS", "R1", "Bluetooth is off")
            return
        }
        disconnectRingInternal(clearState = true)
        val device = try {
            ad.getRemoteDevice(scanned.address)
        } catch (e: Exception) {
            log("SYS", "R1", "Device address error: ${e.message}")
            return
        }
        ringSeq = 0
        goMoreAutoAttempted = false
        _state.update { st ->
            st.copy(r1 = freshR1WithLocalHealth(st.r1, scanned.address, scanned.name, "Connecting"))
        }
        val client = BleGattClient(
            appContext, device, RING_SERVICE_UUID, RING_WRITE_UUID, RING_NOTIFY_UUID, 247, ringListener,
            bondOnConnect = true
        )
        ringClient = client
        log("SYS", "R1", "Connecting: ${scanned.name} (${scanned.address}) — usable alongside G2")
        val bond = try { device.bondState } catch (_: Exception) { BluetoothDevice.BOND_NONE }
        log("SYS", "R1", "Offline auth: ${if (bond == BluetoothDevice.BOND_BONDED) "SMP bonding complete" else "SMP bonding requested/waiting"} (no Even server needed)")
        client.connect()
    }

    private val ringListener = object : BleGattClient.Listener {
        override fun onGattReady(client: BleGattClient, mtu: Int) {
            if (client !== ringClient) return
            log("SYS", "R1", "GATT ready (MTU=$mtu)")
            _state.update { st ->
                st.copy(r1 = st.r1.copy(
                    endpoint = st.r1.endpoint.copy(
                        connected = true, gattReady = true, mtu = mtu, stage = "Initializing"
                    )
                ))
            }
            scope.launch { ringInitSequence(client) }
        }

        override fun onGattNotification(client: BleGattClient, data: ByteArray) {
            if (client !== ringClient) return
            handleRingNotification(data)
        }

        override fun onGattDisconnected(client: BleGattClient, reason: String) {
            if (client !== ringClient) return
            log("SYS", "R1", "Disconnected: $reason")
            cleanupRing(reason, keepError = false)
        }

        override fun onGattError(client: BleGattClient, message: String) {
            if (client !== ringClient) return
            log("SYS", "R1", "Error: $message")
            cleanupRing(message, keepError = true)
        }
    }

    private fun cleanupRing(reason: String, keepError: Boolean) {
        val c = ringClient
        ringClient = null
        if (c != null) c.disconnect()
        goMoreAutoAttempted = false
        _state.update { st ->
            val ep = st.r1.endpoint.copy(
                connected = false, gattReady = false,
                stage = if (keepError) "Error" else "Disconnected",
                error = if (keepError) reason else null
            )
            st.copy(r1 = st.r1.copy(
                endpoint = ep, ready = false, linkedToGlasses = false, pairAuthSent = false
            ))
        }
    }

    private fun disconnectRingInternal(clearState: Boolean) {
        val c = ringClient
        ringClient = null
        if (c != null) c.disconnect()
        if (clearState) {
            _state.update { it.copy(r1 = freshR1WithLocalHealth(it.r1)) }
        }
    }

    fun disconnectRing() {
        log("SYS", "R1", "Disconnected by user")
        disconnectRingInternal(clearState = true)
    }

    private suspend fun ringSend(client: BleGattClient, bytes: ByteArray, tag: String): Boolean {
        return ringSendMutex.withLock {
            if (client !== ringClient || !client.isReady) return@withLock false
            val pkt = RingProtocol.decode(bytes)
            val summary = if (pkt != null && pkt.v2) {
                "ring v2 serial=${pkt.seq} module=${pkt.module} cmd=${pkt.cmd} sub=${pkt.sub} " +
                    "(0x${pkt.sub.toString(16).padStart(2, '0')}) status=0x${pkt.status.toString(16)} " +
                    "payload=${pkt.payload.size}B"
            } else if (pkt != null) {
                "ring seq=${pkt.seq} cmd=0x${pkt.cmd.toString(16).padStart(2, '0')} " +
                    "sub=0x${pkt.sub.toString(16).padStart(2, '0')} flags=0x${pkt.flags.toString(16)} " +
                    "payload=${pkt.payload.size}B"
            } else "ring ${bytes.size}B"
            log("TX", tag, summary, Hex.encode(bytes))
            emitBridgeTraffic("tx", "r1", bytes, summary, state.value.r1.endpoint.address,
                RING_SERVICE_UUID.toString(), RING_WRITE_UUID.toString())
            val ok = client.write(bytes).await()
            if (!ok) log("SYS", tag, "Ring BLE write failed")
            ok
        }
    }

    private suspend fun ringInitSequence(client: BleGattClient) {
        if (client !== ringClient || !client.isReady) return
        _state.update { st ->
            st.copy(
                r1 = st.r1.copy(endpoint = st.r1.endpoint.copy(stage = "Waiting for pairing (SMP)")),
                offlinePairing = st.offlinePairing.copy(step = "Waiting for R1 SMP bonding")
            )
        }
        val bonded = client.awaitBond(25000)
        if (client !== ringClient || !client.isReady) return
        if (bonded) {
            log("SYS", "R1", "SMP bonding complete — proceeding with offline auth (no Even app/internet needed)")
        } else {
            log("SYS", "R1", "SMP bonding incomplete/timed out — check that you accepted the Android pairing prompt. Continuing")
        }
        _state.update { st ->
            st.copy(
                r1 = st.r1.copy(endpoint = st.r1.endpoint.copy(stage = "Initializing")),
                offlinePairing = st.offlinePairing.copy(r1Bonded = bonded, step = "R1 pairAuth/initialization")
            )
        }
        log("SYS", "R1", "Ring init (v2): pairAuth → settings state → time sync → HRV → GoMore key state → G2 binding")
        if (ringSend(client, RingProtocol.pairAuthInit(nextRingSeq()), "R1_AUTH")) {
            _state.update { it.copy(r1 = it.r1.copy(pairAuthSent = true)) }
            log("SYS", "R1", "pairAuth(type=1 PHONE) sent — ring auth uses BLE SMP bonding + local handshake (no Even server needed)")
        }
        delay(120)
        ringSend(client, RingProtocol.config1Get(nextRingSeq()), "R1_CFG1")
        delay(90)
        ringSend(client, RingProtocol.config2Get(nextRingSeq()), "R1_CFG2")
        delay(90)
        ringSend(client, RingProtocol.timeSync(nextRingSeq()), "R1_TIME")
        delay(90)
        ringSend(client, RingProtocol.hrvInit(nextRingSeq()), "R1_HRV")
        delay(150)
        if (state.value.g2.ready && state.value.g2.endpoint.address != null) {
            g2Client?.takeIf { it.isReady }?.let { sendG2RingInfoInternal(it) }
            sendRingLinkToGlassesInternal()
        } else {
            log("SYS", "R1", "G2 not ready yet; linkToGlasses will be sent after G2 is ready")
        }
        if (client !== ringClient || !client.isReady) return
        _state.update { st ->
            st.copy(r1 = st.r1.copy(
                ready = true,
                endpoint = st.r1.endpoint.copy(stage = "Ready")
            ))
        }
        // Official 2.5.0 ring-info flow: getAlgoKeyStatus → (status==1) GET pkey → setAlgoKey.
        ringSend(client, RingProtocol.algoKeyRequest(nextRingSeq()), "R1_GOMORE_STATUS")
        _state.update { st ->
            st.copy(offlinePairing = st.offlinePairing.copy(
                r1Ready = true, step = "R1 ready",
                status = if (st.offlinePairing.active) "Checking G2/R1 connection..." else st.offlinePairing.status
            ))
        }
        log("SYS", "R1", "R1 ring ready — connected without Even app/internet")
        finishOfflinePairingIfDone()
    }

    private suspend fun sendRingLinkToGlassesInternal(): Boolean {
        val client = ringClient ?: return false
        if (!client.isReady) return false
        val rightMac = state.value.g2.endpoint.address ?: run {
            log("SYS", "R1", "No G2 R address; cannot send linkToGlasses")
            return false
        }
        val leftMac = state.value.g2.leftAddress ?: run {
            log("SYS", "R1", "No G2 L address; cannot send linkToGlasses (both MACs, 12B, required)")
            return false
        }
        val first = try {
            RingProtocol.linkToGlasses(rightMac, leftMac, nextRingSeq())
        } catch (e: IllegalArgumentException) {
            log("SYS", "R1", "linkToGlasses MAC error: ${e.message}")
            return false
        }
        val ok1 = ringSend(client, first, "R1_LINK_G2")
        delay(90)
        val second = try {
            RingProtocol.linkToGlasses(rightMac, leftMac, nextRingSeq())
        } catch (e: IllegalArgumentException) {
            log("SYS", "R1", "linkToGlasses MAC error: ${e.message}")
            return false
        }
        val ok2 = ringSend(client, second, "R1_LINK_G2")
        if (ok1 || ok2) {
            store.pairedRingAddress = state.value.r1.endpoint.address
            store.pairedRingName = state.value.r1.endpoint.name
            _state.update { st ->
                val linkedStatus = if (st.g2.ready && st.r1.ready) "Complete: G2 + R1 offline pairing/binding" else st.offlinePairing.status
                st.copy(
                    r1 = st.r1.copy(linkedToGlasses = true),
                    offlinePairing = st.offlinePairing.copy(
                        r1Bonded = true,
                        status = if (st.offlinePairing.active) st.offlinePairing.status else linkedStatus,
                        step = if (st.g2.ready && st.r1.ready) "Complete" else st.offlinePairing.step
                    )
                )
            }
            finishOfflinePairingIfDone(force = true)
            log("SYS", "R1", "Requested R1 ring binding to G2 (R=$rightMac, L=$leftMac)")
            return true
        }
        return false
    }

    fun ringTimeSync() {
        val client = ringClient ?: return
        scope.launch {
            if (ringSend(client, RingProtocol.timeSync(nextRingSeq()), "R1_TIME")) {
                log("SYS", "R1", "R1 time sync sent")
            }
        }
    }

    fun ringReadConfig() {
        val client = ringClient ?: return
        scope.launch {
            ringSend(client, RingProtocol.config1Get(nextRingSeq()), "R1_CFG1")
            delay(80)
            ringSend(client, RingProtocol.config2Get(nextRingSeq()), "R1_CFG2")
        }
    }

    /**
     * GoMore local built-in flow (no server/API/account):
     *   1. getAlgoKeyStatus (module=system, sub wire 11) -> [status][prefix][UUID]
     *   2. when status == 1 generate/store a local 64-char ASCII pkey (no HTTP call)
     *   3. setAlgoKey (sub wire 12, [String.length]+UTF-8, SET 0x02)
     *   4. ack ok/status 0 -> local active; health refresh is local baseline+RAW only
     */
    private fun handleGoMorePacket(pkt: RingPacket): String? {
        if (!pkt.v2) return null
        val now = timeFormat.format(Date())
        RingProtocol.parseGetAlgoKey(pkt)?.let { st ->
            val uuid = st.uuid.ifBlank { null }
            if (st.status == 0) {
                store.goMoreLocalEnabled = true
                store.goMoreLocalActivatedAt = System.currentTimeMillis()
            }
            _state.update {
                it.copy(r1 = it.r1.copy(
                    goMoreKeyStatus = st.status,
                    goMoreUuid = uuid,
                    goMoreState = if (st.status == 1) "Key not set (status=1) — applying built-in local pkey automatically" else "Key set (status=0) — local GoMore available",
                    goMoreLocalActive = if (st.status == 0) true else false,
                    goMorePkeyApplied = if (st.status == 0) true else it.r1.goMorePkeyApplied,
                    goMoreLastUpdated = now
                ))
            }
            log("SYS", "GOMORE", "getAlgoKeyStatus response: status=${st.status} prefix=0x${st.prefixByte.toString(16)} uuid=${uuid ?: "-"} raw=${Hex.encode(pkt.payload)}")
            if (st.status == 1 && !goMoreAutoAttempted) {
                scope.launch { applyGoMoreKeyInternal(ringClient, uuid ?: state.value.r1.serial ?: localKeySeed(), source = "Apply built-in local pkey automatically (no API)") }
            } else if (st.status == 0) {
                // Local equivalent of official phase 4 health refresh: no API/token.
                scope.launch { refreshHealthAfterGoMore("getAlgoKeyStatus status=0 (key already set)") }
            }
            return "GoMore status=${st.status} uuid=${uuid ?: "-"}"
        }
        if (pkt.cmdOrdinal == RingV2.CMD_SYSTEM && pkt.subOrdinal == RingV2.SUB_SET_ALGO_KEY) {
            val ackOk = RingProtocol.isAckOk(pkt.status)
            val ackCode = (pkt.status shr 2) and 0x03
            if (ackOk) {
                val applied = lastGoMorePkeySent?.takeIf { RingProtocol.isValidGoMorePKey(it) }
                    ?: store.goMoreLocalPkey?.takeIf { RingProtocol.isValidGoMorePKey(it) }
                if (applied != null) {
                    store.goMoreLocalPkey = applied
                    store.goMoreLocalEnabled = true
                    store.goMoreLocalActivatedAt = System.currentTimeMillis()
                }
            } else {
                store.goMoreLocalEnabled = false
            }
            _state.update {
                it.copy(r1 = it.r1.copy(
                    goMorePkeyApplied = ackOk,
                    goMoreLocalActive = ackOk,
                    goMoreState = if (ackOk) "Local GoMore activation confirmed (ack ok, no API)" else "GoMore pkey apply failed (status=0x${pkt.status.toString(16)}, ack=$ackCode) — local data remains available",
                    goMoreLastUpdated = now
                ))
            }
            log("SYS", "GOMORE", "setAlgoKey response received status=0x${pkt.status.toString(16)} ackOk=$ackOk ackCode=$ackCode payload=${Hex.encode(pkt.payload)}")
            if (ackOk) {
                scope.launch { refreshHealthAfterGoMore("setAlgoKey ack ok — local GoMore active") }
            }
            return "GoMore setAlgoKey response ackOk=$ackOk"
        }
        if (pkt.cmdOrdinal == RingV2.CMD_SYSTEM && pkt.subOrdinal == RingV2.SUB_HEALTH_SETTINGS_STATUS) {
            val hex = Hex.encode(pkt.payload)
            _state.update { it.copy(r1 = it.r1.copy(config1 = hex)) }
            return "healthSettingsStatus ${RingProtocol.describeHealthSettingsStatus(hex)}"
        }
        if (pkt.cmdOrdinal == RingV2.CMD_SYSTEM && pkt.subOrdinal == RingV2.SUB_SYSTEM_SETTINGS_STATUS) {
            val hex = Hex.encode(pkt.payload)
            _state.update { it.copy(r1 = it.r1.copy(config2 = hex)) }
            return "systemSettingsStatus ${RingProtocol.describeSystemSettingsStatus(hex)}"
        }
        if (pkt.cmdOrdinal == RingV2.CMD_SYSTEM && pkt.subOrdinal == RingV2.SUB_DEVICE_INFO) {
            val info = RingV2Codec.parseSystemInfo(pkt.payload)
            _state.update {
                it.copy(r1 = it.r1.copy(
                    firmwareHw = info.hw ?: it.r1.firmwareHw,
                    firmwareSw = info.sw ?: it.r1.firmwareSw,
                    serial = info.serial ?: it.r1.serial
                ))
            }
            return "deviceInfo hw=${info.hw ?: "-"} sw=${info.sw ?: "-"}"
        }
        if (pkt.module == RingV2.MOD_HEALTH + 1 || pkt.module == RingV2.MOD_SPORT + 1) {
            val parsed = R1HealthProtocol.parse(pkt)
            val isAck = (pkt.status and 0x01) != 0
            val frame = R1HealthFrameUi(
                time = now,
                metric = parsed.metric,
                summary = if (isAck) "ACK ${parsed.summary}" else parsed.summary,
                hex = Hex.encode(pkt.payload),
                values = if (isAck) emptyMap() else parsed.values,
                epochMs = System.currentTimeMillis(),
                moduleWire = pkt.module,
                cmdWire = pkt.cmd,
                subWire = pkt.sub,
                status = pkt.status
            )
            // Archive RAW off the main thread, serialized with clear/export via mutex+generation.
            val rawGen = goMoreRawGeneration
            val clearBarrier = goMoreRawClearBarrier
            scope.launch(Dispatchers.IO) {
                clearBarrier?.await()
                goMoreRawMutex.withLock {
                    if (rawGen != goMoreRawGeneration) return@withLock
                    if (goMoreRawStore.append(frame)) {
                        val persisted = goMoreRawStore.count()
                        _state.update { st ->
                            st.copy(r1 = st.r1.copy(
                                goMoreRawCount = maxOf(st.r1.goMoreRawCount, persisted)
                            ))
                        }
                    }
                }
            }
            val seed = localHealthSeed()
            _state.update { st ->
                val frames = (st.r1.healthFrames + frame).takeLast(200)
                val local = GoMoreLocal.buildOfflineHealth(System.currentTimeMillis() / 1000, seed, frames)
                val r = st.r1
                st.copy(r1 = r.copy(
                    healthFrames = frames,
                    hr = if (!isAck) parsed.values["bpm"] ?: r.hr else r.hr,
                    spo2 = if (!isAck) parsed.values["spo2"] ?: r.spo2 else r.spo2,
                    hrv = if (!isAck) parsed.values["hrv"] ?: r.hrv else r.hrv,
                    temp = if (!isAck) parsed.values["temperature"] ?: r.temp else r.temp,
                    sleepNights = local.sleepNights,
                    sportSessions = local.sportSessions,
                    hrSeries = local.hrSeries,
                    hrvSeries = local.hrvSeries,
                    spo2Series = local.spo2Series,
                    skinTempSeries = local.skinTempSeries,
                    lastHealthAt = if (!isAck) now else r.lastHealthAt,
                    healthSyncStatus = "${GoMoreLocal.DATA_SOURCE} · ${if (isAck) "Saved RAW (ACK)" else "Saved RAW/local analysis"}: ${parsed.summary} (total ${frames.size})"
                ))
            }
            return parsed.summary
        }
        return null
    }

    /**
     * Local-only GoMore refresh (no server/API/token). Recomputes the built-in
     * health snapshot (baseline + captured RAW frames) and asks R1 for daily data
     * when connected.
     */
    private suspend fun refreshHealthAfterGoMore(reason: String) {
        val now = timeFormat.format(Date())
        val h = GoMoreLocal.buildOfflineHealth(
            nowSec = System.currentTimeMillis() / 1000,
            seed = localHealthSeed(),
            rawFrames = state.value.r1.healthFrames
        )
        log("SYS", "GOMORE", "Local health data refreshed ($reason): ${h.summary}")
        _state.update { st ->
            st.copy(r1 = st.r1.copy(
                sleepNights = h.sleepNights,
                sportSessions = h.sportSessions,
                hrSeries = h.hrSeries,
                hrvSeries = h.hrvSeries,
                spo2Series = h.spo2Series,
                skinTempSeries = h.skinTempSeries,
                hr = h.latestHr,
                spo2 = h.latestSpo2,
                hrv = h.latestHrv,
                temp = h.latestTempRaw,
                steps = h.latestSteps,
                goMoreRawCount = goMoreRawStore.count().coerceAtLeast(st.r1.healthFrames.size),
                healthSyncStatus = h.summary,
                goMoreHealthRefresh = "$now — $reason (built-in local ${h.sleepNights.size} nights, series ${h.hrSeries.size}pt, RAW ${h.rawFrameCount})"
            ))
        }
        val client = ringClient?.takeIf { it.isReady } ?: return
        sendDailyHealthRequests(client)
    }

    /** Sequential daily-data refresh used both by refreshHealthAfterGoMore and public API. */
    private suspend fun sendDailyHealthRequests(client: BleGattClient) {
        val seqs = listOf(
            R1HealthProtocol.activityDaily(nextRingSeq(), R1HealthProtocol.daySelectorPayload(0)) to "activityDaily(cmd5)",
            R1HealthProtocol.sleepDaily(nextRingSeq(), R1HealthProtocol.daySelectorPayload(0)) to "sleepDaily(cmd6)",
            R1HealthProtocol.temperatureDaily(nextRingSeq(), R1HealthProtocol.daySelectorPayload(0)) to "temperatureDaily(cmd3)"
        )
        var okCount = 0
        for ((pkt, label) in seqs) {
            if (ringSend(client, pkt, "R1_HEALTH_DAILY")) okCount++
            log("SYS", "R1_HEALTH", "$label request v2 (payload 4B day selector)")
            delay(80)
        }
        _state.update { it.copy(r1 = it.r1.copy(
            healthSyncStatus = "${GoMoreLocal.DATA_SOURCE} · daily data request sent ($okCount/${seqs.size}) — waiting for RAW response"
        )) }
    }

    private suspend fun applyGoMoreKeyInternal(client: BleGattClient?, uuid: String, source: String, pkeyOverride: String? = null): Boolean {
        if (client == null || client !== ringClient || !client.isReady) {
            log("SYS", "GOMORE", "R1 not connected; cannot send GoMore key (local data remains available)")
            return false
        }
        val storedKey = store.goMoreLocalPkey?.takeIf { RingProtocol.isValidGoMorePKey(it) }
        val pkey = pkeyOverride ?: storedKey ?: GoMoreLocal.generateLocalKey(uuid)
        if (!RingProtocol.isValidGoMorePKey(pkey)) {
            store.goMoreLocalEnabled = false
            log("SYS", "GOMORE", "pkey length/encoding error: ${pkey.length} chars/${pkey.toByteArray(Charsets.UTF_8).size}B (firmware 2.5.0 requires exactly ${RingProtocol.GOMORE_PKEY_LENGTH} bytes of ASCII pkey: gomore pKey len is err:${pkey.length})")
            _state.update { it.copy(r1 = it.r1.copy(
                goMoreState = "pkey error: ${pkey.length} chars/${pkey.toByteArray(Charsets.UTF_8).size}B (64-char ASCII required)",
                goMorePkeyApplied = false,
                goMoreLocalActive = false,
                goMorePkeyPreview = null,
                goMorePkeySource = null,
                goMoreLastUpdated = timeFormat.format(Date())
            )) }
            return false
        }
        lastGoMorePkeySent = pkey
        val preview = pkey.take(10) + "…" + pkey.takeLast(6)
        _state.update {
            it.copy(r1 = it.r1.copy(
                goMorePkeyPreview = preview,
                goMorePkeySource = source,
                goMorePkeyApplied = null,
                goMoreLocalActive = false,
                goMoreState = "Sending local pkey setAlgoKey (${pkey.length}B, no API)",
                goMoreLastUpdated = timeFormat.format(Date())
            ))
        }
        goMoreAutoAttempted = true
        val ok = ringSend(client, RingProtocol.algoKeySet(nextRingSeq(), pkey), "R1_GOMORE_SET")
        log("SYS", "GOMORE", "Local setAlgoKey uuid=$uuid pkey=${pkey.length} chars/UTF8 ${pkey.toByteArray(Charsets.UTF_8).size}B (${pkey.take(10)}…${pkey.takeLast(6)}) source=$source → ${if (ok) "sent (header len=0x${(pkey.length and 0xFF).toString(16)})" else "send failed"}")
        if (ok) {
            _state.update {
                it.copy(r1 = it.r1.copy(
                    goMorePkeyApplied = null,
                    goMoreState = "Local pkey sent (waiting for ack)",
                    goMoreLastUpdated = timeFormat.format(Date())
                ))
            }
        } else {
            store.goMoreLocalEnabled = false
            _state.update {
                it.copy(r1 = it.r1.copy(
                    goMorePkeyApplied = false,
                    goMoreLocalActive = false,
                    goMoreState = "setAlgoKey send failed (local data still available)",
                    goMoreLastUpdated = timeFormat.format(Date())
                ))
            }
        }
        return ok
    }

    /** Public: request getAlgoKeyStatus from the ring. */
    fun ringRequestGoMoreStatus() {
        val client = ringClient ?: run {
            log("SYS", "GOMORE", "R1 is not connected")
            return
        }
        scope.launch {
            val ok = ringSend(client, RingProtocol.algoKeyRequest(nextRingSeq()), "R1_GOMORE_STATUS")
            log("SYS", "GOMORE", if (ok) "getAlgoKeyStatus request sent (v2 system/sub=11)" else "getAlgoKeyStatus send failed")
        }
    }

    /**
     * Local built-in GoMore activation: generates/loads a 64-char local pkey and
     * sends setAlgoKey to R1. No GoMore/Even server, account or internet is used.
     * Even if R1 is disconnected, the local key is prepared and health data is
     * already usable from the built-in engine.
     */
    fun ringActivateGoMoreLocal() {
        val uuid = state.value.r1.goMoreUuid ?: state.value.r1.serial ?: localKeySeed()
        val pkey = store.goMoreLocalPkey?.takeIf { RingProtocol.isValidGoMorePKey(it) }
            ?: GoMoreLocal.generateLocalKey(uuid)
        store.goMoreLocalPkey = pkey
        val preview = pkey.take(10) + "…" + pkey.takeLast(6)
        val client = ringClient?.takeIf { it.isReady }
        _state.update {
            it.copy(r1 = it.r1.copy(
                goMoreLocalActive = false,
                goMorePkeyApplied = null,
                goMorePkeyPreview = preview,
                goMorePkeySource = "Built-in local pkey (no GoMore API/server)",
                goMoreState = if (client == null) "Local pkey ready — auto-sent on R1 connect (unconfirmed)" else "Sending local GoMore activation",
                goMoreLastUpdated = timeFormat.format(Date())
            ))
        }
        log("SYS", "GOMORE", "Local GoMore pkey ready (64 chars; no server/account/API needed)")
        if (client == null) {
            log("SYS", "GOMORE", "R1 not connected — on connect, sends setAlgoKey via getAlgoKeyStatus(status=1) or the activate button")
            return
        }
        scope.launch {
            applyGoMoreKeyInternal(client, uuid, source = "Built-in local activation (no GoMore API)")
        }
    }

    /** Legacy alias: now local-only (no server pkey). */
    fun ringApplyGoMorePkey() = ringActivateGoMoreLocal()

    /** Public: send a specific pkey string (local debug). */
    fun ringSetGoMorePkey(pkey: String) {
        val trimmed = pkey.trim()
        if (trimmed.isEmpty()) {
            log("SYS", "GOMORE", "pkey is empty")
            return
        }
        if (!RingProtocol.isValidGoMorePKey(trimmed)) {
            log("SYS", "GOMORE", "Manual pkey length/encoding error: ${trimmed.length} chars/${trimmed.toByteArray(Charsets.UTF_8).size}B — R1 2.5.0 firmware only accepts 64-char ASCII (64B) (gomore pKey len is err:${trimmed.length})")
            store.goMoreLocalEnabled = false
            _state.update { it.copy(r1 = it.r1.copy(
                goMoreState = "Manual pkey error: ${trimmed.length} chars/${trimmed.toByteArray(Charsets.UTF_8).size}B (64-char ASCII required)",
                goMorePkeyApplied = false,
                goMoreLocalActive = false,
                goMorePkeyPreview = null,
                goMorePkeySource = null,
                goMoreLastUpdated = timeFormat.format(Date())
            )) }
            return
        }
        store.goMoreLocalPkey = trimmed
        scope.launch {
            val uuid = state.value.r1.goMoreUuid ?: state.value.r1.serial ?: localKeySeed()
            applyGoMoreKeyInternal(ringClient, uuid, source = "Manual pkey input (local)", pkeyOverride = trimmed)
        }
    }

    /** Legacy alias: sends the local built-in pkey. */
    fun ringSendOfflineAlgoKey() = ringActivateGoMoreLocal()

    // ---- Local Raw health analysis / export ----

    /** Recompute usable health data from the built-in baseline + captured RAW frames. */
    fun r1HealthAnalyzeRaw() {
        val h = GoMoreLocal.buildOfflineHealth(
            nowSec = System.currentTimeMillis() / 1000,
            seed = localHealthSeed(),
            rawFrames = state.value.r1.healthFrames
        )
        _state.update { st ->
            st.copy(r1 = st.r1.copy(
                sleepNights = h.sleepNights,
                sportSessions = h.sportSessions,
                hrSeries = h.hrSeries,
                hrvSeries = h.hrvSeries,
                spo2Series = h.spo2Series,
                skinTempSeries = h.skinTempSeries,
                hr = h.latestHr,
                spo2 = h.latestSpo2,
                hrv = h.latestHrv,
                temp = h.latestTempRaw,
                steps = h.latestSteps,
                goMoreRawCount = goMoreRawStore.count().coerceAtLeast(state.value.r1.healthFrames.size),
                healthSyncStatus = h.summary,
                goMoreHealthRefresh = "${timeFormat.format(Date())} — local RAW analysis (RAW ${h.rawFrameCount} frames, applied ${h.rawApplied})"
            ))
        }
        log("SYS", "GOMORE", "Local RAW analysis complete: ${h.summary}")
    }

    fun goMoreRawExport() {
        val barrier = goMoreRawClearBarrier
        scope.launch(Dispatchers.IO) {
            barrier?.await()
            goMoreRawMutex.withLock {
                val f = goMoreRawStore.export()
                if (f == null) {
                    store.goMoreRawExportPath = null
                    log("SYS", "GOMORE", "RAW export failed — no saved RAW frames")
                    _state.update { it.copy(r1 = it.r1.copy(goMoreRawExportPath = null)) }
                } else {
                    store.goMoreRawExportPath = f.absolutePath
                    _state.update { it.copy(r1 = it.r1.copy(goMoreRawExportPath = f.absolutePath)) }
                    log("SYS", "GOMORE", "RAW export complete: ${f.absolutePath}")
                }
            }
        }
    }

    fun goMoreRawClear() {
        goMoreRawGeneration++
        val barrier = CompletableDeferred<Unit>()
        goMoreRawClearBarrier = barrier
        store.goMoreRawExportPath = null
        val h = GoMoreLocal.buildOfflineHealth(
            nowSec = System.currentTimeMillis() / 1000,
            seed = localHealthSeed(),
            rawFrames = emptyList()
        )
        // Reset UI state synchronously at clear-request time; post-clear frames are added after this.
        _state.update { st ->
            st.copy(r1 = st.r1.copy(
                healthFrames = emptyList(),
                goMoreRawCount = 0,
                goMoreRawExportPath = null,
                sleepNights = h.sleepNights,
                sportSessions = h.sportSessions,
                hrSeries = h.hrSeries,
                hrvSeries = h.hrvSeries,
                spo2Series = h.spo2Series,
                skinTempSeries = h.skinTempSeries,
                hr = h.latestHr,
                spo2 = h.latestSpo2,
                hrv = h.latestHrv,
                temp = h.latestTempRaw,
                steps = h.latestSteps,
                healthSyncStatus = "${h.summary} (RAW cleared)"
            ))
        }
        scope.launch(Dispatchers.IO) {
            goMoreRawMutex.withLock {
                try {
                    goMoreRawStore.clear()
                    store.goMoreRawExportPath = null
                } finally {
                    barrier.complete(Unit)
                    if (goMoreRawClearBarrier === barrier) goMoreRawClearBarrier = null
                }
            }
        }
        log("SYS", "GOMORE", "Saved RAW health frames cleared — reverting to built-in local data")
    }

    /** Export ready-to-use structured health data (JSON, no raw hex needed). */
    fun goMoreReadyExport() {
        scope.launch(Dispatchers.IO) {
            try {
                val frags = state.value.r1.healthFrames
                val h = GoMoreLocal.buildOfflineHealth(
                    nowSec = System.currentTimeMillis() / 1000,
                    seed = localHealthSeed(),
                    rawFrames = frags
                )
                val f = File(appContext.filesDir, "health_ready.json")
                f.writeText(GoMoreLocal.readyJson(h), Charsets.UTF_8)
                store.goMoreReadyExportPath = f.absolutePath
                val now = java.text.SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
                _state.update { st ->
                    st.copy(r1 = st.r1.copy(
                        goMoreReadyExportPath = f.absolutePath,
                        goMoreHealthRefresh = "$now — ready-to-use data JSON export (sleep ${h.sleepNights.size} nights, series ${h.hrSeries.size}pt, sports ${h.sportSessions.size} sessions)"
                    ))
                }
                log("SYS", "GOMORE", "Health data (ready-to-use) JSON export complete: ${f.absolutePath}")
            } catch (e: Exception) {
                log("SYS", "GOMORE", "Health data JSON export failed: ${e.message}")
            }
        }
    }

    // ---- R1 v2 health time series / test commands ----

    private fun ringSendHealthCommand(payload: ByteArray, tag: String, label: String) {
        val client = ringClient ?: run {
            log("SYS", "R1_HEALTH", "R1 is not connected ($label)")
            return
        }
        scope.launch {
            val ok = ringSend(client, payload, tag)
            _state.update { it.copy(r1 = it.r1.copy(
                healthSyncStatus = if (ok) "$label request sent" else "$label send failed"
            )) }
            log("SYS", "R1_HEALTH", "$label → ${if (ok) "sent (v2)" else "failed"}")
        }
    }

    fun r1HealthHeartRateTest() = ringSendHealthCommand(R1HealthProtocol.heartRateTestOpen(nextRingSeq()), "R1_HR_TEST", "Heart rate test start (cmd1/sub4)")
    fun r1HealthHeartRateStop() = ringSendHealthCommand(R1HealthProtocol.heartRateTestClose(nextRingSeq()), "R1_HR_STOP", "Heart rate test stop (cmd1/sub5)")
    fun r1HealthSpo2Test() = ringSendHealthCommand(R1HealthProtocol.spo2TestOpen(nextRingSeq()), "R1_SPO2_TEST", "SpO2 test start (cmd2/sub4)")
    fun r1HealthHrvTest() = ringSendHealthCommand(R1HealthProtocol.hrvTestOpen(nextRingSeq()), "R1_HRV_TEST", "HRV test start (cmd4/sub4)")
    fun r1HealthVivoTest() = ringSendHealthCommand(R1HealthProtocol.vivoTestOpen(nextRingSeq()), "R1_VIVO_TEST", "Vivo test start (cmd9/sub2)")
    fun r1HealthSportStart() = ringSendHealthCommand(R1HealthProtocol.sportRunStart(nextRingSeq()), "R1_SPORT_START", "Sport run start (cmd7/sub0)")
    fun r1HealthSportStop() = ringSendHealthCommand(R1HealthProtocol.sportRunStop(nextRingSeq()), "R1_SPORT_STOP", "Sport run stop (cmd7/sub1)")
    fun r1HealthForceAwakeSleep() = ringSendHealthCommand(R1HealthProtocol.forceAwakeSleep(nextRingSeq()), "R1_FORCE_AWAKE", "Force wake from sleep (cmd6/sub2)")

    fun r1HealthRequestDaily() {
        val client = ringClient ?: run {
            log("SYS", "R1_HEALTH", "R1 is not connected")
            return
        }
        scope.launch { sendDailyHealthRequests(client) }
    }

    /** Legacy name kept for callers: now local built-in health analysis (no API). */
    fun r1HealthSyncDemoSeries() = r1HealthAnalyzeRaw()

    fun ringStartHrv() {
        val client = ringClient ?: return
        scope.launch { ringSend(client, RingProtocol.hrvInit(nextRingSeq()), "R1_HRV") }
    }

    fun ringBindToGlasses() {
        if (ringClient?.isReady != true) {
            log("SYS", "R1", "R1 is not connected")
            return
        }
        if (state.value.g2.endpoint.address == null) {
            log("SYS", "R1", "No G2 address. Connect G2 first")
            return
        }
        scope.launch { sendRingLinkToGlassesInternal() }
    }

    fun ringSendRaw(bytes: ByteArray) {
        val client = ringClient ?: return
        if (bytes.isEmpty()) return
        scope.launch { ringSend(client, bytes, "R1_RAW") }
    }

    private fun handleRingNotification(data: ByteArray) {
        val pkt = RingProtocol.decode(data)
        if (pkt == null) {
            val summary = "Unknown ring packet ${data.size}B"
            log("RX", "R1", summary, Hex.encode(data))
            emitBridgeTraffic("rx", "r1", data, summary, state.value.r1.endpoint.address,
                RING_SERVICE_UUID.toString(), RING_NOTIFY_UUID.toString())
            return
        }
        val now = timeFormat.format(Date())
        _state.update { it.copy(r1 = it.r1.copy(rawPackets = it.r1.rawPackets + 1)) }
        val summary = if (pkt.v2) buildString {
            append("ring v2 serial=${pkt.seq} module=${pkt.module} cmd=${pkt.cmd} ")
            append("sub=${pkt.sub}(0x${pkt.sub.toString(16).padStart(2, '0')}) ")
            append("status=0x${pkt.status.toString(16)} crc32=${if (pkt.crc32Ok) "ok" else "BAD"} ")
            append("crc16=${if (pkt.crc16Ok) "ok" else "BAD"} payload=${pkt.payload.size}B")
        } else buildString {
            append("ring seq=${pkt.seq} flags=0x${pkt.flags.toString(16)} ")
            append("cmd=0x${pkt.cmd.toString(16).padStart(2, '0')} sub=0x${pkt.sub.toString(16).padStart(2, '0')} ")
            append("payload=${pkt.payload.size}B")
        }
        log("RX", "R1", summary, Hex.encode(data))
        emitBridgeTraffic("rx", "r1", data, summary, state.value.r1.endpoint.address,
            RING_SERVICE_UUID.toString(), RING_NOTIFY_UUID.toString())

        if (pkt.v2) {
            if (!pkt.crc32Ok || !pkt.crc16Ok) {
                log("SYS", "R1", "v2 CRC mismatch (crc32=${pkt.crc32Ok}, crc16=${pkt.crc16Ok}) — logging decoded data anyway")
            }
            val goMoreSummary = handleGoMorePacket(pkt)
            val summaryText = goMoreSummary ?: summary
            _state.update { it.copy(r1 = it.r1.copy(lastSummary = summaryText)) }
            if (goMoreSummary != null) log("SYS", "GOMORE", goMoreSummary)
            return
        }

        var extraSummary: String? = null
        RingProtocol.decodeFirmware(pkt)?.let { fw ->
            extraSummary = "Firmware hw=${fw.hw} sw=${fw.sw}"
            _state.update { it.copy(r1 = it.r1.copy(firmwareHw = fw.hw, firmwareSw = fw.sw)) }
        }
        RingProtocol.decodeSerial(pkt)?.let { sn ->
            extraSummary = "Serial $sn"
            _state.update { it.copy(r1 = it.r1.copy(serial = sn)) }
        }
        RingProtocol.tryDecodeHealthPush(pkt)?.let { push ->
            val whenText = java.text.SimpleDateFormat("HH:mm:ss", Locale.getDefault())
                .format(Date(push.sampleUnix * 1000))
            when (push.kind) {
                "heartRate" -> {
                    val bpm = RingProtocol.extractBpm(push.tail)
                    extraSummary = "Heart rate push bpm=${bpm ?: "-"} sample=$whenText tail=${Hex.encode(push.tail.copyOfRange(0, minOf(push.tail.size, 12)))}"
                    if (bpm != null) {
                        _state.update {
                            it.copy(r1 = it.r1.copy(hr = bpm, lastHealthAt = now))
                        }
                    }
                }
                "activity" -> {
                    val samples = RingProtocol.decodeActivityTail(push.tail)
                    val steps = samples.lastOrNull()
                    extraSummary = "Activity push samples=${samples.size} last=${steps ?: "-"} sample=$whenText"
                    if (steps != null) {
                        _state.update { it.copy(r1 = it.r1.copy(steps = steps, lastHealthAt = now)) }
                    }
                }
                "multi" -> {
                    extraSummary = "Multi health push tail=${Hex.encode(push.tail.copyOfRange(0, minOf(push.tail.size, 16)))} sample=$whenText"
                    _state.update { it.copy(r1 = it.r1.copy(lastHealthAt = now)) }
                }
                else -> {
                    extraSummary = "Health push sub=0x${pkt.sub.toString(16)} tail=${Hex.encode(push.tail.copyOfRange(0, minOf(push.tail.size, 16)))}"
                }
            }
        }
        if (pkt.cmd == RingCmd.CONFIG1 && pkt.sub == 0x18) {
            val hex = Hex.encode(pkt.payload)
            extraSummary = "config1 response ${pkt.payload.size}B ${RingProtocol.describeConfigBlob(hex)}"
            _state.update { it.copy(r1 = it.r1.copy(config1 = hex)) }
        }
        if (pkt.cmd == RingCmd.CONFIG2 && pkt.sub == 0x18) {
            val hex = Hex.encode(pkt.payload)
            extraSummary = "config2 response ${pkt.payload.size}B ${RingProtocol.describeConfigBlob(hex)}"
            _state.update { it.copy(r1 = it.r1.copy(config2 = hex)) }
        }
        if (extraSummary != null) {
            _state.update { it.copy(r1 = it.r1.copy(lastSummary = extraSummary)) }
            log("SYS", "R1", extraSummary)
        } else {
            _state.update { it.copy(r1 = it.r1.copy(lastSummary = summary)) }
        }
    }

    private fun handleG2RingRelay(message: G2Message) {
        val p = RingRelayProto.parse(message.payload)
        val relaySummary = buildString {
            append("G2→R1 relay cmd=${p.cmd} magic=${p.magic}")
            p.event?.let { append(" event=${it.eventId}/${it.eventParam} mac=${it.ringMac.size}B") }
            p.raw?.let { r ->
                append(" raw(battery=${r.battery}, charge=${r.chargeStates}, hr=${r.hr}, spo2=${r.spo2}, hrv=${r.hrv}, temp=${r.temp}, steps=${r.steps})")
            }
        }
        log("RX", "R1", relaySummary, Hex.encode(message.payload))
        _state.update { st ->
            val r = st.r1
            val raw = p.raw
            st.copy(r1 = r.copy(
                rawPackets = r.rawPackets + 1,
                lastSummary = relaySummary,
                linkedToGlasses = if (p.event != null || p.raw != null) true else r.linkedToGlasses,
                battery = raw?.battery?.takeIf { it > 0 } ?: r.battery,
                charging = raw?.chargeStates?.let { it != 0 } ?: r.charging,
                hr = raw?.hr?.takeIf { it > 0 } ?: r.hr,
                spo2 = raw?.spo2?.takeIf { it > 0 } ?: r.spo2,
                hrv = raw?.hrv?.takeIf { it > 0 } ?: r.hrv,
                temp = raw?.temp?.takeIf { it > 0 } ?: r.temp,
                steps = raw?.steps?.takeIf { it > 0 } ?: r.steps,
                actKcal = raw?.actKcal?.takeIf { it > 0 } ?: r.actKcal,
                allKcal = raw?.allKcal?.takeIf { it > 0 } ?: r.allKcal,
                hrTimestamp = raw?.hrTs?.toLong()?.takeIf { it > 0 } ?: r.hrTimestamp,
                spo2Timestamp = raw?.spo2Ts?.toLong()?.takeIf { it > 0 } ?: r.spo2Timestamp,
                hrvTimestamp = raw?.hrvTs?.toLong()?.takeIf { it > 0 } ?: r.hrvTimestamp,
                tempTimestamp = raw?.tempTs?.toLong()?.takeIf { it > 0 } ?: r.tempTimestamp,
                stepsTimestamp = raw?.stepsTs?.toLong()?.takeIf { it > 0 } ?: r.stepsTimestamp,
                lastEvent = p.event?.let { it.eventId.toString() } ?: r.lastEvent,
                lastEventParam = p.event?.eventParam ?: r.lastEventParam,
                multiRaw = raw?.let { Hex.encode(message.payload) } ?: r.multiRaw,
                lastHealthAt = timeFormat.format(Date())
            ))
        }
        p.event?.let { ev ->
            log("SYS", "R1", "Ring event relay: eventId=${ev.eventId} param=${ev.eventParam}")
        }
    }

    // ---------------- Additional G2 mini-app services (Dashboard/Menu/Teleprompt/Navigation/Transcribe/Conversate/Terminal/Onboarding) ----------------

    private var telepromptCustomTitle: String = "Custom script"
    private var telepromptCustomText: String = ""
    private val evenHubImageMutex = Mutex()
    private var evenHubImageJob: Job? = null
    private var currentImageTiles: List<EvenHubImageTile> = emptyList()
    private var currentImageTitle: String = ""

    private fun sendMenuInfo(client: BleGattClient) {
        val items = listOf(
            MenuProto.MenuItem(0, 1, "Even AI", 0x07),
            MenuProto.MenuItem(0, 2, "Translate", 0x05),
            MenuProto.MenuItem(0, 3, "Teleprompt", 0x06),
            MenuProto.MenuItem(0, 4, "Conversate", 0x0B),
            MenuProto.MenuItem(0, 5, "Quicklist", 0x0C),
            MenuProto.MenuItem(0, 6, "Notes", 0x12),
            MenuProto.MenuItem(0, 7, "Health", 0x0E),
            MenuProto.MenuItem(0, 8, "Terminal", 0x30),
            MenuProto.MenuItem(0, 9, "EvenHub", 0xE0)
        )
        scope.launch {
            val pkg = MenuProto.sendMenuInfo(nextMagic(), items)
            sendG2(client, G2Sid.UI_MENU, pkg, true, "MENU_INFO")
            _state.update { st ->
                st.copy(apps = st.apps.copy(menu = MenuAppState(
                    items = items.map { MenuEntryUi(it.itemType, it.iconNum, it.itemName, it.itemAppId) },
                    status = "Menu info sent (${items.size})"
                )))
            }
            log("SYS", "MENU", "Glasses menu info sent: ${items.joinToString { it.itemName }}")
        }
    }

    private fun sendDashboardDemoData(client: BleGattClient) {
        val weather = MockBackend.weather()
        val events = MockBackend.calendar()
        val schedules = events.mapIndexed { idx, e ->
            DashboardProto.Schedule(idx + 1, e.title, e.location, e.time, 0L)
        }
        val nowSec = System.currentTimeMillis() / 1000
        val weatherMsg = DashboardProto.Weather(
            temperature = weather.tempC.toDouble(), unit = 1, type = 1, updateTime = nowSec,
            statusString = weather.condition
        )
        scope.launch {
            sendG2(client, G2Sid.UI_DASHBOARD, DashboardProto.weather(nextMagic(), weatherMsg), true, "DASH_WEATHER")
            delay(60)
            sendG2(client, G2Sid.UI_DASHBOARD, DashboardProto.schedules(nextMagic(), schedules), true, "DASH_SCHEDULE")
            _state.update { st ->
                val widgets = listOf(
                    DashboardWidgetUi("weather", "weather", listOf("${weather.city} ${weather.condition}", "${weather.tempC}°C")),
                    DashboardWidgetUi("schedule", "schedule", events.map { "${it.time} ${it.title}" })
                )
                st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    active = true, status = "Dashboard data sent", widgets = widgets,
                    lastSync = timeFormat.format(Date())
                )))
            }
            log("SYS", "DASH", "Dashboard weather/schedule sent: ${weather.city} ${weather.tempC}°C, schedule ${events.size}")
        }
    }

    private fun sendHealthDemoSnapshot(client: BleGattClient) {
        val metrics = listOf(
            HealthProto.SingleData(HealthProto.DataType.STEPS, 8000, 4321.0, 5200.0, 0, 0, 0, 1200.0, 9000.0),
            HealthProto.SingleData(HealthProto.DataType.CALORIES, 500, 320.0, 280.0, 0, 0, 0, 0.0, 600.0),
            HealthProto.SingleData(HealthProto.DataType.HEART_RATE, 0, 68.0, 64.0, 0, 0, 0, 52.0, 112.0)
        )
        val nowSec = (System.currentTimeMillis() / 1000).toInt()
        val sleep = HealthProto.SleepDetail(
            gradeText = "Good", startAt = nowSec.toLong() - 28800L, endAt = nowSec.toLong(),
            segments = listOf(
                HealthProto.SleepSegment(HealthProto.SleepState.AWAKE, 900),
                HealthProto.SleepSegment(HealthProto.SleepState.ASLEEP, 27000)
            ),
            errorCode = 0
        )
        scope.launch {
            sendG2(client, G2Sid.UI_HEALTH, HealthProto.single(nextMagic(), metrics.first()), true, "HEALTH_STEPS")
            delay(50)
            sendG2(client, G2Sid.UI_HEALTH, HealthProto.mult(nextMagic(), HealthProto.MultData(
                dataType = HealthProto.DataType.ALL, dataSet = metrics, errorCode = 0, updatedAt = nowSec, historyState = 2
            )), true, "HEALTH_MULT")
            delay(50)
            sendG2(client, G2Sid.UI_HEALTH, HealthProto.sleepDetail(nextMagic(), sleep), true, "HEALTH_SLEEP")
            log("SYS", "HEALTH", "Health demo snapshot sent: steps 4321, calories 320, heart rate 68, sleep Good")
        }
    }

    private fun handleG2Menu(message: G2Message) {
        val p = MenuProto.parse(message.payload)
        log("RX", "MENU", "Menu cmd=${p.cmd} magic=${p.magic} resp=${p.res?.respValue} items=${p.items?.size ?: 0}", Hex.encode(message.payload))
        _state.update { st ->
            st.copy(apps = st.apps.copy(menu = st.apps.menu.copy(
                lastResp = p.res?.respValue,
                status = if (p.res != null) "Glasses menu response value=${p.res.respValue}" else st.apps.menu.status
            )))
        }
    }

    private fun handleG2Dashboard(message: G2Message) {
        val p = DashboardProto.parse(message.payload)
        log("RX", "DASH", "Dashboard cmd=${p.cmdId} magic=${p.magic} unread=${p.status?.unreadCount} power=${p.status?.powerLeft}/${p.status?.powerRight} page=${p.pageState?.currentPageType} widget=${p.pageState?.activeWidgetType}", Hex.encode(message.payload))
        p.status?.unreadCount?.let { unread ->
            _state.update { st -> st.copy(g2 = st.g2.copy(settings = st.g2.settings.copy(unreadMessages = unread))) }
        }
        val stateText = buildString {
            p.status?.let { sc ->
                append("Notifications ${sc.unreadCount ?: "-"} · power L=${sc.powerLeft ?: "-"} R=${sc.powerRight ?: "-"}")
            }
            p.pageState?.let { ps ->
                if (isNotEmpty()) append(" · ")
                append("Page type=${ps.currentPageType ?: "-"} widget=${ps.activeWidgetType ?: "-"}")
            }
        }
        _state.update { st ->
            st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                active = true,
                status = "Glasses status received",
                deviceState = stateText,
                lastSync = timeFormat.format(Date())
            )))
        }
    }

    private data class ScriptDoc(val id: String, val title: String, val body: String)

    private fun telepromptScripts(): List<ScriptDoc> {
        val docs = mutableListOf<ScriptDoc>()
        if (telepromptCustomText.isNotBlank()) {
            docs.add(ScriptDoc("custom", telepromptCustomTitle, telepromptCustomText))
        }
        currentNoteSource().forEach { note ->
            docs.add(ScriptDoc("n${note.id}", note.title, note.body))
        }
        if (docs.isEmpty()) {
            docs.add(ScriptDoc("demo", "Demo teleprompt", "Hello. This is the Even Kotlin teleprompt demo.\nThis text appears on the glasses screen.\nPlease read it slowly."))
        }
        return docs
    }

    private fun telepromptPageText(doc: ScriptDoc, pages: List<List<String>>, pageId: Int): String =
        pages.getOrNull(pageId)?.joinToString("\n") ?: ""

    private fun sendTelepromptFileList(client: BleGattClient) {
        val docs = telepromptScripts()
        val files = docs.map { TelepromptProto.FileInfo(it.id, it.title) }
        scope.launch {
            sendG2(client, G2Sid.UI_TELEPROMPT, TelepromptProto.fileList(nextMagic(), files, TelepromptProto.Mode.MANUAL), true, "TP_FILE_LIST")
            _state.update { st ->
                st.copy(apps = st.apps.copy(teleprompt = st.apps.teleprompt.copy(
                    active = true, status = "File list sent (${files.size})",
                    files = docs.map { it.id to it.title }
                )))
            }
            log("SYS", "TP", "Teleprompt file list sent: ${docs.joinToString { it.title }}")
        }
    }

    private fun telepromptStartSelected(client: BleGattClient, fileId: String) {
        val doc = telepromptScripts().firstOrNull { it.id == fileId } ?: telepromptScripts().first()
        val lines = doc.body.replace("\r\n", "\n").split('\n')
        val pages = lines.chunked(4).ifEmpty { listOf(listOf("")) }
        telepromptPages = pages.map { it.joinToString("\n") }
        telepromptTitle = doc.title
        telepromptFileId = doc.id
        telepromptPage = 0
        telepromptSessionJob?.cancel()
        val setting = TelepromptProto.TelepromptSetting(
            mode = TelepromptProto.Mode.MANUAL, startPageId = 0, startLineId = 0,
            totalPages = pages.size, totalLines = lines.size, displayWidth = 576,
            scrollIntervalMs = 3000, countdownSeconds = 3, displayLines = 4, scrollMode = 0
        )
        telepromptSessionJob = scope.launch {
            sendG2(client, G2Sid.UI_TELEPROMPT, TelepromptProto.start(nextMagic(), setting), true, "TP_START")
            delay(40)
            sendG2(client, G2Sid.UI_TELEPROMPT, TelepromptProto.pageData(
                nextMagic(), TelepromptProto.PageData(0, pages[0].size, telepromptPages[0])
            ), true, "TP_PAGE")
            _state.update { st ->
                st.copy(apps = st.apps.copy(teleprompt = st.apps.teleprompt.copy(
                    active = true, playing = true, status = "Start: ${doc.title} (${pages.size} pages)",
                    title = doc.title, text = doc.body, page = 0, totalPages = pages.size,
                    scrollMode = 0, error = null
                )))
            }
            log("SYS", "TP", "Teleprompt started: ${doc.title} (${pages.size} pages, ${lines.size} lines)")
            while (client === g2Client && client.isReady && state.value.apps.teleprompt.active) {
                delay(2500)
                if (!state.value.apps.teleprompt.active || client !== g2Client || !client.isReady) break
                val curPage = telepromptPage
                sendG2(client, G2Sid.UI_TELEPROMPT, TelepromptProto.heartBeat(
                    nextMagic(), TelepromptProto.HeartBeat(curPage, 0, curPage, 0)
                ), true, "TP_HB")
            }
        }
    }

    private fun handleG2Teleprompt(message: G2Message) {
        val p = TelepromptProto.parse(message.payload)
        val desc = buildString {
            append("Teleprompt cmd=${p.cmdId} magic=${p.magic}")
            p.statusNotify?.let { append(" status(cmd=${it.cmd}, err=${it.errCode})") }
            p.fileListReq.takeIf { it }?.let { append(" fileListReq") }
            p.fileSelect?.let { append(" fileSelect('$it')") }
            p.pageDataReq?.let { append(" pageReq(${it.pageId})") }
            p.scrollSync?.let { append(" scroll(page=${it.pageId}, line=${it.lineId})") }
            p.commErr?.let { append(" commErr=$it") }
            p.modeSwitchReq?.let { append(" modeReq=$it") }
            p.loadDoneStart?.let { append(" loadDone(${it}..${p.loadDoneEnd})") }
            p.endSessionReq.takeIf { it }?.let { append(" endSessionReq") }
        }
        log("RX", "TP", desc, Hex.encode(message.payload))
        _state.update { st ->
            val cur = st.apps.teleprompt
            var next = cur
            p.statusNotify?.let { sn ->
                next = next.copy(
                    active = sn.cmd != TelepromptProto.Ctrl.CLOSE && sn.cmd != 0,
                    playing = sn.cmd == TelepromptProto.Ctrl.START || sn.cmd == TelepromptProto.Ctrl.RESUME || (next.playing && sn.cmd == 0),
                    status = when (sn.cmd) {
                        TelepromptProto.Ctrl.START -> "Started from glasses"
                        TelepromptProto.Ctrl.PAUSE -> "Paused"
                        TelepromptProto.Ctrl.RESUME -> "Resumed"
                        TelepromptProto.Ctrl.CLOSE -> "Ended"
                        else -> "State notification cmd=${sn.cmd}"
                    },
                    error = sn.errCode.takeIf { it != 0 }?.let { "Teleprompt error $it" }
                )
            }
            p.scrollSync?.let { ss ->
                telepromptPage = ss.pageId
                next = next.copy(page = ss.pageId, status = "Scroll sync page=${ss.pageId} line=${ss.lineId}")
            }
            p.fileSelect?.let { id ->
                next = next.copy(status = "File selected: $id", title = telepromptScripts().firstOrNull { it.id == id }?.title ?: id)
            }
            p.loadDoneStart?.let { start ->
                next = next.copy(status = "Page load complete $start..${p.loadDoneEnd ?: start}")
            }
            p.commErr?.let { err ->
                next = next.copy(error = if (err != 0) "Teleprompt error $err" else null)
            }
            p.modeSwitchReq?.let { mode ->
                next = next.copy(scrollMode = mode)
            }
            if (p.endSessionReq) {
                telepromptSessionJob?.cancel()
                next = next.copy(active = false, playing = false, status = "Session close requested")
            }
            st.copy(apps = st.apps.copy(teleprompt = next))
        }
        val client = g2Client ?: return
        if (!client.isReady) return
        when {
            p.fileListReq -> sendTelepromptFileList(client)
            p.fileSelect != null -> telepromptStartSelected(client, p.fileSelect ?: "")
            p.pageDataReq != null -> {
                val pageId = p.pageDataReq?.pageId ?: 0
                val pages = telepromptPages
                if (pages.isNotEmpty()) {
                    val text = pages.getOrNull(pageId) ?: ""
                    scope.launch {
                        sendG2(client, G2Sid.UI_TELEPROMPT, TelepromptProto.pageData(
                            nextMagic(), TelepromptProto.PageData(pageId, text.split('\n').size, text)
                        ), true, "TP_PAGE")
                    }
                }
            }
            p.modeSwitchReq != null -> scope.launch {
                sendG2(client, G2Sid.UI_TELEPROMPT, TelepromptProto.modeSwitchResponse(nextMagic(), 0), true, "TP_MODE_RSP")
            }
        }
    }

    fun g2TelepromptPresent(title: String, text: String) {
        val client = g2ClientOrNull() ?: return
        telepromptCustomTitle = title.ifBlank { "Custom script" }
        telepromptCustomText = text.ifBlank { "No teleprompt content to display." }
        sendTelepromptFileList(client)
        scope.launch {
            delay(120)
            if (client === g2Client && client.isReady) telepromptStartSelected(client, "custom")
        }
    }

    fun g2TelepromptControl(cmd: Int) {
        val client = g2ClientOrNull() ?: return
        when (cmd) {
            TelepromptProto.Ctrl.PAUSE, TelepromptProto.Ctrl.RESUME, TelepromptProto.Ctrl.CLOSE -> {
                scope.launch {
                    val pkg = when (cmd) {
                        TelepromptProto.Ctrl.PAUSE -> TelepromptProto.pause(nextMagic())
                        TelepromptProto.Ctrl.RESUME -> TelepromptProto.resume(nextMagic())
                        else -> TelepromptProto.close(nextMagic())
                    }
                    sendG2(client, G2Sid.UI_TELEPROMPT, pkg, true, "TP_CTRL")
                    _state.update { st ->
                        val cur = st.apps.teleprompt
                        st.copy(apps = st.apps.copy(teleprompt = cur.copy(
                            playing = cmd == TelepromptProto.Ctrl.RESUME,
                            active = cmd != TelepromptProto.Ctrl.CLOSE && cur.active,
                            status = when (cmd) {
                                TelepromptProto.Ctrl.PAUSE -> "Pause sent"
                                TelepromptProto.Ctrl.RESUME -> "Resume sent"
                                else -> "Close sent"
                            }
                        )))
                    }
                    if (cmd == TelepromptProto.Ctrl.CLOSE) {
                        telepromptSessionJob?.cancel()
                        _state.update { st -> st.copy(apps = st.apps.copy(teleprompt = st.apps.teleprompt.copy(active = false, playing = false))) }
                    }
                }
            }
            TelepromptProto.Ctrl.START -> {
                if (telepromptPages.isNotEmpty()) telepromptStartSelected(client, telepromptFileId.ifEmpty { "custom" })
                else sendTelepromptFileList(client)
            }
        }
    }

    fun g2TelepromptRequestFileList() {
        g2ClientOrNull()?.let { sendTelepromptFileList(it) }
    }

    private fun handleG2Transcribe(message: G2Message) {
        val p = TranscribeProto.parse(message.payload)
        log("RX", "TRANS", "Transcribe cmd=${p.cmdId} magic=${p.magic} ctrl=${p.ctrlCmd} result='${p.resultText?.take(40)}' end=${p.endFlag} notify=${p.notify} respErr=${p.respErr}", Hex.encode(message.payload))
        _state.update { st ->
            val cur = st.apps.transcribe
            var next = cur
            p.ctrlCmd?.let { cmd ->
                next = next.copy(
                    active = cmd == TranscribeProto.Ctrl.START || cmd == TranscribeProto.Ctrl.RESUME,
                    status = "Control cmd=$cmd"
                )
            }
            p.resultText?.let { text ->
                next = next.copy(
                    active = p.endFlag == 0,
                    text = if ((p.endFlag ?: 0) != 0) cur.text + text else text,
                    status = if ((p.endFlag ?: 0) != 0) "Dictation complete" else "Receiving dictation"
                )
            }
            p.notify?.let { (cmd, err) ->
                next = next.copy(
                    active = cmd != TranscribeProto.Ctrl.CLOSE && err == 0,
                    status = "Glasses notification cmd=$cmd err=$err"
                )
            }
            p.respErr?.let { err -> next = next.copy(error = err.takeIf { it != 0 }?.let { "Transcribe error $it" }) }
            st.copy(apps = st.apps.copy(transcribe = next))
        }
    }

    fun g2TranscribeStart() {
        val client = g2ClientOrNull() ?: return
        transcribeJob?.cancel()
        val text = MockBackend.transcribeText("Hello. Starting the Even dictation demo. Try recording today's meeting notes.")
        transcribeJob = scope.launch {
            sendG2(client, G2Sid.UI_TRANSCRIBE, TranscribeProto.start(nextMagic()), true, "TR_START")
            _state.update { st -> st.copy(apps = st.apps.copy(transcribe = TranscribeUiState(active = true, paused = false, status = "Dictation started"))) }
            val chunks = text.chunked(14)
            var acc = ""
            var idx = 0
            while (client === g2Client && client.isReady && state.value.apps.transcribe.active) {
                if (state.value.apps.transcribe.paused) {
                    delay(200)
                    continue
                }
                if (idx < chunks.size) {
                    acc += chunks[idx]
                    val final = idx == chunks.lastIndex
                    sendG2(client, G2Sid.UI_TRANSCRIBE, TranscribeProto.result(nextMagic(), acc, final, 0), true, "TR_RESULT")
                    _state.update { st -> st.copy(apps = st.apps.copy(transcribe = st.apps.transcribe.copy(
                        text = acc, status = if (final) "Dictation complete" else "Receiving dictation"
                    ))) }
                    idx++
                } else if (idx == chunks.size) {
                    sendG2(client, G2Sid.UI_TRANSCRIBE, TranscribeProto.heartbeat(nextMagic(), 0), true, "TR_HB")
                    idx++
                } else {
                    sendG2(client, G2Sid.UI_TRANSCRIBE, TranscribeProto.heartbeat(nextMagic(), 0), true, "TR_HB")
                }
                delay(350)
            }
        }
    }

    fun g2TranscribeStop() {
        transcribeJob?.cancel()
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_TRANSCRIBE, TranscribeProto.stop(nextMagic()), true, "TR_STOP")
            _state.update { st -> st.copy(apps = st.apps.copy(transcribe = st.apps.transcribe.copy(active = false, status = "Dictation stopped"))) }
        }
    }

    fun g2TranscribeControl(cmd: Int) {
        val client = g2ClientOrNull() ?: return
        if (cmd == TranscribeProto.Ctrl.CLOSE || cmd == TranscribeProto.Ctrl.STOP) {
            g2TranscribeStop()
            return
        }
        if (cmd == TranscribeProto.Ctrl.START) {
            g2TranscribeStart()
            return
        }
        scope.launch {
            sendG2(client, G2Sid.UI_TRANSCRIBE, TranscribeProto.control(nextMagic(), cmd), true, "TR_CTRL")
            _state.update { st ->
                val cur = st.apps.transcribe
                st.copy(apps = st.apps.copy(transcribe = cur.copy(
                    paused = cmd == TranscribeProto.Ctrl.PAUSE,
                    active = if (cmd == TranscribeProto.Ctrl.RESUME) true else cur.active,
                    status = when (cmd) {
                        TranscribeProto.Ctrl.PAUSE -> "Dictation paused"
                        TranscribeProto.Ctrl.RESUME -> "Dictation resumed"
                        else -> "Control cmd=$cmd"
                    }
                )))
            }
        }
    }

    private fun sendConversatePrepNoteList(client: BleGattClient) {
        val notes = currentNoteSource()
        val list = ConversateProto.PrepNoteList(
            items = notes.map { ConversateProto.PrepNoteItem(it.id.toInt(), it.title) },
            selectId = notes.firstOrNull()?.id?.toInt() ?: 0,
            menuConfig = ConversateProto.MenuConfig(1, 1, "ko", listOf("ko" to "Korean", "en" to "English"))
        )
        scope.launch {
            sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.prepNoteList(nextMagic(), list), true, "CONV_NOTE_LIST")
        }
    }

    private fun handleG2Conversate(message: G2Message) {
        val p = ConversateProto.parse(message.payload)
        val desc = buildString {
            append("Conversate cmd=${p.cmdId} magic=${p.magic}")
            p.ctrlCmd?.let { append(" ctrl=$it") }
            p.statusNotify?.let { append(" status(cmd=${it.first}, err=${it.second})") }
            p.transcribeData?.let { append(" transcribe('${it.text.take(40)}', end=${it.endFlag})") }
            p.tagData?.let { append(" tag(type=${it.tagType}, '${it.tagText.take(20)}')") }
            p.prepNoteListReq.takeIf { it }?.let { append(" prepNoteListReq") }
            p.prepNoteSelect?.let { append(" prepNoteSelect(${it})") }
            p.ifaceReq?.let { append(" ifaceReq(${it})") }
            p.langSwitchKey?.let { append(" langReq=$it") }
            p.endSessionReq.takeIf { it }?.let { append(" endSessionReq") }
            p.commErr?.let { append(" commErr=$it") }
        }
        log("RX", "CONV", desc, Hex.encode(message.payload))
        _state.update { st ->
            val cur = st.apps.conversate
            var next = cur
            p.statusNotify?.let { (cmd, err) ->
                next = next.copy(
                    active = cmd != ConversateProto.Ctrl.CLOSE && err == 0,
                    paused = cmd == ConversateProto.Ctrl.PAUSE,
                    status = "Glasses notification cmd=$cmd err=$err"
                )
            }
            p.transcribeData?.let { td ->
                val turns = if (td.text.isNotBlank()) cur.turns + ConversateTurnUi("Speaker", td.text) else cur.turns
                next = next.copy(
                    active = td.endFlag == 0,
                    turns = turns.takeLast(30),
                    status = if (td.endFlag != 0) "Conversation transcription complete" else "Receiving conversation transcription"
                )
            }
            p.tagData?.let { tag ->
                next = next.copy(tags = (cur.tags + tag.tagText).takeLast(20), status = "Tag: ${tag.tagText}")
            }
            p.ctrlCmd?.let { cmd ->
                next = next.copy(
                    active = cmd != ConversateProto.Ctrl.CLOSE,
                    paused = cmd == ConversateProto.Ctrl.PAUSE,
                    status = "Control cmd=$cmd"
                )
            }
            p.commErr?.let { err -> next = next.copy(error = err.takeIf { it != 0 }?.let { "Conversate error $it" }) }
            if (p.endSessionReq) {
                conversateJob?.cancel()
                next = next.copy(active = false, paused = false, status = "Conversation session ended")
            }
            st.copy(apps = st.apps.copy(conversate = next))
        }
        val client = g2Client ?: return
        if (!client.isReady) return
        when {
            p.prepNoteListReq -> sendConversatePrepNoteList(client)
            p.prepNoteSelect != null -> {
                val sel = p.prepNoteSelect ?: Pair(0, 0)
                val note = currentNoteSource().firstOrNull { it.id == sel.second.toLong() } ?: currentNoteSource().firstOrNull()
                if (note != null && sel.first == 0) {
                    val chunks = note.body.chunked(120).ifEmpty { listOf("") }
                    scope.launch {
                        chunks.forEachIndexed { idx, chunk ->
                            sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.prepNotePacket(nextMagic(), idx, chunk), true, "CONV_PREP_PKT")
                            delay(40)
                        }
                    }
                }
            }
            p.ifaceReq != null -> {
                val req = p.ifaceReq ?: ConversateProto.InterfaceSwitch(1, 1)
                scope.launch {
                    sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.interfaceSwitchResponse(nextMagic(), 0, req.transcribe, req.aiCue), true, "CONV_IFACE_RSP")
                }
            }
            p.langSwitchKey != null -> scope.launch {
                sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.langSwitchResponse(nextMagic(), 0), true, "CONV_LANG_RSP")
            }
            p.ctrlCmd == ConversateProto.Ctrl.START || p.statusNotify?.first == ConversateProto.Ctrl.START ->
                g2ConversateStart()
        }
    }

    fun g2ConversateStart() {
        val client = g2ClientOrNull() ?: return
        conversateJob?.cancel()
        val settings = ConversateProto.Settings(aiCue = 1, transcribe = 1, autoPopEn = 1, useAudio = 1, cueDuration = 5000)
        conversateJob = scope.launch {
            sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.start(nextMagic(), settings), true, "CONV_START")
            _state.update { st -> st.copy(apps = st.apps.copy(conversate = ConversateUiState(active = true, status = "Conversation started", mode = 1))) }
            val sample = listOf(
                "Let's start today's meeting.",
                "The first agenda item is protocol cleanup.",
                "You can use the glasses and ring without Even.",
                "We will finish testing by next week."
            )
            var idx = 0
            while (client === g2Client && client.isReady && state.value.apps.conversate.active) {
                if (state.value.apps.conversate.paused) {
                    sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.heartbeat(nextMagic()), true, "CONV_HB")
                    delay(500)
                    continue
                }
                if (idx < sample.size) {
                    val line = sample[idx]
                    val final = idx == sample.lastIndex
                    sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.transcribeData(nextMagic(), line, final), true, "CONV_TEXT")
                    val tag = ConversateProto.TagData(tagType = idx % 12, tagText = if (idx == 0) "GENERAL" else "KEY", tagId = idx)
                    if (!final) {
                        delay(80)
                        sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.tagData(nextMagic(), tag), true, "CONV_TAG")
                    }
                    _state.update { st ->
                        val cur = st.apps.conversate
                        st.copy(apps = st.apps.copy(conversate = cur.copy(
                            turns = (cur.turns + ConversateTurnUi("Speaker", line)).takeLast(30),
                            tags = (cur.tags + tag.tagText).takeLast(20),
                            status = if (final) "Conversation transcription complete" else "Transcribing conversation",
                            active = !final
                        )))
                    }
                    idx++
                    delay(600)
                } else {
                    sendG2(client, G2Sid.UI_CONVERSATE, ConversateProto.heartbeat(nextMagic()), true, "CONV_HB")
                    delay(3000)
                }
            }
            val summary = MockBackend.conversateSummary(state.value.apps.conversate.turns.map { it.text })
            _state.update { st -> st.copy(apps = st.apps.copy(conversate = st.apps.conversate.copy(summary = summary))) }
        }
    }

    fun g2ConversateControl(cmd: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val pkg = when (cmd) {
                ConversateProto.Ctrl.PAUSE -> ConversateProto.pause(nextMagic())
                ConversateProto.Ctrl.RESUME -> ConversateProto.resume(nextMagic())
                ConversateProto.Ctrl.CLOSE -> ConversateProto.close(nextMagic())
                ConversateProto.Ctrl.CONFIG -> ConversateProto.config(nextMagic(), ConversateProto.Settings())
                else -> return@launch
            }
            sendG2(client, G2Sid.UI_CONVERSATE, pkg, true, "CONV_CTRL")
            _state.update { st ->
                val cur = st.apps.conversate
                if (cmd == ConversateProto.Ctrl.CLOSE) conversateJob?.cancel()
                st.copy(apps = st.apps.copy(conversate = cur.copy(
                    active = cmd != ConversateProto.Ctrl.CLOSE && cur.active,
                    paused = cmd == ConversateProto.Ctrl.PAUSE,
                    status = when (cmd) {
                        ConversateProto.Ctrl.PAUSE -> "Pause"
                        ConversateProto.Ctrl.RESUME -> "Resume"
                        ConversateProto.Ctrl.CLOSE -> "Close"
                        else -> "Send settings"
                    }
                )))
            }
        }
    }

    private fun handleG2Navigation(message: G2Message) {
        val cmd = G2Package.commandId(message.payload)
        val magic = G2Package.magic(message.payload)
        val r = ProtoReader(message.payload)
        val status = r.message(12)?.int(1)
        val err = r.message(3)?.int(1)
        log("RX", "NAV", "Navigation cmd=$cmd magic=$magic status=$status err=$err", Hex.encode(message.payload))
        _state.update { st ->
            val cur = st.apps.navigation
            st.copy(apps = st.apps.copy(navigation = cur.copy(
                status = when {
                    status != null -> "Transport mode switch response status=$status"
                    err != null -> "Navigation error $err"
                    else -> "Navigation message cmd=$cmd"
                },
                error = err?.takeIf { it != 0 }?.let { "Navigation error $it" }
            )))
        }
    }

    private fun startNavigationSession(client: BleGattClient, destination: String, instruction: String, transportMode: Int) {
        navigationJob?.cancel()
        navigationJob = scope.launch {
            val magic = nextMagic()
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.start(magic), true, "NAV_START")
            delay(40)
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.favoriteList(nextMagic(), listOf(
                NavigationProto.Location(destination, 1),
                NavigationProto.Location("Home", 2),
                NavigationProto.Location("Office", 3)
            )), true, "NAV_FAV")
            delay(40)
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.selectIndex(nextMagic(), destination, 0, transportMode), true, "NAV_SELECT")
            _state.update { st -> st.copy(apps = st.apps.copy(navigation = NavigationUiState(
                active = true, status = "Navigation started", destination = destination,
                instruction = instruction, distance = "120m", transportMode = transportMode, compass = 45
            ))) }
            var tick = 0
            while (client === g2Client && client.isReady && state.value.apps.navigation.active) {
                delay(2000)
                if (!state.value.apps.navigation.active || client !== g2Client || !client.isReady) break
                tick++
                val remain = (maxOf(0, 120 - tick * 20)).toString() + "m"
                val info = NavigationProto.BasicInfo(
                    directionSignIndex = when (tick % 3) { 0 -> 1; 1 -> 2; else -> 3 },
                    distance = "20m", roadName = "${destination} direction", spendTime = "2 min",
                    remainDistance = remain, etaTime = "12:30", speed = "1.2m/s", method = transportMode
                )
                sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.basicInfo(nextMagic(), info, basicInfoIndex = tick), true, "NAV_INFO")
                sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.heartbeat(nextMagic()), true, "NAV_HB")
                sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.compassMsg(nextMagic(), (tick * 15) % 360), true, "NAV_COMPASS")
                _state.update { st -> st.copy(apps = st.apps.copy(navigation = st.apps.navigation.copy(
                    distance = remain, compass = (tick * 15) % 360, status = "Navigating · remaining distance $remain"
                ))) }
                if (tick >= 6) {
                    sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.arrive(nextMagic()), true, "NAV_ARRIVE")
                    _state.update { st -> st.copy(apps = st.apps.copy(navigation = st.apps.navigation.copy(
                        active = false, status = "Arrived at destination", distance = "0m"
                    ))) }
                    break
                }
            }
        }
    }

    fun g2NavigationStart(destination: String, instruction: String = "Go straight, then turn right", transportMode: Int = 1) {
        val client = g2ClientOrNull() ?: return
        val dest = destination.ifBlank { "Seoul Station" }
        startNavigationSession(client, dest, instruction.ifBlank { "Go straight, then turn right" }, transportMode)
    }
    fun g2NavigationStop() {
        navigationJob?.cancel()
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.stop(nextMagic()), true, "NAV_STOP")
            _state.update { st -> st.copy(apps = st.apps.copy(navigation = st.apps.navigation.copy(active = false, status = "Navigation ended"))) }
        }
    }
    fun g2NavigationArrive() {
        navigationJob?.cancel()
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.arrive(nextMagic()), true, "NAV_ARRIVE")
            _state.update { st -> st.copy(apps = st.apps.copy(navigation = st.apps.navigation.copy(
                active = false, status = "Arrived at destination", distance = "0m"
            ))) }
        }
    }

    fun g2NavigationRecalc() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.recalc(nextMagic()), true, "NAV_RECALC")
            _state.update { st -> st.copy(apps = st.apps.copy(navigation = st.apps.navigation.copy(status = "Route recalculated sent"))) }
        }
    }
    fun g2NavigationSwitchTransport(method: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_NAVIGATION, NavigationProto.switchTransport(nextMagic(), method), true, "NAV_TRANSPORT")
            _state.update { st -> st.copy(apps = st.apps.copy(navigation = st.apps.navigation.copy(transportMode = method, status = "Transport mode switch: $method"))) }
        }
    }

    private fun terminalDemoAgents(): List<TerminalProto.Agent> = listOf(
        TerminalProto.Agent(1, "Even AI Demo"),
        TerminalProto.Agent(2, "G2 Assistant")
    )

    private fun sendTerminalOpen(client: BleGattClient) {
        val sessions = state.value.apps.terminal.sessionId?.toIntOrNull()?.let { sid ->
            listOf(TerminalProto.SessionItem(sid, "Demo session", 1, TerminalProto.SessionState.IDLE))
        } ?: emptyList()
        val ctx = TerminalProto.OpenContext(terminalDemoAgents(), sessions.firstOrNull()?.sessionId ?: 0, sessions)
        scope.launch {
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.open(nextMagic(), ctx), true, "TERM_OPEN")
            _state.update { st -> st.copy(apps = st.apps.copy(terminal = st.apps.terminal.copy(
                open = true, status = "Terminal open", agents = terminalDemoAgents().map { it.displayName }
            ))) }
        }
    }

    private fun terminalStreamDemoAnswer(client: BleGattClient, sessionId: Int, prompt: String) {
        terminalJob?.cancel()
        terminalJob = scope.launch {
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionState(nextMagic(), sessionId, TerminalProto.SessionState.RUNNING), true, "TERM_STATE")
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.thinkingWord(nextMagic(), sessionId, "Thinking..."), true, "TERM_THINK")
            val answer = MockBackend.aiAnswer(prompt)
            val chunks = answer.chunked(40)
            var acc = ""
            chunks.forEachIndexed { idx, chunk ->
                acc += chunk
                val contentId = idx + 1
                sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.contentUpsert(nextMagic(), sessionId, contentId, 1, acc), true, "TERM_CONTENT")
                _state.update { st ->
                    val cur = st.apps.terminal
                    val lines = (cur.lines + TerminalLineUi("assistant", acc, timeFormat.format(Date()))).takeLast(30)
                    st.copy(apps = st.apps.copy(terminal = cur.copy(open = true, sessionId = sessionId.toString(), status = "Streaming response", lines = lines)))
                }
                delay(180)
            }
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.contentSync(nextMagic(), sessionId, 2), true, "TERM_SYNC")
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionState(nextMagic(), sessionId, TerminalProto.SessionState.DONE), true, "TERM_STATE")
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionListUpdate(nextMagic(), TerminalProto.SessionList(
                sessionId, listOf(TerminalProto.SessionItem(sessionId, prompt.take(30), 1, TerminalProto.SessionState.DONE))
            )), true, "TERM_LIST")
            _state.update { st -> st.copy(apps = st.apps.copy(terminal = st.apps.terminal.copy(status = "Response complete"))) }
        }
    }

    private fun handleG2Terminal(message: G2Message) {
        val p = TerminalProto.parse(message.payload)
        val desc = buildString {
            append("Terminal cmd=${p.cmdId} magic=${p.magic}")
            p.startRequest.takeIf { it }?.let { append(" START_REQUEST") }
            p.voiceCmd?.let { append(" voice=$it") }
            p.queryReply?.let { append(" queryReply=${it}") }
            p.agentInterrupt?.let { append(" interrupt=$it") }
            p.switchReq?.let { append(" switchReq=${it}") }
            p.newSessionReq?.let { append(" newSessionReq=$it") }
            p.exitNotify.takeIf { it }?.let { append(" exitNotify") }
            p.asrText?.let { append(" asr='${it.take(30)}'") }
            p.commErr?.let { append(" commErr=$it") }
        }
        log("RX", "TERM", desc, Hex.encode(message.payload))
        val newSessionId: Int? = p.newSessionReq?.let { ++terminalSeq }
        _state.update { st ->
            val cur = st.apps.terminal
            var next = cur
            if (p.startRequest) next = next.copy(open = true, status = "Glasses start request")
            p.voiceCmd?.let { v ->
                next = next.copy(status = "Voice command $v", query = when (v) { 1 -> "Voice input start"; 2 -> "Voice input stop"; 4 -> "Confirm"; 5 -> "Cancel"; else -> cur.query })
            }
            if (newSessionId != null) {
                next = next.copy(open = true, sessionId = newSessionId.toString(), status = "New session start agent=${p.newSessionReq}", lines = emptyList())
            }
            p.sessionChange?.let { sid ->
                terminalCurrentSession = sid
                next = next.copy(sessionId = sid.toString(), status = "Session changed $sid")
            }
            p.queryReply?.let { q ->
                next = next.copy(status = "Question response query=${q.first} option=${q.second}")
            }
            p.agentInterrupt?.let { next = next.copy(status = "Agent interrupt request session=$it") }
            p.exitNotify.let { if (it) {
                terminalJob?.cancel()
                next = next.copy(open = false, status = "Terminal closed")
            } }
            p.commErr?.let { err -> next = next.copy(error = err.takeIf { it != 0 }?.let { "Terminal error $it" }) }
            st.copy(apps = st.apps.copy(terminal = next))
        }
        if (newSessionId != null) terminalCurrentSession = newSessionId
        val client = g2Client ?: return
        if (!client.isReady) return
        when {
            p.startRequest -> sendTerminalOpen(client)
            p.newSessionReq != null -> {
                val sid = newSessionId ?: ++terminalSeq
                val agentId = p.newSessionReq ?: 1
                scope.launch {
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.commResp(nextMagic(), 0), true, "TERM_ACK")
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.newSessionStart(nextMagic(), agentId), true, "TERM_NEW")
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.operationResult(nextMagic(), TerminalProto.Cmd.NEW_SESSION_RESULT, 0), true, "TERM_NEW_RES")
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionChange(nextMagic(), sid), true, "TERM_SESSION")
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionListUpdate(nextMagic(), TerminalProto.SessionList(
                        sid, listOf(TerminalProto.SessionItem(sid, "New session", agentId, TerminalProto.SessionState.RUNNING))
                    )), true, "TERM_LIST")
                    terminalStreamDemoAnswer(client, sid, "What is on my schedule today?")
                }
            }
            p.switchReq != null -> {
                val (sid, _) = p.switchReq ?: Pair(0, false)
                scope.launch {
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionChange(nextMagic(), sid), true, "TERM_SWITCH")
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.operationResult(nextMagic(), TerminalProto.Cmd.SESSION_SWITCH_RESULT, 0), true, "TERM_SWITCH_RES")
                }
            }
            p.queryReply != null -> scope.launch {
                sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.commResp(nextMagic(), 0), true, "TERM_ACK")
            }
            p.agentInterrupt != null -> {
                terminalJob?.cancel()
                val sid = p.agentInterrupt ?: terminalCurrentSession
                scope.launch {
                    sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionState(nextMagic(), sid, TerminalProto.SessionState.IDLE), true, "TERM_STATE")
                }
            }
            p.voiceCmd == 2 -> terminalStreamDemoAnswer(client, terminalCurrentSession.takeIf { it != 0 } ?: ++terminalSeq, "Voice input question")
            p.exitNotify -> {
                terminalJob?.cancel()
            }
        }
    }

    fun g2TerminalOpenDemo() {
        val client = g2ClientOrNull() ?: return
        sendTerminalOpen(client)
    }

    fun g2TerminalAsk(prompt: String) {
        val client = g2ClientOrNull() ?: return
        val text = prompt.trim().ifEmpty { "What is on my schedule today?" }
        val sid = terminalCurrentSession.takeIf { it != 0 } ?: (++terminalSeq).also { terminalCurrentSession = it }
        _state.update { st ->
            val cur = st.apps.terminal
            st.copy(apps = st.apps.copy(terminal = cur.copy(
                open = true, sessionId = sid.toString(), query = text, status = "Question sent",
                lines = (cur.lines + TerminalLineUi("user", text, timeFormat.format(Date()))).takeLast(30)
            )))
        }
        scope.launch {
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.sessionState(nextMagic(), sid, TerminalProto.SessionState.RUNNING), true, "TERM_STATE")
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.asrResult(nextMagic(), text, true, true), true, "TERM_ASR")
            terminalStreamDemoAnswer(client, sid, text)
        }
    }

    fun g2TerminalClose() {
        terminalJob?.cancel()
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_TERMINAL, TerminalProto.close(nextMagic(), 0), true, "TERM_CLOSE")
            _state.update { st -> st.copy(apps = st.apps.copy(terminal = st.apps.terminal.copy(open = false, status = "Terminal closed"))) }
        }
    }

    private fun handleG2Onboarding(message: G2Message) {
        val p = OnboardingProto.parse(message.payload)
        log("RX", "ONB", "Onboarding cmd=${p.cmdId} magic=${p.magic} process=${p.processId} sub=${p.subProcessId} event=${p.event} param=${p.eventParam} err=${p.errCode}", Hex.encode(message.payload))
        _state.update { st ->
            st.copy(apps = st.apps.copy(onboarding = OnboardingUiState(
                processId = p.processId ?: st.apps.onboarding.processId,
                subProcessId = p.subProcessId ?: st.apps.onboarding.subProcessId,
                event = p.event ?: st.apps.onboarding.event,
                eventParam = p.eventParam ?: st.apps.onboarding.eventParam,
                status = when {
                    p.event != null -> "Event ${p.event} param=${p.eventParam ?: 0}"
                    p.processId != null -> "Process ${p.processId}"
                    else -> st.apps.onboarding.status
                }
            )))
        }
    }

    fun g2SendOnboarding(processId: Int, subProcessId: Int? = null) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_ONBOARDING, OnboardingProto.config(nextMagic(), processId, subProcessId), true, "ONB_CFG")
            _state.update { st -> st.copy(apps = st.apps.copy(onboarding = OnboardingUiState(
                processId = processId, subProcessId = subProcessId, status = "Onboarding process $processId sent"
            ))) }
        }
    }

    private fun handleG2Logger(message: G2Message) {
        val p = LoggerProto.parse(message.payload)
        log("RX", "LOG", "Logger cmd=${p.cmdId} magic=${p.magic} transEn=${p.bleTransEn} level=${p.level} log='${p.logStr?.take(60)}' files=${p.requestNames}", Hex.encode(message.payload))
    }

    private fun handleG2Tracepoint(message: G2Message) {
        val p = TracepointProto.parse(message.payload)
        log("RX", "TPNT", "Tracepoint cmd=${p.cmdId} magic=${p.magic} files=${p.requestNames} del=${p.deleteName} result=${p.result}", Hex.encode(message.payload))
    }

    private fun completeDashboardExtWaiter(p: DashboardExtProto.DashboardExtPacket) {
        val waiter = dashboardExtWaiter
        val pred = dashboardExtWaiterPredicate
        if (waiter != null && pred != null && pred(p)) {
            dashboardExtWaiter = null
            dashboardExtWaiterPredicate = null
            if (!waiter.isCompleted) waiter.complete(p)
            return
        }
        // Buffer packets that arrive before the next phase waiter is armed.
        dashboardExtBuffered.addLast(p)
        while (dashboardExtBuffered.size > 64) dashboardExtBuffered.removeFirst()
    }

    private suspend fun awaitDashboardExt(
        timeoutMs: Long, predicate: (DashboardExtProto.DashboardExtPacket) -> Boolean
    ): DashboardExtProto.DashboardExtPacket? {
        val buffered = dashboardExtBuffered.firstOrNull(predicate)
        if (buffered != null) {
            dashboardExtBuffered.remove(buffered)
            return buffered
        }
        val d = CompletableDeferred<DashboardExtProto.DashboardExtPacket>()
        dashboardExtWaiter = d
        dashboardExtWaiterPredicate = predicate
        return try {
            withTimeoutOrNull(timeoutMs) { d.await() }
        } finally {
            if (dashboardExtWaiter === d) {
                dashboardExtWaiter = null
                dashboardExtWaiterPredicate = null
            }
        }
    }

    private fun handleG2DashboardExt(message: G2Message) {
        val p = DashboardExtProto.parse(message.payload)
        val detail = buildString {
            append("DashboardExt cmd=${p.cmdId} magic=${p.magic}")
            p.reqPbInfoCmd?.let { append(" reqPbInfo(cmd=$it)") }
            p.pbInfo?.let { append(" pbInfo(exists=${it.exists}, version='${it.version}', hash='${it.hash}')") }
            p.reqUpgradeCmd?.let { append(" reqUpgrade(cmd=$it)") }
            p.upgradeStatus?.let { append(" upgradeStatus=$it") }
            p.transmitStartCmd?.let { append(" transmitStart(cmd=$it)") }
            p.sendFile?.let { append(" sendFile(sid=${it.sessionId}, size=${it.totalSize}, frag=${it.fragmentIndex})") }
            p.resFile?.let { append(" resPbFile(sid=${it.sessionId}, total=${it.totalSize}, frag=${it.fragmentIndex}, packet=${it.fragmentPacketSize}, status=${it.osStatus})") }
            p.updateNotify?.let { append(" updateNotify(cmd=$it)") }
            p.widgetCtx?.let { append(" widgetCtx(sub=${it.subCmd}, status=${it.status}, pos=${it.widgetPositionIndex}, userExt=${it.userExtIndex}, mapSid=${it.mapSessionId}, mapFrag=${it.mapFragmentIndex})") }
            p.widgetCtxUpdate?.let { append(" widgetCtxUpdate(texts=${it.textItems}, imgPos=${it.imageWidgetPosition}, userExt=${it.imageUserExtIndex}, mapSize=${it.imageMapSize}, raw=${it.imageRawDataSize}B, mapSid=${it.imageSessionId}, mapFrag=${it.imageFragmentIndex}, setupPos=${it.setupWidgetPosition}, setupStatus=${it.setupStatus}, setupVer='${it.setupVersion ?: ""}')") }
        }
        log("RX", "DEXT", detail, Hex.encode(message.payload))
        when (p.cmdId) {
            DashboardExtLayout.CMD_RESPONSE_INFO -> {
                p.pbInfo?.let { info ->
                    _state.update { st ->
                        st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                            extInfoStatus = "File info received",
                            extFileExists = info.exists != 0,
                            extVersion = info.version,
                            extHash = info.hash,
                            status = "DashboardExt file info received",
                            lastSync = timeFormat.format(Date())
                        )))
                    }
                    log("SYS", "DEXT", "File info: exists=${info.exists != 0} version='${info.version}' hash='${info.hash}'")
                }
                if (p.pbInfo == null) {
                    _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(extInfoStatus = "No ResPbInfoMsg in response"))) }
                }
            }
            DashboardExtLayout.CMD_RESPONSE_UPGRADE -> {
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    extUploadStatus = "Upgrade response status=${p.upgradeStatus ?: 0}"
                ))) }
            }
            DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START -> {
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    extUploadStatus = "Transmit start notification received (cmd=${p.transmitStartCmd ?: 0})"
                ))) }
            }
            DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA -> {
                p.resFile?.let { f ->
                    log("SYS", "DEXT", "Fragment response: session=${f.sessionId} frag=${f.fragmentIndex} size=${f.totalSize} osStatus=${f.osStatus}")
                }
            }
            DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS -> {
                val code = p.updateNotify ?: 0
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    extUploadStatus = if (code == 0) "Update success notification received" else "Update failure notification cmd=$code"
                ))) }
            }
            DashboardExtLayout.CMD_WIDGET_CTX_RESPONSE -> p.widgetCtx?.let { w ->
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    extUploadStatus = "Widget context response sub=${w.subCmd} status=${w.status} pos=${w.widgetPositionIndex} userExt=${w.userExtIndex}"
                ))) }
            }
            DashboardExtLayout.CMD_WIDGET_CTX_UPDATE -> p.widgetCtxUpdate?.let { u ->
                if (u.imageRawDataSize > 0) {
                    val client = g2Client
                    if (client != null) {
                        scope.launch {
                            sendG2(client, G2Sid.SERVICE_MODULE_DASHBOARD_EXT, DashboardExtProto.widgetCtxResponse(
                                nextMagic(), subCmd = 2,
                                widgetPositionIndex = u.imageWidgetPosition ?: 0,
                                userExtIndex = u.imageUserExtIndex ?: 0,
                                mapSessionId = u.imageSessionId ?: 0,
                                mapFragmentIndex = u.imageFragmentIndex ?: 0
                            ), true, "DEXT_WIDGET_IMG_ACK")
                        }
                    }
                }
            }
        }
        completeDashboardExtWaiter(p)
    }

    fun g2RequestDashboardExtInfo() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val ok = sendG2(client, G2Sid.SERVICE_MODULE_DASHBOARD_EXT, DashboardExtProto.requestPbInfo(nextMagic()), true, "DEXT_INFO")
            _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                extInfoStatus = if (ok) "APP_REQUEST_PB_FILE_INFO sent (cmd 0)" else "Request send failed"
            ))) }
            log("SYS", "DEXT", if (ok) "DashboardExt PB file info request sent (cmd=0, field3 AppRequestPbFileInfo)" else "PB file info request failed")
        }
    }

    // ---- DashboardExt layout editing + upload ----

    private fun dashboardExtLayoutFile(): DashboardExtLayout.LayoutFile {
        val d = state.value.apps.dashboard
        val widgets = d.extWidgets.distinct()
        val userExt = if (DashboardExtLayout.WIDGET_USER_EXT in widgets) listOf(
            DashboardExtLayout.UserExtWidget(
                name = d.extUserExtName.ifBlank { "Custom widget" },
                widgetPositionIndex = d.extUserExtIndex,
                userExtIndex = 0,
                containerType = 0,
                mini = d.extMini,
                layoutX = d.extLayoutX,
                layoutY = d.extLayoutY,
                layoutHeight = d.extLayoutHeight,
                layoutLength = d.extLayoutLength
            )
        ) else emptyList()
        return DashboardExtLayout.LayoutFile(
            pbFileVersion = "1.0.0",
            pos = d.extPos,
            widgetSeq = widgets,
            watchfaceLayout = DashboardExtLayout.WatchfaceLayout(),
            userExtCfg = userExt
        )
    }

    fun g2DashboardExtSetPos(pos: Int) {
        _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(extPos = pos.coerceIn(0, 2)))) }
    }

    fun g2DashboardExtToggleWidget(seq: Int) {
        _state.update { st ->
            val cur = st.apps.dashboard.extWidgets
            val next = if (seq in cur) cur.filterNot { it == seq } else cur + seq
            st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(extWidgets = next)))
        }
    }

    fun g2DashboardExtMoveWidget(seq: Int, forward: Boolean) {
        _state.update { st ->
            val cur = st.apps.dashboard.extWidgets.toMutableList()
            val i = cur.indexOf(seq)
            if (i < 0) return@update st
            val j = if (forward) i - 1 else i + 1
            if (j in cur.indices) {
                val tmp = cur[i]; cur[i] = cur[j]; cur[j] = tmp
            }
            st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(extWidgets = cur.toList())))
        }
    }

    fun g2DashboardExtSetUserExt(
        name: String, positionIndex: Int, mini: Boolean,
        layoutX: Int, layoutY: Int, layoutHeight: Int, layoutLength: Int
    ) {
        _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
            extUserExtName = name,
            extUserExtIndex = positionIndex.coerceAtLeast(0),
            extMini = mini,
            extLayoutX = layoutX,
            extLayoutY = layoutY,
            extLayoutHeight = layoutHeight.coerceAtLeast(0),
            extLayoutLength = layoutLength.coerceAtLeast(0)
        ))) }
    }

    fun g2PreviewDashboardExtLayout() {
        val file = dashboardExtLayoutFile()
        val bytes = DashboardExtLayout.encode(file)
        val parsed = DashboardExtLayout.parse(bytes)
        val frags = DashboardExtLayout.fragments(bytes).size
        _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
            extVersion = parsed.version,
            extHash = parsed.hash,
            extLastFileSize = bytes.size,
            extFragments = frags,
            extUploadStatus = "Layout file created: ${bytes.size}B / ${frags} fragments (pos=${parsed.pos}, widgets=${parsed.widgetSeq.joinToString(",") { DashboardExtLayout.widgetName(it) }})"
        ))) }
        log("SYS", "DEXT", "DashboardExtLayoutConfigureFile created: ${bytes.size}B sha256=${parsed.hash.take(16)}… " +
            "pos=${parsed.pos} count=${parsed.widgetCount} seq=${parsed.widgetSeq} userExt=${parsed.userExtNames} fragments=$frags (4094B)")
        log("SYS", "DEXT", "layout pb hex=${Hex.encode(bytes.copyOfRange(0, minOf(bytes.size, 64)))}…")
    }

    fun g2UploadDashboardExtLayout() {
        val client = g2ClientOrNull() ?: return
        val file = dashboardExtLayoutFile()
        val bytes = DashboardExtLayout.encode(file)
        val parsed = DashboardExtLayout.parse(bytes)
        val fragments = DashboardExtLayout.fragments(bytes)
        val sessionId = ((System.currentTimeMillis() ushr 4) and 0x7F).toInt().coerceAtLeast(1)
        _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
            extVersion = parsed.version, extHash = parsed.hash,
            extLastFileSize = bytes.size, extFragments = fragments.size, extSessionId = sessionId,
            extUploadProgress = 0, extUploadStatus = "Preparing upgrade request (${bytes.size}B / ${fragments.size} fragments)"
        ))) }
        dashboardExtUploadJob?.cancel()
        dashboardExtUploadJob = scope.launch {
            try {
                log("SYS", "DEXT", "Layout upload start: ${bytes.size}B, ${fragments.size} fragments (4094B), session=$sessionId, version=${parsed.version}, hash=${parsed.hash.take(16)}…")
                if (!sendG2(client, G2Sid.SERVICE_MODULE_DASHBOARD_EXT, DashboardExtProto.requestUpgrade(nextMagic()), true, "DEXT_UPGRADE_REQ")) {
                    throw IllegalStateException("APP_REQUEST_UPGRADE_PB_FILE send failed")
                }
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(extUploadStatus = "APP_REQUEST_UPGRADE_PB_FILE sent (cmd 2)"))) }
                val upgrade = awaitDashboardExt(4000) { it.cmdId == DashboardExtLayout.CMD_RESPONSE_UPGRADE }
                    ?: throw IllegalStateException("No OS_RESPONSE_UPGRADE_CMD response (4s timeout)")
                val upgradeStatus = upgrade.upgradeStatus ?: 0
                if (upgradeStatus != 0) throw IllegalStateException("Upgrade request rejected (status=$upgradeStatus)")
                log("SYS", "DEXT", "OS_RESPONSE_UPGRADE_CMD status=$upgradeStatus")
                val start = awaitDashboardExt(4000) { it.cmdId == DashboardExtLayout.CMD_NOTIFY_TRANSMIT_START }
                if (start == null) throw IllegalStateException("OS_NOTIFY_PB_FILE_TRANSMIT_START timeout")
                log("SYS", "DEXT", "OS_NOTIFY_PB_FILE_TRANSMIT_START received → starting data transfer")
                for ((idx, frag) in fragments.withIndex()) {
                    var acked = false
                    var lastStatus = -1
                    for (attempt in 1..3) {
                        if (!sendG2(client, G2Sid.SERVICE_MODULE_DASHBOARD_EXT,
                                DashboardExtProto.sendPbFileData(nextMagic(), sessionId, bytes.size, idx, DashboardExtLayout.FRAGMENT_DATA_SIZE, frag),
                                true, "DEXT_DATA_F$idx")) {
                            log("SYS", "DEXT", "Fragment #$idx send failed (attempt $attempt)")
                            continue
                        }
                        val ack = awaitDashboardExt(4000) { p ->
                            p.cmdId == DashboardExtLayout.CMD_RESPONSE_PB_FILE_DATA && p.resFile?.sessionId == sessionId && p.resFile?.fragmentIndex == idx
                        }
                        if (ack != null) {
                            lastStatus = ack.resFile?.osStatus ?: 0
                            if (lastStatus == 0) { acked = true; break }
                        }
                    }
                    if (!acked) throw IllegalStateException("Fragment #$idx ACK failed (osStatus=$lastStatus)")
                    val progress = (((idx + 1) * 100) / fragments.size).coerceIn(0, 100)
                    _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                        extUploadProgress = progress,
                        extUploadStatus = "Fragment ${idx + 1}/${fragments.size} sent"
                    ))) }
                    log("SYS", "DEXT", "Fragment ${idx + 1}/${fragments.size} (${frag.size}B, index=$idx) ACK ok → $progress%")
                }
                val update = awaitDashboardExt(6000) { it.cmdId == DashboardExtLayout.CMD_NOTIFY_UPDATE_SUCCESS }
                if (update == null) throw IllegalStateException("OS_NOITFY_PB_FILE_UPDATE_SUCCESS timeout")
                val code = update.updateNotify ?: 0
                if (code != 0) throw IllegalStateException("OS reported update failure (cmd=$code)")
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    extUploadProgress = 100,
                    extUploadStatus = "Complete: layout applied (version=${parsed.version}, ${bytes.size}B)",
                    extFileExists = true,
                    status = "DashboardExt layout upload complete",
                    lastSync = timeFormat.format(Date())
                ))) }
                log("SYS", "DEXT", "DashboardExt layout upload succeeded: ${bytes.size}B, ${fragments.size} fragments, pos=${parsed.pos}, widgets=${parsed.widgetSeq}")
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                val msg = e.message ?: "Unknown error"
                _state.update { st -> st.copy(apps = st.apps.copy(dashboard = st.apps.dashboard.copy(
                    extUploadStatus = "Upload failed: $msg",
                    error = msg
                ))) }
                log("SYS", "DEXT", "Layout upload failed: $msg")
            }
        }
    }

    // ---------------- EvenHub image / IMU / native menu ----------------


    // ---------------- Note / Quicklist / Translate / AudioReport / ModuleConfig / Health public actions ----------------

    fun g2NoteSimulateListRequest(dir: Int = NoteProto.BatchDir.INIT) {
        val client = g2ClientOrNull() ?: return
        _state.update { st -> st.copy(apps = st.apps.copy(note = st.apps.note.copy(active = true, status = "Simulated note list request"))) }
        sendNoteListResponse(client, NoteProto.NoteListRequest(dir, null, 1))
    }

    fun g2NoteSimulateDetailRequest(noteId: Long) {
        val client = g2ClientOrNull() ?: return
        sendNoteDetailMeta(client, NoteProto.NoteDetailRequest(noteIdBytes(noteId), 2))
    }

    fun g2NoteSimulatePageRequest(noteId: Long, pageId: Int) {
        val client = g2ClientOrNull() ?: return
        sendNotePage(client, NoteProto.NotePageRequest(noteIdBytes(noteId), pageId, 3))
    }

    fun g2NoteSimulateDraftSave(draftText: String) {
        val client = g2ClientOrNull() ?: return
        val body = draftText.trim()
        if (body.isEmpty()) return
        val newId = (state.value.notes.maxOfOrNull { it.id } ?: 0L) + 1L
        val saved = MockNote(newId, "Memo $newId", body)
        _state.update { st ->
            st.copy(notes = st.notes + saved, apps = st.apps.copy(note = st.apps.note.copy(
                status = "Note saved: ${saved.title}", draft = body, selectedNoteId = Hex.encode(noteIdBytes(newId))
            )))
        }
        scope.launch {
            sendG2(client, G2Sid.UI_NOTE, NoteProto.commResp(nextMagic(), NoteProto.OsCmd.DRAFT_CONTROL, 0), true, "NOTE_ACK")
            if (state.value.apps.note.active) {
                val items = currentNoteSource().map { note ->
                    NoteProto.NoteItem(noteIdBytes(note.id), "", false, note.title, note.body.take(80))
                }
                sendG2(client, G2Sid.UI_NOTE, NoteProto.listItem(
                    nextMagic(), 1, NoteProto.UpdateType.MODIFY, NoteProto.BatchDir.INIT,
                    NoteProto.BatchStatus.OK, items, requestId = 0
                ), true, "NOTE_LIST_MOD")
            }
        }
    }

    fun g2NoteClose() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_NOTE, NoteProto.close(nextMagic()), true, "NOTE_CLOSE")
            _state.update { st -> st.copy(apps = st.apps.copy(note = st.apps.note.copy(active = false, status = "Note closed"))) }
        }
    }

    fun g2NoteRefresh() {
        val client = g2ClientOrNull() ?: return
        scope.launch { sendG2(client, G2Sid.UI_NOTE, NoteProto.refresh(nextMagic()), true, "NOTE_REFRESH") }
    }

    fun g2QuicklistSync() {
        val client = g2ClientOrNull() ?: return
        sendQuicklistFullSync(client)
    }

    fun g2QuicklistToggle(uid: Int) {
        val client = g2ClientOrNull() ?: return
        var item: MockQuickItem? = null
        var idx = -1
        _state.update { st ->
            val foundIdx = st.quicklist.indexOfFirst { it.id == (uid.toLong() and 0xFFFFFFFFL) }
            if (foundIdx >= 0) {
                val updated = st.quicklist.mapIndexed { i, it ->
                    if (i == foundIdx) it.copy(done = !it.done) else it
                }
                item = updated[foundIdx]
                idx = foundIdx
                st.copy(quicklist = updated)
            } else st
        }
        val updatedItem = item ?: return
        scope.launch {
            sendG2(client, G2Sid.UI_QUICKLIST, QuicklistProto.item(nextMagic(), quicklistItemFromMock(updatedItem, idx)), true, "QUICK_ITEM")
            delay(30)
            sendG2(client, G2Sid.UI_QUICKLIST, QuicklistProto.commResp(nextMagic(), QuicklistProto.Cmd.EVENT, 0), true, "QUICK_ACK")
            _state.update { st -> st.copy(apps = st.apps.copy(quicklist = st.apps.quicklist.copy(
                active = true, status = "Item toggle response sent: uid=$uid done=${updatedItem.done}"
            ))) }
        }
    }

    fun g2QuicklistAdd(text: String, done: Boolean = false) {
        val t = text.trim()
        if (t.isEmpty()) return
        val client = g2ClientOrNull() ?: return
        val newId = (state.value.quicklist.maxOfOrNull { it.id } ?: 0L) + 1L
        val newItem = MockQuickItem(newId, t, done)
        _state.update { st ->
            st.copy(quicklist = st.quicklist + newItem, apps = st.apps.copy(quicklist = st.apps.quicklist.copy(
                active = true, status = "Item added: $t"
            )))
        }
        scope.launch {
            sendG2(client, G2Sid.UI_QUICKLIST, QuicklistProto.multItems(
                nextMagic(), QuicklistProto.DataType.ADD, listOf(quicklistItemFromMock(newItem, 0))
            ), true, "QUICK_ADD")
        }
    }

    fun g2PushHealthSnapshot() {
        val client = g2ClientOrNull() ?: return
        sendHealthDemoSnapshot(client)
    }

    fun g2RequestSyncInfo() {
        val client = g2ClientOrNull() ?: return
        scope.launch { sendG2(client, G2Sid.SERVICE_SYNC_INFO, SyncInfoProto.request(nextMagic()), true, "SYNC_REQ") }
    }

    fun g2SetLanguageIndex(index: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.SERVICE_MODULE_CONFIGURE, ModuleConfigProto.systemGeneralSetting(nextMagic(), index), true, "MOD_LANG")
            _state.update { st -> st.copy(apps = st.apps.copy(syncInfo = st.apps.syncInfo.copy(languageIndex = index))) }
        }
    }

    fun g2SetDashboardAutoClose(value: Int) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            sendG2(client, G2Sid.SERVICE_MODULE_CONFIGURE, ModuleConfigProto.dashboardAutoClose(nextMagic(), value), true, "MOD_AUTOCLOSE")
            _state.update { st -> st.copy(apps = st.apps.copy(syncInfo = st.apps.syncInfo.copy(dashboardAutoClose = value))) }
        }
    }

    fun g2AudioReportStart(prompt: String = "") {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val text = prompt.trim().ifEmpty { "Recording Even feedback." }
            val waiter = CompletableDeferred<AudioReportProto.AudioReportPacket>()
            pendingAudioReportResponse = waiter
            sendG2(client, G2Sid.UI_AUDIO_REPORT, AudioReportProto.start(nextMagic(), text), true, "AUDIO_START")
            _state.update { st -> st.copy(apps = st.apps.copy(audioReport = AudioReportUiState(active = true, status = "Start recording request"))) }
            val resp = withTimeoutOrNull(6000) { waiter.await() }
            if (pendingAudioReportResponse === waiter) pendingAudioReportResponse = null
            val err = resp?.commError
            val ok = resp?.cmd == AudioReportProto.Cmd.CONTROL && err == 0
            _state.update { st ->
                st.copy(apps = st.apps.copy(audioReport = st.apps.audioReport.copy(
                    active = ok,
                    status = when {
                        resp == null -> "No response (start recording)"
                        ok -> "Recording"
                        else -> "Start rejected (err=${err ?: "?"})"
                    },
                    error = if (resp != null && !ok) "AudioReport start rejected err=${err ?: "?"}" else null
                )))
            }
            log("SYS", "AUDIO", if (ok) "Audio report start approved" else "Audio report start response=${resp?.commError ?: "none"}")
        }
    }

    fun g2AudioReportStop() {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            val waiter = CompletableDeferred<AudioReportProto.AudioReportPacket>()
            pendingAudioReportResponse = waiter
            sendG2(client, G2Sid.UI_AUDIO_REPORT, AudioReportProto.stop(nextMagic()), true, "AUDIO_STOP")
            val resp = withTimeoutOrNull(1500) { waiter.await() }
            if (pendingAudioReportResponse === waiter) pendingAudioReportResponse = null
            _state.update { st -> st.copy(apps = st.apps.copy(audioReport = st.apps.audioReport.copy(
                active = false, status = if (resp?.commError == 0) "Stop recording approved" else "Stop recording requested"
            ))) }
            log("SYS", "AUDIO", "Audio report stop sent (resp=${resp?.commError ?: "none"})")
        }
    }

    // ---------------- Standalone firmware update (bundled latest official G2/R1 firmware) ----------------

    fun g2FirmwareUpdateLatest(side: Side, address: String? = null) {
        refreshSystemState()
        if (!state.value.permissionsGranted) {
            log("SYS", "OTA", "Bluetooth permission required")
            return
        }
        val targetAddress = address?.takeIf { it.isNotBlank() }
            ?: state.value.devices.firstOrNull { it.family == DeviceFamily.G2 && it.side == side }?.address
            ?: if (side == Side.LEFT) state.value.g2.leftAddress else state.value.g2.endpoint.address
        if (targetAddress.isNullOrBlank()) {
            log("SYS", "OTA", "G2 ${side.label} device address missing. Scan or connect first")
            _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(status = "No target", lastError = "G2 ${side.label} address missing"))) }
            return
        }
        val ad = adapter
        if (ad == null) {
            log("SYS", "OTA", "Bluetooth adapter unavailable")
            return
        }
        val file = java.io.File(appContext.cacheDir, "firmware/g2/${EvenOta.VERSION}/bundle.bin")
        if (!file.isFile) {
            _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                status = "Missing G2 package", lastError = "Provision firmware/g2/${EvenOta.VERSION}/bundle.bin in the app cache"
            ))) }
            return
        }
        log("SYS", "OTA", "G2 ${side.label} pinned firmware (${EvenOta.VERSION}) update prep — disconnecting existing G2")
        disconnectG2()
        firmwareUpdateJob?.cancel()
        _state.update { st ->
            st.copy(apps = st.apps.copy(ota = OtaUiState(
                status = "G2 ${side.label} update prep", progress = 0,
                target = "G2 ${side.label} ($targetAddress)", version = EvenOta.VERSION
            )))
        }
        firmwareUpdateJob = scope.launch {
            val result = withContext(Dispatchers.IO) {
                try {
                    val bytes = file.readBytes()
                    val bundle = EvenOta.parse(bytes)
                    EvenOta.assertPinnedLatest(bundle)
                    log("SYS", "OTA", "EVENOTA bundle verified: ${bundle.version}, ${bundle.components.size} components, SHA-256 ${bundle.sha256.take(16)}…")
                    val device = ad.getRemoteDevice(targetAddress)
                    val updater = G2OtaUpdater(appContext, { tag, msg -> log("SYS", tag, msg) }, { status, progress, error ->
                        _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                            status = status, progress = progress, lastError = error
                        ))) }
                    })
                    updater.flash(device, if (side == Side.LEFT) "L" else "R", bundle)
                } catch (e: Exception) {
                    Result.failure(e)
                }
            }
            result.fold(
                onSuccess = {
                    _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                        status = "G2 OTA complete — check version after glasses reboot", progress = 100, lastRsp = 0, lastError = null
                    ))) }
                },
                onFailure = { e ->
                    _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                        status = "G2 OTA failed", lastError = e.message ?: "Unknown error"
                    ))) }
                    log("SYS", "OTA", "G2 OTA failed: ${e.message}")
                }
            )
        }
    }

    fun r1FirmwareUpdateLatest(address: String? = null) {
        refreshSystemState()
        if (!state.value.permissionsGranted) {
            log("SYS", "DFU", "Bluetooth permission required")
            return
        }
        val targetAddress = address?.takeIf { it.isNotBlank() }
            ?: state.value.r1.endpoint.address
            ?: state.value.devices.firstOrNull { it.family == DeviceFamily.R1 }?.address
        if (targetAddress.isNullOrBlank()) {
            log("SYS", "DFU", "R1 device address missing. Scan first")
            _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(status = "No target", lastError = "R1 address missing"))) }
            return
        }
        val ad = adapter
        if (ad == null) {
            log("SYS", "DFU", "Bluetooth adapter unavailable")
            return
        }
        log("SYS", "DFU", "R1 latest firmware (${R1DfuProto.VERSION}) DFU prep — disconnecting existing R1")
        disconnectRing()
        firmwareUpdateJob?.cancel()
        _state.update { st ->
            st.copy(apps = st.apps.copy(ota = OtaUiState(
                status = "R1 DFU prep", progress = 0,
                target = "R1 ($targetAddress)", version = R1DfuProto.VERSION
            )))
        }
        firmwareUpdateJob = scope.launch {
            val result = withContext(Dispatchers.IO) {
                try {
                    val appBytes = appContext.assets.open("firmware/r1/${R1DfuProto.VERSION}/application.bin").use { it.readBytes() }
                    val datBytes = appContext.assets.open("firmware/r1/${R1DfuProto.VERSION}/application.dat").use { it.readBytes() }
                    log("SYS", "DFU", "R1 DFU package verified: app=${appBytes.size}B dat=${datBytes.size}B")
                    val device = ad.getRemoteDevice(targetAddress)
                    val updater = R1DfuUpdater(appContext, { tag, msg -> log("SYS", tag, msg) }, { status, progress, error ->
                        _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                            status = status, progress = progress, lastError = error
                        ))) }
                    })
                    updater.flash(device, appBytes, datBytes)
                } catch (e: Exception) {
                    Result.failure(e)
                }
            }
            result.fold(
                onSuccess = {
                    _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                        status = "R1 DFU complete — restart the ring and reconnect", progress = 100, lastRsp = 0, lastError = null
                    ))) }
                },
                onFailure = { e ->
                    _state.update { st -> st.copy(apps = st.apps.copy(ota = st.apps.ota.copy(
                        status = "R1 DFU failed", lastError = e.message ?: "Unknown error"
                    ))) }
                    log("SYS", "DFU", "R1 DFU failed: ${e.message}")
                }
            )
        }
    }

    fun clearOtaState() {
        firmwareUpdateJob?.cancel()
        firmwareUpdateJob = null
        _state.update { st -> st.copy(apps = st.apps.copy(ota = OtaUiState())) }
    }

    fun g2PushDashboardDemo() {
        val client = g2ClientOrNull() ?: return
        sendDashboardDemoData(client)
    }

    fun g2PushMenuInfo() {
        val client = g2ClientOrNull() ?: return
        sendMenuInfo(client)
    }

    fun g2RetryRingBind() {
        val client = g2ClientOrNull() ?: return
        if (state.value.r1.ready) {
            scope.launch {
                if (client === g2Client && client.isReady) sendG2RingInfoInternal(client)
                if (ringClient?.isReady == true) sendRingLinkToGlassesInternal()
                else log("SYS", "R1", "R1 not ready; cannot resend ring binding")
            }
        } else {
            log("SYS", "R1", "R1 is not connected")
        }
    }

    fun g2SimulateAudioReportEnd(result: Int) {
        val label = when (result) {
            AudioReportProto.Result.COMPLETED -> "Complete"
            AudioReportProto.Result.CANCELED -> "Canceled"
            else -> "failed"
        }
        _state.update { st ->
            st.copy(apps = st.apps.copy(audioReport = st.apps.audioReport.copy(
                active = false, status = "Glasses ended (simulated): $label", lastResult = result,
                error = if (result == AudioReportProto.Result.COMPLETED) null else "AudioReport $label"
            )))
        }
        log("SYS", "AUDIO", "AudioReport end simulation: $label (result=$result)")
    }

    // ---------------- Fully offline pairing (no Even app/internet needed) ----------------

    fun startOfflinePairing() {
        refreshSystemState()
        if (!state.value.permissionsGranted) {
            log("SYS", "PAIR", "Bluetooth permission required")
            return
        }
        if (adapter?.isEnabled != true) {
            log("SYS", "PAIR", "Bluetooth is off")
            return
        }
        offlinePairingJob?.cancel()
        offlinePairingG2Started = state.value.g2.endpoint.gattReady
        offlinePairingR1Started = state.value.r1.endpoint.gattReady
        _state.update { st ->
            st.copy(offlinePairing = OfflinePairingUiState(
                active = true, status = "Scanning for G2/R1...", step = "BLE scan",
                g2Ready = st.g2.ready, r1Ready = st.r1.ready
            ))
        }
        log("SYS", "PAIR", "Offline pairing started — connecting G2 (local AUTH) + R1 (SMP bonding+pairAuth) without Even app/internet")
        if (!state.value.isScanning) startScan()
        offlinePairingJob = scope.launch {
            val deadline = System.currentTimeMillis() + 45_000
            while (System.currentTimeMillis() < deadline && state.value.offlinePairing.active) {
                maybeStartOfflinePairingConnections(force = false)
                val cur = state.value
                val g2Started = offlinePairingG2Started || cur.offlinePairing.g2Ready
                val r1Started = offlinePairingR1Started || cur.offlinePairing.r1Ready
                if (cur.g2.ready && cur.r1.ready) {
                    stopScan("Offline pairing complete")
                    finishOfflinePairingIfDone(force = true)
                    return@launch
                }
                if (g2Started && r1Started) {
                    if (scanning) stopScan("Connecting G2/R1")
                } else if (!scanning && cur.offlinePairing.active &&
                    ((cur.g2.endpoint.stage != "Connecting" && cur.g2.endpoint.stage != "Authenticating") &&
                        (cur.r1.endpoint.stage != "Connecting" && cur.r1.endpoint.stage != "Waiting for pairing (SMP)" && cur.r1.endpoint.stage != "Initializing"))
                ) {
                    startScan()
                }
                delay(400)
            }
            if (!state.value.offlinePairing.active) return@launch
            stopScan("Offline pairing wait ended")
            // One last chance: connect a single discovered device before reporting partial.
            maybeStartOfflinePairingConnections(force = true)
            delay(1500)
            finishOfflinePairingIfDone(force = true, timedOut = true)
        }
    }

    fun cancelOfflinePairing() {
        offlinePairingJob?.cancel()
        offlinePairingJob = null
        stopScan("Offline pairing canceled")
        _state.update { st ->
            st.copy(offlinePairing = st.offlinePairing.copy(active = false, status = "Canceled", step = "Idle"))
        }
        log("SYS", "PAIR", "Offline pairing canceled")
    }

    private fun maybeStartOfflinePairingConnections(force: Boolean = false): Boolean {
        if (!state.value.offlinePairing.active) return false
        val devices = state.value.devices
        val g2Right = devices.firstOrNull { it.family == DeviceFamily.G2 && it.side == Side.RIGHT }
            ?: devices.firstOrNull { it.family == DeviceFamily.G2 && it.side == null }
        val g2Any = g2Right
        val r1 = devices.firstOrNull {
            it.family == DeviceFamily.R1 && !it.name.uppercase().contains("DFUTARG")
        }
        if (!offlinePairingG2Started && !state.value.offlinePairing.g2Ready && g2Any != null) {
            _state.update { st -> st.copy(offlinePairing = st.offlinePairing.copy(step = "G2 connect/AUTH request")) }
            offlinePairingG2Started = true
            connectG2(g2Any)
        }
        if (!offlinePairingR1Started && !state.value.offlinePairing.r1Ready && r1 != null) {
            _state.update { st -> st.copy(offlinePairing = st.offlinePairing.copy(step = "R1 connect/SMP bonding request")) }
            offlinePairingR1Started = true
            connectRing(r1)
        }
        val haveBothStarted = (offlinePairingG2Started || state.value.offlinePairing.g2Ready) &&
            (offlinePairingR1Started || state.value.offlinePairing.r1Ready)
        if (haveBothStarted) stopScan("Offline pairing targets found")
        return haveBothStarted
    }

    private fun finishOfflinePairingIfDone(force: Boolean = false, timedOut: Boolean = false) {
        val st = state.value
        val g2 = st.g2.ready
        val r1 = st.r1.ready
        if (!st.offlinePairing.active) return
        if (!force && (!g2 || !r1)) return
        val status = when {
            g2 && r1 && st.r1.linkedToGlasses -> "Complete: G2 + R1 offline pairing/binding"
            g2 && r1 -> "G2 + R1 connected (waiting for G2 binding)"
            g2 -> if (timedOut) "Partial: only G2 connected (R1 not found)" else "G2 connected"
            r1 -> if (timedOut) "Partial: only R1 connected (G2 not found)" else "R1 connected"
            else -> if (timedOut) "Timed out: no devices found" else "Waiting to connect"
        }
        offlinePairingJob?.cancel()
        offlinePairingJob = null
        _state.update { s ->
            s.copy(offlinePairing = s.offlinePairing.copy(
                active = false,
                status = status,
                g2Ready = g2,
                r1Ready = r1,
                step = if (g2 && r1) "Complete" else "Idle"
            ))
        }
        log("SYS", "PAIR", "Offline pairing result: $status — no Even app/internet needed")
    }

    private fun removeOsBond(address: String?): Boolean {
        if (address.isNullOrBlank()) return false
        return try {
            val ad = adapter ?: return false
            val device = ad.getRemoteDevice(address)
            val method = device.javaClass.getMethod("removeBond")
            method.invoke(device) as? Boolean ?: true
        } catch (e: Exception) {
            log("SYS", "PAIR", "OS bond removal failed: ${e.message}")
            false
        }
    }

    // ---------------- EvenHub image/IMU/menu ----------------

    private suspend fun awaitEvenHubAck(
        client: BleGattClient, expectedField: Int, payload: ByteArray, tag: String,
        timeoutMs: Long = 1400, retries: Int = 2
    ): EvenHubEvent? {
        var attempt = 0
        while (attempt < retries) {
            attempt++
            if (client !== g2Client || !client.isReady) return null
            val waiter = CompletableDeferred<EvenHubEvent>()
            pendingEvenHubAck = waiter
            pendingEvenHubAckField = expectedField
            val sent = sendG2(client, G2Sid.UI_EVENHUB, payload, true, tag)
            if (!sent) {
                if (pendingEvenHubAck === waiter) { pendingEvenHubAck = null; pendingEvenHubAckField = null }
                delay(100)
                continue
            }
            val ev = withTimeoutOrNull(timeoutMs) { waiter.await() }
            if (pendingEvenHubAck === waiter) { pendingEvenHubAck = null; pendingEvenHubAckField = null }
            if (ev != null) return ev
            log("SYS", "HUB", "$tag response timeout (attempt $attempt/$retries)")
            delay(140)
        }
        return null
    }

    private fun pageImagesFor(tiles: List<EvenHubImageTile>): List<EvenHubProto.PageImage> =
        tiles.mapIndexed { idx, t -> EvenHubProto.PageImage(t.x, t.y, t.width, t.height, 10 + idx, "img$idx") }

    private suspend fun streamImageTilesLocked(client: BleGattClient, tiles: List<EvenHubImageTile>): Boolean {
        var totalBytes = 0
        var totalFragments = 0
        val totalFragEstimate = tiles.sumOf { EvenHubImage.planFragments(it.id, it.bmp, 4096).size }
        for ((idx, tile) in tiles.withIndex()) {
            val containerId = 10 + idx
            val name = "img$idx"
            val sessionId = ++imageSessionSeq
            val fragments = EvenHubImage.planFragments(tile.id, tile.bmp, EvenHubImage.MAX_FRAGMENT_SIZE)
            log("SYS", "HUB", "Image tile ${idx + 1}/${tiles.size} $name ${tile.width}x${tile.height} ${tile.bmp.size}B ${fragments.size}fragments")
            for (frag in fragments) {
                val magic = nextMagic()
                val payload = EvenHubProto.imageRawData(
                    magic = magic, containerId = containerId, containerName = name,
                    mapSessionId = sessionId, mapTotalSize = tile.bmp.size, compressMode = 0,
                    fragmentIndex = frag.index, fragmentPacketSize = frag.data.size, data = frag.data
                )
                val ack = awaitEvenHubAck(client, 6, payload, "HUB_IMG", timeoutMs = 1400, retries = 2)
                if (ack == null || !ack.isSuccess) {
                    log("SYS", "HUB", "Image fragment failed container=$containerId frag=${frag.index} ack=${ack?.responseError}")
                    _state.update { st ->
                        st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(
                            imageStatus = "Image send failed (container=$containerId frag=${frag.index})"
                        )))
                    }
                    return false
                }
                totalBytes += frag.data.size
                totalFragments++
                _state.update { st ->
                    st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(
                        imageStatus = "Sending image ${totalFragments}/${totalFragEstimate} fragments",
                        imageTiles = tiles.size, imageBytes = totalBytes, imageFragments = totalFragments,
                        lastAckField = ack.responseField, lastAckCode = ack.responseError
                    )))
                }
                delay(160)
            }
        }
        return true
    }

    private fun showImagePixels(pixels: IntArray, width: Int, height: Int, title: String) {
        val client = g2ClientOrNull() ?: return
        val tiles = EvenHubImage.argbToPageTiles(pixels, width, height)
        currentImageTiles = tiles
        currentImageTitle = title.ifBlank { "Image" }
        evenHubImageJob?.cancel()
        evenHubImageJob = scope.launch {
            evenHubImageMutex.withLock {
                if (client !== g2Client || !client.isReady) return@withLock
                _state.update { st ->
                    st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(
                        imageStatus = "Creating page...", imageTiles = tiles.size,
                        imageBytes = 0, imageFragments = 0, lastAckField = null, lastAckCode = null
                    )))
                }
                val magic = nextMagic()
                val sessionId = ++evenHubSessionSeq
                val pkg = EvenHubProto.createImagePage(currentImageTitle.take(14), pageImagesFor(tiles), sessionId = sessionId, magic = magic)
                val ack = awaitEvenHubAck(client, 4, pkg, "HUB_IMG_CREATE", 1600, 2)
                if (ack == null || !ack.isSuccess) {
                    log("SYS", "HUB", "Image page create failed (ack=${ack?.responseError})")
                    _state.update { st -> st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(imageStatus = "Page creation failed"))) }
                    return@withLock
                }
                _state.update { st -> st.copy(g2 = st.g2.copy(pageOpen = true, lastEvenHubError = null)) }
                startEvenHubKeepalive(client)
                log("SYS", "HUB", "Image page created: '${currentImageTitle}' ${tiles.size} tiles")
                val ok = streamImageTilesLocked(client, tiles)
                if (ok) {
                    _state.update { st ->
                        st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(
                            imageStatus = "Image displayed (${tiles.size} tiles)"
                        )))
                    }
                    log("SYS", "HUB", "EvenHub image displayed: '${currentImageTitle}'")
                }
            }
        }
    }

    fun g2EvenHubShowSampleImage() {
        showImagePixels(EvenHubImage.samplePixels(576, 256), 576, 256, "Test image")
    }

    fun g2EvenHubShowBitmap(bitmap: Bitmap, title: String = "Image") {
        val maxW = 576
        val maxH = 256
        val scale = minOf(maxW.toFloat() / bitmap.width, maxH.toFloat() / bitmap.height, 1f)
        val w = maxOf(1, (bitmap.width * scale).toInt())
        val h = maxOf(1, (bitmap.height * scale).toInt())
        val scaled = if (w == bitmap.width && h == bitmap.height) bitmap else Bitmap.createScaledBitmap(bitmap, w, h, true)
        val pixels = IntArray(w * h)
        scaled.getPixels(pixels, 0, w, 0, 0, w, h)
        showImagePixels(pixels, w, h, title)
        if (scaled !== bitmap) scaled.recycle()
    }

    fun g2EvenHubRebuildImage() {
        val client = g2ClientOrNull() ?: return
        if (currentImageTiles.isEmpty()) {
            log("SYS", "HUB", "No image page to rebuild")
            return
        }
        evenHubImageJob?.cancel()
        evenHubImageJob = scope.launch {
            evenHubImageMutex.withLock {
                if (client !== g2Client || !client.isReady) return@withLock
                val magic = nextMagic()
                val pkg = EvenHubProto.rebuildImagePage(currentImageTitle.take(14), pageImagesFor(currentImageTiles), magic)
                val ack = awaitEvenHubAck(client, 8, pkg, "HUB_IMG_REBUILD", 1600, 2)
                if (ack == null || !ack.isSuccess) {
                    log("SYS", "HUB", "Image page REBUILD failed (ack=${ack?.responseError})")
                    _state.update { st -> st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(imageStatus = "REBUILD failed"))) }
                    return@withLock
                }
                log("SYS", "HUB", "Image page REBUILD succeeded → resending tiles")
                if (streamImageTilesLocked(client, currentImageTiles)) {
                    _state.update { st -> st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(imageStatus = "Rebuild complete"))) }
                }
            }
        }
    }

    fun g2EvenHubSetImu(enable: Boolean, freqMs: Int = 200) {
        val client = g2ClientOrNull() ?: return
        val freq = freqMs.coerceIn(100, 1000)
        scope.launch {
            val pkg = EvenHubProto.imuCtrl(enable, freq, nextMagic())
            val ack = awaitEvenHubAck(client, 23, pkg, "HUB_IMU", 1500, 2)
            if (ack == null) {
                log("SYS", "HUB", "No IMU control response (enable=$enable)")
                return@launch
            }
            val success = ack.isSuccess
            val status = ack.responseError
            _state.update { st ->
                st.copy(apps = st.apps.copy(evenHub = st.apps.evenHub.copy(
                    imuEnabled = if (success) enable else st.apps.evenHub.imuEnabled,
                    lastAckField = 23, lastAckCode = status
                )))
            }
            log("SYS", "HUB", "IMU ${if (enable) "Enable" else "Disable"} (${freq}ms) → status=$status ${if (success) "succeeded" else "failed"}")
        }
    }

    fun g2EvenHubShowMenu(title: String, itemNames: List<String>) {
        val client = g2ClientOrNull() ?: return
        val names = itemNames.filter { it.isNotBlank() }.take(10).ifEmpty { listOf("Translate", "Notes", "Quicklist", "Even AI") }
        val items = names.mapIndexed { idx, name ->
            EvenHubProto.MenuItem(name = name, itemId = idx + 1, position = idx, subItems = listOf(
                EvenHubProto.SubItem("Open", 100 + idx),
                EvenHubProto.SubItem("Settings", 200 + idx)
            ), checkedIndex = 0)
        }
        val safeTitle = title.ifBlank { "Even Kotlin" }.take(14)
        scope.launch {
            evenHubImageMutex.withLock {
                if (client !== g2Client || !client.isReady) return@withLock
                val magic = nextMagic()
                val sessionId = ++evenHubSessionSeq
                val pkg = EvenHubProto.createMenuPage(safeTitle, items, sessionId = sessionId, magic = magic)
                val ack = awaitEvenHubAck(client, 4, pkg, "HUB_MENU_CREATE", 1600, 2)
                if (ack == null || !ack.isSuccess) {
                    log("SYS", "HUB", "Menu page create failed (ack=${ack?.responseError})")
                    return@withLock
                }
                _state.update { st ->
                    st.copy(
                        g2 = st.g2.copy(pageOpen = true, lastEvenHubError = null),
                        apps = st.apps.copy(evenHub = st.apps.evenHub.copy(
                            menuOpen = true, menuTitle = safeTitle, menuItems = names, menuSubItem = 0
                        ))
                    )
                }
                startEvenHubKeepalive(client)
                log("SYS", "HUB", "EvenHub native menu page created: ${names.joinToString()}")
            }
        }
    }

    // ---------------- File service (efs_transmit) + official G2 notification pipeline ----------------

    private fun nextFileTag(prefix: String): String = "${prefix}_${++g2FileTagCounter}"

    private suspend fun sendFileCmdAwait(
        client: BleGattClient, payload: ByteArray, cid: Int, tag: String,
        timeoutMs: Long = 8000, retries: Int = 3
    ): Boolean {
        var attempt = 0
        while (attempt < retries) {
            attempt++
            if (client !== g2Client || !client.isReady) return false
            val waiter = CompletableDeferred<EfsTransmitProto.FileResponse>()
            pendingFileResponses[cid] = waiter
            val sent = sendG2(client, G2Sid.UX_EVEN_FILE_CMD, payload, syncBoth = true, tag = tag)
            if (!sent) {
                pendingFileResponses.remove(cid)
                log("SYS", "FILE", "$tag send failed (attempt $attempt/$retries)")
                delay(60)
                continue
            }
            val resp = withTimeoutOrNull(timeoutMs) { waiter.await() }
            pendingFileResponses.remove(cid)
            if (resp != null && resp.ok) return true
            val reason = resp?.let { EfsTransmitProto.Rsp.label(it.rsp) } ?: "Response timeout"
            log("SYS", "FILE", "$tag failed: $reason (attempt $attempt/$retries)")
            delay(80)
        }
        return false
    }

    /** Must be called with [fileServiceMutex] held. Sends start metadata, data header, 4KiB chunks on 0xC5, result check. */
    private suspend fun uploadG2FileLocked(
        client: BleGattClient, fileType: Int, data: ByteArray, path: String? = null, tag: String = "FILE"
    ): Boolean {
        if (client !== g2Client || !client.isReady) return false
        val resolvedPath = EfsTransmitProto.pathFor(fileType, path)
        val startPayload = EfsTransmitProto.buildStartPayload(fileType, data, resolvedPath)
        log("SYS", "FILE", "File transfer start: type=$fileType path=$resolvedPath size=${data.size}B")
        _state.update { st ->
            st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                status = "Started (${data.size}B)", lastFileType = fileType, lastFileName = resolvedPath,
                lastSize = data.size, uploadProgress = 0, lastError = null, lastRsp = null
            )))
        }
        if (!sendFileCmdAwait(client, startPayload, EfsTransmitProto.SendCid.SEND_START,
                nextFileTag("${tag}_START"), 8000, 3)) {
            log("SYS", "FILE", "File transfer aborted after START failure: $resolvedPath")
            _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                status = "START failed", lastError = "File START failed"
            ))) }
            return false
        }
        delay(10)
        if (!sendFileCmdAwait(client, EfsTransmitProto.buildSendDataHeader(), EfsTransmitProto.SendCid.SEND_DATA,
                nextFileTag("${tag}_DATA_HDR"), 8000, 3)) {
            log("SYS", "FILE", "File transfer aborted after SEND_DATA header failure")
            _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                status = "DATA header failed", lastError = "File DATA header failed"
            ))) }
            return false
        }
        val chunks = EfsTransmitProto.chunks(data, EfsTransmitProto.SEND_CHUNK_SIZE)
        for ((idx, chunk) in chunks.withIndex()) {
            if (client !== g2Client || !client.isReady) {
                log("SYS", "FILE", "Disconnected during transfer")
                return false
            }
            val sent = sendG2(client, G2Sid.UX_EVEN_FILE_RAW, chunk, syncBoth = true,
                tag = nextFileTag("${tag}_CHUNK"))
            if (!sent) {
                log("SYS", "FILE", "C5 data chunk ${idx + 1}/${chunks.size} send failed")
                _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                    status = "Data transfer failed", lastError = "C5 data transfer failed"
                ))) }
                return false
            }
            val progress = if (chunks.isEmpty()) 100 else ((idx + 1) * 90 / chunks.size)
            _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                status = "Data transfer ${idx + 1}/${chunks.size}", uploadProgress = progress
            ))) }
            delay(10)
        }
        if (!sendFileCmdAwait(client, EfsTransmitProto.buildResultCheck(), EfsTransmitProto.SendCid.SEND_RESULT_CHECK,
                nextFileTag("${tag}_CHECK"), 8000, 3)) {
            log("SYS", "FILE", "RESULT_CHECK failed: $resolvedPath")
            _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                status = "RESULT_CHECK failed", lastError = "File result check failed"
            ))) }
            return false
        }
        _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
            status = "Transfer complete ($resolvedPath)", uploadProgress = 100, lastRsp = EfsTransmitProto.Rsp.SUCCESS, lastError = null
        ))) }
        log("SYS", "FILE", "File transfer complete: $resolvedPath (${data.size}B, ${chunks.size} chunks)")
        return true
    }

    /** Public raw file upload (for debugging / custom files). */
    fun g2UploadFile(fileType: Int, data: ByteArray, path: String? = null) {
        val client = g2ClientOrNull() ?: return
        scope.launch {
            fileServiceMutex.withLock {
                uploadG2FileLocked(client, fileType, data, path, tag = "FILE_RAW")
            }
        }
    }

    private suspend fun sendNotificationCmdAwait(
        client: BleGattClient, payload: ByteArray, tag: String, timeoutMs: Long = 1800
    ): NotificationProto.NotificationPacket? {
        if (client !== g2Client || !client.isReady) return null
        val waiter = CompletableDeferred<NotificationProto.NotificationPacket>()
        pendingNotificationResponse = waiter
        val sent = sendG2(client, G2Sid.UI_NOTIFICATION, payload, syncBoth = true, tag = tag)
        if (!sent) {
            if (pendingNotificationResponse === waiter) pendingNotificationResponse = null
            return null
        }
        val resp = withTimeoutOrNull(timeoutMs) { waiter.await() }
        if (pendingNotificationResponse === waiter) pendingNotificationResponse = null
        return resp
    }

    private fun currentWhitelistApps(): List<NotificationFileJson.WhitelistApp> =
        NotificationFileJson.parseWhitelistApps(store.notifWhitelistApps) ?: NotificationFileJson.defaultApps()

    private fun saveWhitelistApps(apps: List<NotificationFileJson.WhitelistApp>) {
        store.notifWhitelistApps = NotificationFileJson.encodeWhitelistApps(apps)
    }

    private fun whitelistJsonCurrent(): String = NotificationFileJson.whitelistJson(
        NotificationFileJson.Whitelist(apps = currentWhitelistApps())
    )

    fun g2WhitelistApps(): List<NotificationFileJson.WhitelistApp> = currentWhitelistApps()

    fun g2AddWhitelistApp(appId: String, appName: String) {
        val id = appId.trim()
        if (id.isEmpty()) return
        val apps = currentWhitelistApps()
        if (apps.any { it.id == id }) return
        val updated = (apps + NotificationFileJson.WhitelistApp(id, appName.trim().ifBlank { id })).take(60)
        saveWhitelistApps(updated)
        log("SYS", "WHITELIST", "Whitelist app added: $id")
        val client = g2Client
        if (client != null && client.isReady) {
            g2NotificationSettingsJob?.cancel()
            g2NotificationSettingsJob = scope.launch { pushG2NotificationSettings(client, forceWhitelist = true) }
        }
    }

    fun g2RemoveWhitelistApp(appId: String) {
        val apps = currentWhitelistApps().filterNot { it.id == appId }
        saveWhitelistApps(apps)
        log("SYS", "WHITELIST", "Whitelist app removed: $appId")
        val client = g2Client
        if (client != null && client.isReady) {
            g2NotificationSettingsJob?.cancel()
            g2NotificationSettingsJob = scope.launch { pushG2NotificationSettings(client, forceWhitelist = true) }
        }
    }

    fun g2ResetWhitelistApps() {
        saveWhitelistApps(NotificationFileJson.defaultApps())
        log("SYS", "WHITELIST", "Whitelist app list reset to defaults")
        val client = g2Client
        if (client != null && client.isReady) {
            g2NotificationSettingsJob?.cancel()
            g2NotificationSettingsJob = scope.launch { pushG2NotificationSettings(client, forceWhitelist = true) }
        }
    }

    fun g2SetWhitelistDisabled(disable: Boolean) {
        store.notifWhitelistDisabled = disable
        _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(whitelistDisabled = disable))) }
        log("SYS", "WHITELIST", "Whitelist control: disable=$disable")
        val client = g2Client
        if (client != null && client.isReady) {
            g2NotificationSettingsJob?.cancel()
            g2NotificationSettingsJob = scope.launch {
                sendNotificationCmdAwait(client, NotificationProto.whitelistCtrl(nextMagic(), disable), "WHITELIST_CTRL")
            }
        }
    }

    fun g2PushNotificationSettings(forceWhitelist: Boolean = true) {
        val client = g2ClientOrNull() ?: return
        g2NotificationSettingsJob?.cancel()
        g2NotificationSettingsJob = scope.launch { pushG2NotificationSettings(client, forceWhitelist) }
    }

    private suspend fun pushG2NotificationSettings(client: BleGattClient, forceWhitelist: Boolean) {
        if (client !== g2Client || !client.isReady) return
        notificationSettingsMutex.withLock {
            if (client !== g2Client || !client.isReady) return@withLock
            val prefs = state.value.notificationPrefs
            val ctrlResp = sendNotificationCmdAwait(
                client,
                NotificationProto.control(nextMagic(), prefs.enabled, prefs.autoDisplay, prefs.avoidDisturb, prefs.durationSec),
                "NOTI_CTRL"
            )
            log("SYS", "NOTI", "NotificationControl sent (cmd1): en=${prefs.enabled} auto=${prefs.autoDisplay} " +
                "time=${prefs.durationSec} avoid=${prefs.avoidDisturb} resp=${ctrlResp?.commRespError ?: "none"}")
            val wlDisabled = state.value.apps.fileService.whitelistDisabled
            val wlCtrlResp = sendNotificationCmdAwait(
                client, NotificationProto.whitelistCtrl(nextMagic(), wlDisabled), "WHITELIST_CTRL"
            )
            log("SYS", "WHITELIST", "Whitelist control sent (cmd3): disable=$wlDisabled resp=${wlCtrlResp?.whitelistCtrlError ?: "none"}")
            val json = whitelistJsonCurrent()
            if (forceWhitelist || whitelistUploadedJson != json) {
                val ok = fileServiceMutex.withLock {
                    uploadG2FileLocked(client, EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
                        json.toByteArray(Charsets.UTF_8), null, "WHITELIST")
                }
                if (!ok) {
                    log("SYS", "WHITELIST", "Whitelist file transfer failed")
                    return@withLock
                }
                whitelistUploadedJson = json
                val crc = EfsTransmitProto.crc32(json.toByteArray(Charsets.UTF_8)) and 0xFFFFFFFF.toInt()
                _state.update { st -> st.copy(apps = st.apps.copy(fileService = st.apps.fileService.copy(
                    whitelistCrc = crc
                ))) }
                val check = sendNotificationCmdAwait(client, NotificationProto.whitelistCheck(nextMagic(), crc), "WHITELIST_CHK")
                val status = check?.whitelistCheck?.status
                log("SYS", "WHITELIST", "Whitelist CRC check sent: crc=0x${Integer.toHexString(crc)} status=${status ?: "no response"}")
                if (status == NotificationProto.WhitelistCheck.FILE_INEXIST || status == NotificationProto.WhitelistCheck.FAIL) {
                    log("SYS", "WHITELIST", "Glasses whitelist mismatch (status=$status) → resending 1 time")
                    val resent = fileServiceMutex.withLock {
                        uploadG2FileLocked(client, EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
                            json.toByteArray(Charsets.UTF_8), null, "WHITELIST_RETRY")
                    }
                    log("SYS", "WHITELIST", if (resent) "Whitelist resend complete" else "Whitelist resend failed")
                }
            }
        }
    }

    /** Must be called with [fileServiceMutex] held. */
    private suspend fun sendNotificationFileLocked(
        client: BleGattClient, appId: String, appName: String, notificationJson: String, msgId: Long
    ): Boolean {
        val apps = currentWhitelistApps()
        if (apps.none { it.id == appId }) {
            if (apps.size < 60) {
                saveWhitelistApps(apps + NotificationFileJson.WhitelistApp(appId, appName.ifBlank { appId }))
                val json = whitelistJsonCurrent()
                log("SYS", "WHITELIST", "Adding new app to whitelist: $appId → sending whitelist first")
                val ok = uploadG2FileLocked(client, EfsTransmitProto.FileType.NOTIFICATION_JSON_WHITELIST,
                    json.toByteArray(Charsets.UTF_8), null, "WHITELIST")
                if (!ok) return false
                whitelistUploadedJson = json
            } else {
                log("SYS", "WHITELIST", "Whitelist limit of 60 reached: notification for $appId marked failed")
                return false
            }
        }
        return uploadG2FileLocked(client, EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION,
            notificationJson.toByteArray(Charsets.UTF_8), null, "NOTI_FILE")
    }

    private fun showNotificationOverlayFallback(g2: BleGattClient, msgId: Long, appName: String, title: String, message: String, durationSec: Int) {
        g2NotificationOverlayJob?.cancel()
        lastOverlayNotificationId = msgId
        g2NotificationOverlayJob = scope.launch {
            val body = buildString {
                if (title.isNotEmpty()) append(title).append('\n')
                append(message)
            }
            g2EvenHubShow("Notifications · ${appName.take(18)}", body.take(420))
            delay(durationSec * 1000L)
            if (lastOverlayNotificationId == msgId) {
                lastOverlayNotificationId = null
                val c = g2Client
                if (c != null && c.isReady && !state.value.g2.evenAiActive) g2EvenHubClose()
            }
        }
    }

    // ---------------- Notifications / pairing helpers / mocked external services ----------------

    private val ignoredForwardPackages = setOf(
        "android", "com.android.systemui", "com.google.android.as",
        "com.android.vending", "com.even.kotlin"
    )

    fun isNotificationListenerEnabled(): Boolean {
        val enabled = try {
            Settings.Secure.getString(appContext.contentResolver, "enabled_notification_listeners")
        } catch (_: Exception) {
            null
        } ?: return false
        return enabled.split(':').any { it.startsWith(appContext.packageName) }
    }

    fun updateNotificationPrefs(
        enabled: Boolean? = null,
        autoDisplay: Boolean? = null,
        durationSec: Int? = null,
        avoidDisturb: Boolean? = null,
        forwardIncoming: Boolean? = null
    ) {
        val prev = state.value.notificationPrefs
        val next = NotificationPrefs(
            enabled = enabled ?: prev.enabled,
            autoDisplay = autoDisplay ?: prev.autoDisplay,
            durationSec = (durationSec ?: prev.durationSec).coerceIn(3, 30),
            avoidDisturb = avoidDisturb ?: prev.avoidDisturb,
            forwardIncoming = forwardIncoming ?: prev.forwardIncoming
        )
        store.notifEnabled = next.enabled
        store.notifAutoDisplay = next.autoDisplay
        store.notifDurationSec = next.durationSec
        store.notifAvoidDisturb = next.avoidDisturb
        store.notifForwardIncoming = next.forwardIncoming
        _state.update { it.copy(notificationPrefs = next) }
        log(
            "SYS", "NOTI",
            "Notification settings saved: enabled=${next.enabled}, autoDisplay=${next.autoDisplay}, " +
                "${next.durationSec}s, avoidDisturb=${next.avoidDisturb}, forwardAndroid=${next.forwardIncoming}"
        )
        val client = g2Client
        if (client != null && client.isReady) {
            g2NotificationSettingsJob?.cancel()
            g2NotificationSettingsJob = scope.launch {
                pushG2NotificationSettings(client, forceWhitelist = false)
            }
        }
    }

    fun sendSampleNotification(appName: String, title: String, subtitle: String = "", message: String) {
        if (title.isBlank() && message.isBlank()) {
            log("SYS", "NOTI", "Sample notification: enter a title and message")
            return
        }
        dispatchNotification(
            externalKey = null,
            appId = "com.even.kotlin.sample",
            appName = appName.ifBlank { "Message" },
            title = title,
            subtitle = subtitle,
            message = message,
            timeMs = System.currentTimeMillis()
        )
    }

    fun forwardAndroidNotification(
        key: String, appId: String, appName: String,
        title: String, subtitle: String, message: String, timeMs: Long
    ) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            scope.launch { forwardAndroidNotification(key, appId, appName, title, subtitle, message, timeMs) }
            return
        }
        val prefs = state.value.notificationPrefs
        if (!prefs.enabled || !prefs.forwardIncoming) return
        if (appId == appContext.packageName || appId in ignoredForwardPackages) return
        if (title.isBlank() && message.isBlank()) return
        dispatchNotification(key, appId, appName, title, subtitle, message, timeMs)
    }

    fun dismissForwardedNotification(key: String) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            scope.launch { dismissForwardedNotification(key) }
            return
        }
        val id = forwardedMsgIds.remove(key) ?: return
        forwardedLast.remove(key)
        dismissNotification(id)
    }

    private fun nextNotificationId(): Long {
        msgIdSeq = (msgIdSeq + 1L) and 0xFFFFFFFFL
        if (msgIdSeq == 0L) msgIdSeq = 1L
        return msgIdSeq
    }

    private fun dispatchNotification(
        externalKey: String?, appId: String, appName: String,
        title: String, subtitle: String, message: String, timeMs: Long
    ): Long {
        val prefs = state.value.notificationPrefs
        if (!prefs.enabled) {
            log("SYS", "NOTI", "Notification sending is off; ignoring")
            return -1L
        }
        if (prefs.avoidDisturb) {
            val nm = appContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            val filter = nm?.currentInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_ALL
            if (filter != NotificationManager.INTERRUPTION_FILTER_ALL) {
                log("SYS", "NOTI", "Skipping notification due to do-not-disturb/silent filter (filter=$filter)")
                return -1L
            }
        }
        val key = externalKey ?: "sample-${nextNotificationId()}"
        val signature = "$title|$message"
        val existingId = forwardedMsgIds[key]
        if (externalKey != null && forwardedLast[key] == signature && existingId != null) return existingId
        if (existingId != null) {
            // Notification update with changed content: close the old G2 overlay and use a new msg id.
            forwardedMsgIds.remove(key)
            forwardedLast.remove(key)
            _state.update { st ->
                st.copy(recentNotifications = st.recentNotifications.filterNot { it.id == existingId })
            }
            if (lastOverlayNotificationId == existingId) closeG2Overlay()
        }
        val msgId = nextNotificationId()
        forwardedMsgIds[key] = msgId
        forwardedLast[key] = signature
        val cleanTitle = title.trim().take(100)
        val cleanMessage = message.trim().take(600)
        val cleanApp = appName.ifBlank { appId }.take(40)
        val at = timeFormat.format(Date(timeMs))
        _state.update { st ->
            st.copy(
                recentNotifications = (
                    listOf(RecentNotification(msgId, cleanApp, cleanTitle, cleanMessage, at)) +
                        st.recentNotifications.filterNot { it.id == msgId }
                    ).take(12),
                lastNotificationId = msgId
            )
        }
        log("SYS", "NOTI", "Notification sent: [$cleanApp] $cleanTitle — ${cleanMessage.take(80)} (msgId=$msgId)")

        val g2 = g2Client
        if (g2 != null && g2.isReady && prefs.autoDisplay && !state.value.g2.evenAiActive) {
            val cleanSubtitle = subtitle.trim().take(100)
            val fileMessage = cleanMessage.replace("\r\n", "|").replace('\n', '|')
            val payload = NotificationFileJson.AndroidNotification(
                msgId = msgId,
                appIdentifier = appId,
                title = cleanTitle,
                subtitle = cleanSubtitle,
                message = fileMessage,
                timeSec = timeMs / 1000L,
                dateText = NotificationFileJson.dateText(timeMs, utc = true),
                displayName = cleanApp,
                action = 0
            )
            val json = NotificationFileJson.notificationJson(payload)
            scope.launch {
                val ok = try {
                    fileServiceMutex.withLock {
                        sendNotificationFileLocked(g2, appId, cleanApp, json, msgId)
                    }
                } catch (e: Exception) {
                    log("SYS", "NOTI", "Official notification file send error: ${e.message}")
                    false
                }
                if (ok) {
                    log("SYS", "NOTI", "Official file notification sent: [$cleanApp] $cleanTitle (msgId=$msgId)")
                } else if (g2Client === g2 && g2.isReady && !state.value.g2.evenAiActive) {
                    log("SYS", "NOTI", "Official notification file send failed → falling back to EvenHub overlay")
                    showNotificationOverlayFallback(g2, msgId, cleanApp, cleanTitle, cleanMessage, prefs.durationSec)
                }
            }
        }
        return msgId
    }

    private fun closeG2Overlay() {
        g2NotificationOverlayJob?.cancel()
        g2NotificationOverlayJob = null
        lastOverlayNotificationId = null
        if (state.value.g2.pageOpen && !state.value.g2.evenAiActive) g2EvenHubClose()
    }

    fun dismissNotification(id: Long) {
        forwardedMsgIds.entries.removeAll { it.value == id }
        forwardedLast.keys.removeAll { key -> key !in forwardedMsgIds }
        _state.update { st ->
            st.copy(recentNotifications = st.recentNotifications.filterNot { it.id == id })
        }
        if (lastOverlayNotificationId == id) closeG2Overlay()
        log("SYS", "NOTI", "Notification closed: msgId=$id")
    }

    fun clearRecentNotifications() {
        forwardedMsgIds.clear()
        forwardedLast.clear()
        _state.update { it.copy(recentNotifications = emptyList()) }
    }

    /** Send text to the connected G2 via EvenHub page. */
    fun sendTextToGlasses(title: String, body: String) {
        val g2 = g2Client?.takeIf { it.isReady }
        if (g2 == null) {
            log("SYS", "TOOL", "No G2 connected; cannot display on glasses")
            return
        }
        g2EvenHubShow(title.take(28), body.take(420))
        log("SYS", "TOOL", "Shown on G2 glasses: $title")
    }

    // ---- Local mock external services (no account/login/token) ----

    fun mockTranslate(input: String, target: String) {
        val out = MockBackend.translate(input, target)
        _state.update { it.copy(lastTranslation = TranslationState(input, out, target)) }
        log("SYS", "TRANSLATE", "Local translation [$target]: ${out.take(80)}")
    }

    fun mockAddNote(title: String, body: String) {
        val b = body.trim()
        if (b.isEmpty()) {
            log("SYS", "MOCK", "Enter note content")
            return
        }
        val t = title.trim().ifEmpty { "Untitled" }
        val id = (state.value.notes.maxOfOrNull { it.id } ?: 0L) + 1L
        _state.update { it.copy(notes = listOf(MockNote(id, t, b)) + it.notes) }
        log("SYS", "MOCK", "Note saved (mock): $t")
    }

    fun mockDeleteNote(id: Long) {
        _state.update { st -> st.copy(notes = st.notes.filterNot { it.id == id }) }
        log("SYS", "MOCK", "Note deleted (mock): id=$id")
    }

    fun mockShowNote(id: Long) {
        val n = state.value.notes.firstOrNull { it.id == id } ?: return
        sendTextToGlasses("Notes · ${n.title}", n.body)
    }

    fun mockAddQuickItem(text: String) {
        val t = text.trim()
        if (t.isEmpty()) return
        val id = (state.value.quicklist.maxOfOrNull { it.id } ?: 0L) + 1L
        _state.update { it.copy(quicklist = it.quicklist + MockQuickItem(id, t, done = false)) }
        log("SYS", "MOCK", "Quicklist item added (mock): $t")
    }

    fun mockToggleQuickItem(id: Long) {
        _state.update { st ->
            st.copy(quicklist = st.quicklist.map { if (it.id == id) it.copy(done = !it.done) else it })
        }
    }

    fun mockShowQuicklist() {
        sendTextToGlasses("Quicklist", MockBackend.quicklistText(state.value.quicklist))
    }

    fun mockRefreshBriefing() {
        val w = MockBackend.weather()
        val e = MockBackend.calendar()
        _state.update { it.copy(weather = w, events = e) }
        log("SYS", "MOCK", "Weather/schedule (mock) refreshed: ${w.city} ${w.tempC}°C, schedule ${e.size}")
    }

    fun mockShowBriefing() {
        val briefing = MockBackend.briefingText(state.value.weather, state.value.events)
        sendTextToGlasses("Today's briefing", briefing)
    }

    // ---- R1 unpair (local + G2 UNPAIR dev=RING; cloud pairDelete is mocked) ----

    fun ringUnpair() {
        val mac = state.value.r1.endpoint.address ?: store.pairedRingAddress
        log("SYS", "R1", "R1 unpair: clearing local connection/binding/OS bonding + G2 UNPAIR(dev=RING) — offline unpair")
        val oldRingAddr = state.value.r1.endpoint.address ?: store.pairedRingAddress
        val bondRemoved = removeOsBond(oldRingAddr)
        if (oldRingAddr != null) log("SYS", "R1", if (bondRemoved) "Requested OS SMP bond removal" else "OS bond removal unavailable/already absent")
        store.pairedRingAddress = null
        store.pairedRingName = null
        val g2 = g2Client
        if (g2 != null && g2.isReady) {
            val client = g2
            val macBytes = RingProtocol.macBytesReversedOrNull(mac)
            scope.launch {
                sendG2DevCfg(
                    client, DevCfgCmd.UNPAIR, DevCfgCmd.FIELD_UNPAIR,
                    DevCfgProto.unpairInfo(DeviceKind.RING, macBytes),
                    syncBoth = true, tag = "UNPAIR_RING"
                )
            }
        }
        disconnectRingInternal(clearState = true)
    }

    // ---------------- adb BLE bridge (debug, shares app connections) ----------------

    fun startBleBridge(port: Int = _state.value.bleBridgePort) {
        if (bleBridge != null) return
        val gen = ++bleBridgeGen
        var wasRunning = false
        var lastError: String? = null
        val bridge = AdbBleBridge(port, object : AdbBleBridge.Listener {
            override fun onBridgeState(running: Boolean, port: Int, clients: Int, error: String?) {
                if (gen != bleBridgeGen) return
                _state.update {
                    it.copy(
                        bleBridgeRunning = running,
                        bleBridgePort = port,
                        bleBridgeClients = clients,
                        bleBridgeError = error
                    )
                }
                if (error != null) {
                    if (error != lastError) log("SYS", "BRIDGE", "ADB BLE bridge error: $error")
                } else if (running && !wasRunning) {
                    log("SYS", "BRIDGE", "ADB BLE bridge started (sharing app connection): 127.0.0.1:$port · adb forward tcp:$port tcp:$port")
                } else if (!running && wasRunning) {
                    log("SYS", "BRIDGE", "ADB BLE bridge stopped")
                }
                lastError = error
                wasRunning = running
            }
        }, object : AdbBleBridge.Host {
            override fun snapshot(): Map<String, Any?> = bridgeSnapshot()
            override fun connections(): List<Map<String, Any?>> = bridgeConnections()
            override fun logs(limit: Int): List<Map<String, Any?>> = bridgeLogs(limit)
            override suspend fun sendRaw(role: String, data: ByteArray): Map<String, Any?> =
                bridgeSendRaw(role, data)
        })
        if (!bridge.start()) return
        bleBridge = bridge
    }

    fun stopBleBridge() {
        val b = bleBridge ?: return
        bleBridgeGen++
        bleBridge = null
        b.stop()
        _state.update { it.copy(bleBridgeRunning = false, bleBridgeClients = 0, bleBridgeError = null) }
        log("SYS", "BRIDGE", "ADB BLE bridge stopped")
    }

    private fun bridgeSnapshot(): Map<String, Any?> {
        val granted = requiredPermissions().all {
            ContextCompat.checkSelfPermission(appContext, it) == PackageManager.PERMISSION_GRANTED
        }
        val enabled = try {
            if (Build.VERSION.SDK_INT >= 31 && !granted) false else adapter?.isEnabled == true
        } catch (_: SecurityException) {
            false
        }
        val st = state.value
        return mapOf(
            "adapterPresent" to (adapter != null),
            "adapterEnabled" to enabled,
            "permissionsGranted" to granted,
            "scanning" to st.isScanning,
            "g2" to mapOf(
                "address" to st.g2.endpoint.address,
                "name" to st.g2.endpoint.name,
                "stage" to st.g2.endpoint.stage,
                "ready" to st.g2.ready,
                "authorized" to st.g2.authorized,
                "leftAddress" to st.g2.leftAddress,
                "leftConnected" to st.g2.leftConnected
            ),
            "r1" to mapOf(
                "address" to st.r1.endpoint.address,
                "name" to st.r1.endpoint.name,
                "stage" to st.r1.endpoint.stage,
                "ready" to st.r1.ready,
                "linkedToGlasses" to st.r1.linkedToGlasses
            ),
            "connections" to bridgeConnections()
        )
    }

    private fun bridgeConnections(): List<Map<String, Any?>> {
        val st = state.value
        val out = ArrayList<Map<String, Any?>>()
        g2Client?.let { c ->
            out += mapOf(
                "role" to "g2",
                "aliases" to listOf("g2", "g2_r", "g2r", "right"),
                "label" to "G2 right (R) command channel",
                "address" to st.g2.endpoint.address,
                "name" to st.g2.endpoint.name,
                "ready" to c.isReady,
                "connected" to c.isReady,
                "stage" to st.g2.endpoint.stage,
                "mtu" to c.mtu,
                "serviceUuid" to G2_SERVICE_UUID.toString(),
                "writeUuid" to G2_WRITE_UUID.toString(),
                "notifyUuid" to G2_NOTIFY_UUID.toString(),
                "rawNotifyUuid" to null
            )
        }
        g2LeftClient?.let { c ->
            out += mapOf(
                "role" to "g2_left",
                "aliases" to listOf("g2_left", "g2_l", "g2l", "left"),
                "label" to "G2 left (L) lens (microphone stream)",
                "address" to st.g2.leftAddress,
                "name" to null,
                "ready" to c.isReady,
                "connected" to c.isReady,
                "stage" to st.g2.leftStage,
                "mtu" to c.mtu,
                "serviceUuid" to G2_SERVICE_UUID.toString(),
                "writeUuid" to G2_WRITE_UUID.toString(),
                "notifyUuid" to G2_NOTIFY_UUID.toString(),
                "rawNotifyUuid" to G2_RENDER_NOTIFY_UUID.toString()
            )
        }
        ringClient?.let { c ->
            out += mapOf(
                "role" to "r1",
                "aliases" to listOf("r1", "ring"),
                "label" to "R1 ring",
                "address" to st.r1.endpoint.address,
                "name" to st.r1.endpoint.name,
                "ready" to c.isReady,
                "connected" to c.isReady,
                "stage" to st.r1.endpoint.stage,
                "mtu" to c.mtu,
                "serviceUuid" to RING_SERVICE_UUID.toString(),
                "writeUuid" to RING_WRITE_UUID.toString(),
                "notifyUuid" to RING_NOTIFY_UUID.toString(),
                "rawNotifyUuid" to null
            )
        }
        return out
    }

    private fun bridgeLogs(limit: Int): List<Map<String, Any?>> =
        state.value.logs.take(limit).map {
            mapOf(
                "id" to it.id,
                "time" to it.time,
                "dir" to it.dir,
                "tag" to it.tag,
                "summary" to it.summary,
                "hex" to it.hex
            )
        }

    private suspend fun bridgeSendRaw(role: String, data: ByteArray): Map<String, Any?> {
        if (data.isEmpty()) throw BridgeError("empty_data", "No data to send")
        val key = role.trim().lowercase()
        return when (key) {
            "g2", "g2_r", "g2r", "right" -> sendBridgeRaw(g2Client, "g2", data, g2SendMutex,
                G2_SERVICE_UUID, G2_WRITE_UUID) { client ->
                if (client !== g2Client)
                    throw BridgeError("not_connected", "g2 connection is disconnected")
            }
            "g2_left", "g2_l", "g2l", "left" -> sendBridgeRaw(g2LeftClient, "g2_left", data, g2LeftSendMutex,
                G2_SERVICE_UUID, G2_WRITE_UUID) { client ->
                if (client !== g2LeftClient)
                    throw BridgeError("not_connected", "g2_left connection is disconnected")
            }
            "r1", "ring" -> sendBridgeRaw(ringClient, "r1", data, ringSendMutex,
                RING_SERVICE_UUID, RING_WRITE_UUID) { client ->
                if (client !== ringClient)
                    throw BridgeError("not_connected", "r1 connection is disconnected")
            }
            else -> throw BridgeError("unknown_role", "Unknown role: $role (use: g2, g2_left, r1)")
        }
    }

    private suspend fun sendBridgeRaw(
        client: BleGattClient?,
        role: String,
        data: ByteArray,
        mutex: Mutex,
        serviceUuid: UUID,
        writeUuid: UUID,
        stillCurrent: (BleGattClient) -> Unit
    ): Map<String, Any?> {
        if (client == null) {
            throw BridgeError("not_connected", "No $role connection. Connect first from the app Devices tab")
        }
        if (!client.isReady) {
            throw BridgeError("not_ready", "$role connection is not ready yet")
        }
        return mutex.withLock {
            stillCurrent(client)
            if (!client.isReady) throw BridgeError("not_ready", "$role connection is disconnected")
            val address = when (role) {
                "g2" -> state.value.g2.endpoint.address
                "g2_left" -> state.value.g2.leftAddress
                else -> state.value.r1.endpoint.address
            }
            val summary = "bridge raw ${data.size}B"
            log("TX", "BRIDGE", "$role raw write ${data.size}B", Hex.encode(data))
            val ok = client.write(data).await()
            if (!ok) {
                log("SYS", "BRIDGE", "$role raw write failed")
                throw BridgeError("write_failed", "$role BLE write failed")
            }
            bleBridgeOrNull()?.emitTraffic(
                direction = "tx",
                role = role,
                data = data,
                summary = summary,
                address = address,
                serviceUuid = serviceUuid.toString(),
                characteristicUuid = writeUuid.toString()
            )
            mapOf(
                "ok" to true,
                "role" to role,
                "address" to address,
                "service" to serviceUuid.toString(),
                "characteristic" to writeUuid.toString(),
                "written" to data.size
            )
        }
    }

    private fun bleBridgeOrNull(): AdbBleBridge? = bleBridge

    private fun emitBridgeTraffic(
        direction: String,
        role: String,
        data: ByteArray,
        summary: String,
        address: String?,
        serviceUuid: String,
        characteristicUuid: String
    ) {
        val bridge = bleBridge ?: return
        if (!bridge.hasClients()) return
        bridge.emitTraffic(direction, role, data, summary, address, serviceUuid, characteristicUuid)
    }

    fun shutdown() {
        stopBleBridge()
        disconnectRingInternal(clearState = true)
        disconnectG2Internal(clearState = true)
        stopScan()
        scope.cancel()
    }

    companion object {
        val G2_SERVICE_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e5450")
        val G2_WRITE_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e5401")
        val G2_NOTIFY_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e5402")
        val G2_RENDER_NOTIFY_UUID: UUID = UUID.fromString("00002760-08c2-11e1-9073-0e8ac72e6402")
        val RING_SERVICE_UUID: UUID = UUID.fromString("bae80001-4f05-4503-8e65-3af1f7329d1f")
        val RING_WRITE_UUID: UUID = UUID.fromString("bae80012-4f05-4503-8e65-3af1f7329d1f")
        val RING_NOTIFY_UUID: UUID = UUID.fromString("bae80013-4f05-4503-8e65-3af1f7329d1f")
    }
}
