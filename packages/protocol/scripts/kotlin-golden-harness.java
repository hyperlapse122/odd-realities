import com.even.kotlin.gomore.GoMoreLocal;
import com.even.kotlin.model.R1HealthFrameUi;
import com.even.kotlin.protocol.DashboardExtLayout;
import com.even.kotlin.protocol.DashboardExtProto;
import com.even.kotlin.protocol.EfsTransmitProto;
import com.even.kotlin.protocol.EvenAiAgentSwitchInfo;
import com.even.kotlin.protocol.EvenAiAskInfo;
import com.even.kotlin.protocol.EvenAiHistoryDirection;
import com.even.kotlin.protocol.EvenAiHistoryRecord;
import com.even.kotlin.protocol.EvenAiHistoryStatus;
import com.even.kotlin.protocol.EvenAiHistoryTopic;
import com.even.kotlin.protocol.EvenAiPromptInfo;
import com.even.kotlin.protocol.EvenAiProto;
import com.even.kotlin.protocol.EvenAiReplyInfo;
import com.even.kotlin.protocol.EvenAiSkill;
import com.even.kotlin.protocol.EvenAiSkillActionItem;
import com.even.kotlin.protocol.EvenAiSkillActionUI;
import com.even.kotlin.protocol.EvenAiSkillInfo;
import com.even.kotlin.protocol.EvenAiSkillValueUI;
import com.even.kotlin.protocol.EvenHubProto;
import com.even.kotlin.protocol.NotificationFileJson;
import com.even.kotlin.protocol.R1HealthProtocol;
import com.even.kotlin.protocol.RingProtocol;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

public final class KotlinGoldenHarness {
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private static void emit(String id, byte[] bytes) {
        StringBuilder line = new StringBuilder(id.length() + 1 + bytes.length * 2);
        line.append(id).append('\t');
        for (byte value : bytes) {
            int unsigned = value & 0xFF;
            line.append(HEX[unsigned >>> 4]).append(HEX[unsigned & 0x0F]);
        }
        System.out.println(line);
    }

    private static void emitText(String id, String value) {
        emit(id, value.getBytes(StandardCharsets.UTF_8));
    }

    private static R1HealthFrameUi frame(
        String time,
        String metric,
        String summary,
        String hex,
        Map<String, Integer> values,
        long epochMs,
        int moduleWire,
        int cmdWire,
        int subWire,
        int status
    ) {
        return new R1HealthFrameUi(
            time,
            metric,
            summary,
            hex,
            values,
            epochMs,
            moduleWire,
            cmdWire,
            subWire,
            status
        );
    }

    public static void main(String[] args) {
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
        Locale.setDefault(Locale.US);

        // EvenHub: mixed image page, nested menu page, and compressed image fragment envelope.
        List<EvenHubProto.PageImage> images = List.of(
            new EvenHubProto.PageImage(0, 32, 288, 128, 10, "hero"),
            new EvenHubProto.PageImage(288, 32, 288, 128, 11, "side"),
            new EvenHubProto.PageImage(144, 160, 288, 96, 12, "lower")
        );
        emit(
            "evenhub-image-page-mixed-layout",
            EvenHubProto.INSTANCE.createImagePage("Gallery \u2022 1", images, 10001, 7, 42)
        );
        List<EvenHubProto.MenuItem> menuItems = List.of(
            new EvenHubProto.MenuItem(
                "News",
                101,
                0,
                List.of(new EvenHubProto.SubItem("World", 201), new EvenHubProto.SubItem("Tech", 202)),
                1
            ),
            new EvenHubProto.MenuItem("Health", 102, 1, List.of(), null),
            new EvenHubProto.MenuItem(
                "Apps",
                103,
                2,
                List.of(new EvenHubProto.SubItem("Notes", 301)),
                0
            )
        );
        emit(
            "evenhub-menu-page-nested-layout",
            EvenHubProto.INSTANCE.createMenuPage("Menu\nEx", menuItems, 10002, 9, 11)
        );
        emit(
            "evenhub-image-raw-fragment",
            EvenHubProto.INSTANCE.imageRawData(
                51,
                12,
                "tile-1",
                77,
                4096,
                1,
                2,
                1536,
                new byte[]{(byte) 0xDE, (byte) 0xAD, (byte) 0xBE, (byte) 0xEF, 0x00, 0x7F}
            )
        );

        // EvenAI: history topic/record prompt+agent switch variants and skill action variants.
        EvenAiHistoryTopic topic = new EvenAiHistoryTopic(
            501L,
            502L,
            "Planning \u2022 trip",
            1800000000L,
            1800003600L,
            8,
            "12-18 09:00"
        );
        EvenAiAskInfo ask = new EvenAiAskInfo(
            2,
            1,
            0,
            "Find\nnext",
            4096,
            3,
            123456789012L,
            98765432100L
        );
        EvenAiReplyInfo reply = new EvenAiReplyInfo(
            3,
            1,
            0,
            "Next train in 4 min",
            2048,
            1,
            123456789012L,
            98765432101L
        );
        EvenAiPromptInfo prompt = new EvenAiPromptInfo(6, 17, 55L, 66L, "Prompt \u2022 text");
        EvenAiAgentSwitchInfo agentSwitch = new EvenAiAgentSwitchInfo(77L, "Even AI", "Muse", 88L);
        EvenAiHistoryRecord record = new EvenAiHistoryRecord(
            1900000000L,
            ask,
            reply,
            null,
            prompt,
            agentSwitch
        );
        emit(
            "evenai-history-item-prompt-agent-topic",
            EvenAiProto.INSTANCE.historyPageItem(
                9,
                4,
                21,
                EvenAiHistoryDirection.NEWER,
                5,
                record,
                topic
            )
        );
        emit(
            "evenai-history-page-end-error-newer",
            EvenAiProto.INSTANCE.historyPageEnd(
                12,
                6,
                22,
                EvenAiHistoryDirection.NEWER,
                EvenAiHistoryStatus.ERROR,
                7,
                false,
                true
            )
        );
        EvenAiSkillActionUI actionUi = new EvenAiSkillActionUI(
            "Pick",
            "Multi select",
            List.of(
                new EvenAiSkillActionItem(4, "Apply"),
                new EvenAiSkillActionItem(9, "Reset")
            ),
            4,
            1,
            List.of(0, 4, 9),
            1,
            3
        );
        EvenAiSkillValueUI valueUi = new EvenAiSkillValueUI(null, 120, null, "Distance 120m");
        EvenAiSkillInfo skillInfo = new EvenAiSkillInfo(
            1,
            EvenAiSkill.QUICKLIST,
            9,
            "Choose items",
            3,
            1,
            808,
            actionUi,
            null,
            valueUi,
            null,
            12345678901L,
            12345678902L
        );
        emit("evenai-skill-multiselect-actions", EvenAiProto.INSTANCE.skill(68, 6, skillInfo));
        emit(
            "evenai-skill-action-confirm-error",
            EvenAiProto.INSTANCE.skillActionConfirm(13, 8, 909, List.of(0, 7, 12), 5)
        );

        // DashboardExt: custom user layout and packet builders.
        DashboardExtLayout.WatchfaceLayout watchface = new DashboardExtLayout.WatchfaceLayout(
            2,
            5,
            8,
            1,
            0,
            0,
            3
        );
        List<DashboardExtLayout.UserExtWidget> userExtCfg = List.of(
            new DashboardExtLayout.UserExtWidget(
                "Custom Weather",
                2,
                5,
                4,
                false,
                12,
                24,
                48,
                132,
                new byte[]{1, 2, 3, 4},
                7
            ),
            new DashboardExtLayout.UserExtWidget(
                "Mini",
                1,
                1,
                2,
                true,
                0,
                0,
                32,
                144,
                new byte[]{},
                1
            )
        );
        DashboardExtLayout.LayoutFile layoutFile = new DashboardExtLayout.LayoutFile(
            "2.6.0-custom",
            "",
            DashboardExtLayout.POS_LEFT,
            List.of(0, 3, 6, 7),
            watchface,
            userExtCfg
        );
        emit("dashboard-ext-custom-user-layout", DashboardExtLayout.INSTANCE.encode(layoutFile));
        emit(
            "dashboard-ext-send-file-compressed-fragment",
            DashboardExtProto.INSTANCE.sendPbFileData(
                13,
                4660,
                5000,
                1,
                4094,
                new byte[]{0x00, 0x01, 0x7F, (byte) 0x80, (byte) 0xFF, 0x55, (byte) 0xAA},
                1
            )
        );
        emit(
            "dashboard-ext-widget-ctx-response",
            DashboardExtProto.INSTANCE.widgetCtxResponse(19, 2, 2, 5, 77, 3)
        );

        // R1 v2 time sync (JVM timezone pinned to UTC) and health/sport command frames.
        emit("r1-v2-time-sync-utc", RingProtocol.INSTANCE.timeSync(6699, 1765000123L));
        emit(
            "r1-v2-health-temperature-day-selector",
            R1HealthProtocol.INSTANCE.temperatureDaily(
                260,
                R1HealthProtocol.INSTANCE.daySelectorPayload(3)
            )
        );
        emit(
            "r1-v2-health-sport-run-start",
            R1HealthProtocol.INSTANCE.sportRunStart(262, new byte[]{1, 2, 3, 4})
        );

        // EFS/notification payloads.
        String dateText = NotificationFileJson.INSTANCE.dateText(1765000123000L, true);
        NotificationFileJson.AndroidNotification notification = new NotificationFileJson.AndroidNotification(
            9876543210123L,
            "com.example.chat",
            "Quote \" and \\ slash",
            "Line\tTab",
            "First\nSecond\rThird \u2022 caf\u00e9",
            1765000123L,
            dateText,
            "Chat App",
            3
        );
        String notificationJson = NotificationFileJson.INSTANCE.notificationJson(notification);
        emitText("notification-json-special", notificationJson);
        emit(
            "efs-android-notification-start-payload",
            EfsTransmitProto.INSTANCE.buildStartPayload(
                EfsTransmitProto.FileType.ANDROID_MSG_JSON_NOTIFICATION,
                notificationJson.getBytes(StandardCharsets.UTF_8),
                "user/notifications/0123456789abcdef0123456789abcdef0123456789abcdef.json"
            )
        );

        // GoMore deterministic key and offline health JSON.
        emitText(
            "gomore-local-key-deterministic",
            GoMoreLocal.INSTANCE.localKeyForDevice("  ring-uuid-7F3A  ", "serial-ignored")
        );
        List<R1HealthFrameUi> rawFrames = List.of(
            frame(
                "12:00:00.000",
                "heartRate",
                "heartRate bpm=91",
                "5b",
                Map.of("bpm", 91),
                1764999900000L,
                2,
                1,
                2,
                0
            ),
            frame(
                "12:01:00.000",
                "temperature",
                "temperature 3682",
                "620e",
                Map.of("temperature", 3682),
                1764999960000L,
                2,
                3,
                1,
                0
            ),
            frame(
                "12:01:00.500",
                "heartRate",
                "ACK",
                "ff",
                Map.of("bpm", 200),
                1764999961000L,
                2,
                1,
                2,
                1
            ),
            frame(
                "12:01:30.000",
                "sportRunData",
                "sport",
                "00",
                Map.of("duration", 480, "distance", 2100, "calories", 140),
                1764999990000L,
                3,
                8,
                0,
                0
            )
        );
        GoMoreLocal.LocalHealth health = GoMoreLocal.INSTANCE.buildOfflineHealth(
            1765000000L,
            "ring-7f3a",
            rawFrames
        );
        emitText(
            "gomore-offline-health-ready-json",
            GoMoreLocal.INSTANCE.readyJson(health, 1765000123456L)
        );
    }
}
