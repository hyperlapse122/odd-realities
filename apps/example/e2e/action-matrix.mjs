/**
 * The native action matrix: one entry per parity action of `parity/actions.json`, run in this
 * order by `scripts/action-matrix.mjs`. Each entry names its precondition steps, the tap, and the
 * expectations the host checks on raw bridge evidence since the tap.
 *
 * Expectations:
 * - `g2(sid, cmd, { field, path, equals, peer })` a reassembled G2 control message the app wrote:
 *   frame service id, protobuf field-1 command id, a top-level payload field, and optionally a
 *   nested protobuf path whose varint equals `equals` (or whose bytes contain `text`).
 *   `answered: true` also needs a message from the glasses with the same service and magic.
 * - `r1(module, cmd, sub)` an R1 app frame the app wrote on BAE80012 and the ring's answer to it;
 *   `text` must be in the written frame.
 * - `raw(peer, characteristic, hex)` exact bytes the app wrote, or any write there without `hex`.
 * - `bridge(type, peer)` a client command the bridge accepted (scan, connect, disconnect).
 * - `scanStopped()` the latest scan command the bridge received, at any time, is `scan_stop`.
 * - `state(path, equals)` the emulator device snapshot after the action.
 * - `drew()` a frame the lens did not show before the tap, with lit pixels and the display on.
 * - `restarted(device)` the device's firmware reset itself and booted again.
 * - `quiet()` no write and no bridge command since the tap other than the heartbeat streams below.
 * - `ui(id, contains)` / `absent(id)` / `disabled(id)` what the app shows; `contains` is a string or
 *   a RegExp.
 *
 * Steps (`steps` before the tap, `then` after it) also include `{ pickPhoto: true }`: the driver
 * picks the newest photo in the system photo picker, and `{ waitExpect: [...] }` waits for wire
 * evidence instead of sleeping. `{ heyEven: true }` opens a new Even AI session
 * from the glasses. `prerequisites` restore state normally provided by earlier
 * entries when running with `--only`.
 *
 * Every `pass` entry needs one raw expectation (g2, r1, raw, bridge, state, drew,
 * restarted or quiet). An entry that
 * cannot work on the emulator or a platform states `unsupported_by_emulator` or
 * `unavailable_on_platform` with a reason and asserts the app shows that reason. `knownBug` marks an
 * app gap: `expect` holds what the app does today and `bugExpect` what it should do; the entry is a
 * known bug while part of `bugExpect` misses, and fails once all of it holds.
 */

export const g2 = (sid, cmd, extra = {}) => ({ g2: sid, ...(cmd === undefined ? {} : { command: cmd }), ...extra });
/** `silent`: the firmware runs this command without an answer, so its log is the proof. */
export const r1 = (module, cmd, sub, extra = {}) => ({ r1: [module, cmd, sub], ...extra });
export const raw = (peer, characteristic, hex = null) => ({ raw: hex, peer, characteristic });
export const bridge = (type, peer) => ({ bridge: type, ...(peer === undefined ? {} : { peer }) });
export const scanStopped = () => ({ scanStopped: true });
export const state = (path, equals) => ({ state: path, equals });
export const drew = () => ({ drew: true });
export const restarted = (device) => ({ restarted: device });
const RING_VERSION_REQUEST = '00d99381e564016408000000020c004e8a';
export const quiet = () => ({ quiet: true });
export const ui = (id, contains) => ({ ui: id, contains });
export const absent = (id) => ({ ui: id, absent: true });
export const disabled = (id) => ({ ui: id, disabled: true });

/**
 * Periodic writes that run between actions once a feature starts them. They never satisfy an
 * expectation (each expectation names its own service, command and field) and `quiet` ignores them.
 */
export const HEARTBEATS = [
  { g2: 0x05, command: 255, why: 'translate heartbeat (field 8)' },
  { g2: 0x06, command: 255, field: 13, why: 'teleprompt heartbeat' },
  { g2: 0x07, command: 9, why: 'Even AI session heartbeat' },
  { g2: 0x0a, command: 255, field: 7, why: 'transcribe heartbeat' },
  { g2: 0x0b, command: 255, field: 11, why: 'conversate heartbeat' },
  { g2: 0x30, command: 255, field: 41, why: 'terminal heartbeat' },
  { g2: 0xe0, command: 12, why: 'EvenHub page heartbeat' },
];

const confirm = [{ tap: 'settings-confirm-run' }];
const toolsConfirm = [{ tap: 'tools-confirm-run' }];
const g2Ready = { ensure: 'g2' };
const ringReady = { ensure: 'ring' };
const scanReady = { ensureScan: true };
/** Even AI events the firmware sends to the phone and rejects when the phone sends them. */
const glassesOnlyEvent = {
  outcome: 'unsupported_by_emulator',
  reason: 'Only the glasses send this event. G2 firmware 2.5.0.14 rejects it when it comes from the phone.',
  rejects: /result=-1|FrameDataProcess failed/,
};
/** A fresh Even AI session, opened by a real "Hey Even" in the workbench. */
const heyEven = { heyEven: true };
/** The glasses show a skill only after a question. */
const askedSession = [
  heyEven,
  { tap: 'action-ai-g2-even-ai-ask-mock' },
  { waitEnabled: 'action-ai-g2-even-ai-ask-mock', timeoutMs: 30_000 },
];
const demoSkill = [
  ...askedSession,
  { tap: 'action-ai-g2-even-ai-send-demo-skill' },
  { waitEnabled: 'action-ai-g2-even-ai-confirm-skill' },
];
const withPrerequisites = (entries, ...steps) => entries.map((entry) => ({
  ...entry,
  prerequisites: [...steps, ...(entry.prerequisites ?? [])],
}));

const devices = [
  {
    action: 'action-devices-refresh-system-state',
    tab: 'devices',
    reason: 'Rechecks Bluetooth access on the phone; no device traffic.',
    expect: [quiet(), ui('bluetooth-state', 'Bluetooth ready')],
  },
  {
    action: 'action-devices-required-permissions',
    tab: 'devices',
    tap: false,
    outcome: 'unsupported_by_emulator',
    reason: 'The emulator transport has no OS permission check, so Bluetooth access never reports permission_denied and the button is not rendered.',
    expect: [absent('action-devices-required-permissions'), ui('bluetooth-state', 'Bluetooth ready')],
  },
  {
    action: 'action-devices-start-scan',
    tab: 'devices',
    expect: [bridge('scan_start'), ui('scan-status', 'Scan: scanning'), ui('device-name-g2_r', 'Even G2')],
  },
  {
    action: 'action-devices-connect-g2',
    tab: 'devices',
    prerequisites: [scanReady],
    steps: [{ waitUi: 'device-name-g2_r', contains: 'Even G2' }],
    timeoutMs: 20_000,
    expect: [
      bridge('connect', 'g2_r'),
      bridge('subscribe', 'g2_r'),
      g2(0x80, 4, { field: 3 }),
      g2(0x80, 5, { field: 4 }),
      g2(0x80, 128, { field: 128 }),
      state('g2.auth', true),
      ui('link-state-g2_r', 'G2 right: ready'),
    ],
  },
  {
    action: 'action-devices-connect-ring',
    tab: 'devices',
    steps: [{ ensure: 'g2-left' }, { waitUi: 'device-name-r1', contains: 'R1' }],
    whenFiltered: { steps: [scanReady, { waitUi: 'device-name-r1', contains: 'R1' }] },
    timeoutMs: 20_000,
    expect: [bridge('connect', 'r1'), r1(1, 0, 8), r1(1, 0, 5), ui('link-state-r1', 'Ring R1: ready')],
  },
  {
    action: 'action-devices-stop-scan',
    tab: 'devices',
    prerequisites: [scanReady],
    expect: [bridge('scan_stop'), ui('scan-status', 'Scan: idle')],
  },
  {
    action: 'action-devices-start-offline-pairing',
    tab: 'devices',
    timeoutMs: 20_000,
    expect: [bridge('scan_start'), r1(1, 0, 10), ui('offline-pairing-status', 'Complete: G2 + R1 offline pairing/binding')],
  },
];

const status = [
  {
    action: 'action-dashboard-g2-retry-auth',
    tab: 'status',
    expect: [g2(0x80, 4, { field: 3 }), g2(0x80, 5, { field: 4 }), ui('state-g2-auth', 'G2 auth: authenticated')],
  },
  {
    action: 'action-dashboard-g2-send-time-sync',
    tab: 'status',
    // The retry-auth before it keeps the G2 controls busy until its handshake ends.
    steps: [{ waitEnabled: 'action-dashboard-g2-send-time-sync' }],
    expect: [g2(0x80, 128, { field: 128 }), ui('state-g2-time', 'G2 time sync: synced')],
  },
];

const ai = [
  {
    action: 'action-ai-g2-even-ai-simulate-hey-even',
    tab: 'ai',
    outcome: 'unavailable_on_platform',
    reason: 'With real firmware only the glasses start a session, so the app disables its try button. The workbench says Hey Even instead.',
    tap: false,
    then: [heyEven],
    timeoutMs: 20_000,
    expect: [
      disabled('action-ai-g2-even-ai-simulate-hey-even'),
      g2(0x07, 10, { field: 13 }),
      state('g2.mic.streaming', true),
      ui('ai-session-summary', 'Listening session'),
    ],
    // The Node renderer has no mic stream.
    node: {
      expect: [
        disabled('action-ai-g2-even-ai-simulate-hey-even'),
        g2(0x07, 10, { field: 13 }),
        ui('ai-session-summary', 'Listening session'),
      ],
    },
  },
  {
    action: 'action-ai-g2-even-ai-send-event',
    tab: 'ai',
    ...glassesOnlyEvent,
    steps: [heyEven],
    expect: [g2(0x07, 8, { field: 10, path: [10, 1], equals: 1 }), absent('ai-error')],
  },
  { action: 'action-ai-g2-even-ai-home', tab: 'ai', steps: [heyEven], expect: [g2(0x07, 11, { field: 15 }), absent('ai-error')] },
  {
    action: 'action-ai-g2-even-ai-ask-mock',
    tab: 'ai',
    steps: [heyEven],
    timeoutMs: 15_000,
    expect: [drew(), g2(0x07, 3, { field: 5 }), g2(0x07, 5, { field: 7 }), { ...ui('ai-last-answer', /\S/), matchesAiReply: true }],
  },
  {
    action: 'action-ai-g2-even-ai-send-agent-menu',
    tab: 'ai',
    expect: [g2(0x07, 13, { field: 17 }), ui('ai-current-agent', 'Even AI')],
  },
  {
    action: 'action-ai-g2-even-ai-select-agent',
    tab: 'ai',
    prerequisites: [{ tap: 'action-ai-g2-even-ai-send-agent-menu' }, { waitEnabled: 'action-ai-g2-even-ai-select-agent' }],
    outcome: 'unsupported_by_emulator',
    reason: 'G2 firmware 2.5.0.14 answers command 15 with COMM_RSP error 7, or 8 while a session runs.',
    rejects: /FrameDataProcess failed/,
    expect: [g2(0x07, 15, { field: 19, path: [19, 3], equals: 1 }), ui('ai-error', /This G2 firmware rejected the agent switch \(error [78]\)/)],
  },
  {
    action: 'action-ai-g2-even-ai-send-demo-skill',
    tab: 'ai',
    steps: askedSession,
    expect: [g2(0x07, 6, { field: 8 }), ui('ai-skill-selected', 'Brightness #')],
  },
  {
    action: 'action-ai-g2-even-ai-skill-timeout',
    tab: 'ai',
    steps: demoSkill,
    expect: [g2(0x07, 8, { field: 10, path: [10, 1], equals: 7 }), ui('ai-skill-card', 'SKILL_ACTION_CONFIRM_TIMEOUT')],
  },
  {
    action: 'action-ai-g2-even-ai-confirm-skill',
    tab: 'ai',
    ...glassesOnlyEvent,
    steps: demoSkill,
    expect: [g2(0x07, 8, { field: 10, path: [10, 1], equals: 6 }), ui('ai-skill-ended-reason', 'This skill has ended')],
  },
  {
    action: 'action-ai-g2-even-ai-cancel-skill',
    tab: 'ai',
    ...glassesOnlyEvent,
    steps: demoSkill,
    expect: [g2(0x07, 8, { field: 10, path: [10, 1], equals: 8 }), ui('ai-skill-ended-reason', 'This skill has ended')],
  },
  {
    action: 'action-ai-g2-even-ai-suggestion-confirm',
    tab: 'ai',
    ...glassesOnlyEvent,
    steps: [heyEven],
    expect: [g2(0x07, 8, { field: 10, path: [10, 1], equals: 9 }), ui('ai-skill-card', 'SUGGESTION_CONFIRM')],
  },
  {
    action: 'action-ai-g2-even-ai-request-history',
    tab: 'ai',
    outcome: 'unsupported_by_emulator',
    reason: 'The glasses request history pages from the phone. G2 firmware 2.5.0.14 rejects a request that comes from the phone.',
    rejects: /result=-1|FrameDataProcess failed/,
    timeoutMs: 20_000,
    expect: [g2(0x07, 12, { field: 16 }), ui('ai-history-status', 'Request failed: Timed out waiting for Even AI history page end')],
  },
  {
    action: 'action-ai-g2-even-ai-serve-local-history',
    tab: 'ai',
    outcome: 'unsupported_by_emulator',
    reason: 'The button answers a request the glasses did not make. G2 firmware 2.5.0.14 takes history pages only while it waits for them.',
    rejects: /result=-1|FrameDataProcess failed/,
    expect: [g2(0x07, 12, { field: 16 }), ui('ai-history-status', 'Local history sent')],
  },
  {
    action: 'action-ai-g2-even-ai-exit',
    tab: 'ai',
    // The Node renderer has no mic stream, so there is none to stop.
    node: { steps: [heyEven, { sleepMs: 2_000 }], expect: [g2(0x07, 1, { field: 3 }), ui('ai-session-status', 'Ended')] },
    prerequisites: [{ ensure: 'g2-left' }],
    // The glasses ignore an exit that arrives while their Even AI screen is still opening.
    steps: [heyEven, { sleepMs: 2_000 }, { waitExpect: [state('g2.mic.streaming', true)] }],
    expect: [g2(0x07, 1, { field: 3 }), g2(0xe0, 15, { field: 18, path: [18, 1], equals: 0 }), state('g2.mic.streaming', false), ui('ai-session-status', 'Ended')],
  },
  {
    action: 'action-ai-g2-audio-start',
    tab: 'ai',
    node: {
      outcome: 'unavailable_on_platform',
      tap: false,
      reason: 'The Node test renderer has no EvenLc3 native decoder, so the app disables the mic stream.',
      expect: [disabled('action-ai-g2-audio-start'), ui('ai-mic-disabled-reason', 'EvenLc3')],
    },
    steps: [{ ensure: 'g2-left' }],
    expect: [g2(0xe0, 15, { field: 18, path: [18, 1], equals: 1 }), state('g2.mic.streaming', true), ui('ai-mic-card', 'Receiving')],
  },
  {
    action: 'action-ai-g2-audio-stop',
    tab: 'ai',
    node: { prerequisites: [], steps: [], expect: [g2(0xe0, 15, { field: 18 }), ui('ai-mic-card', 'Off')] },
    prerequisites: [{ ensure: 'g2-left' }, { tap: 'action-ai-g2-audio-start' }],
    steps: [{ waitExpect: [state('g2.mic.streaming', true)] }],
    expect: [g2(0xe0, 15, { field: 18, path: [18, 1], equals: 0 }), state('g2.mic.streaming', false), ui('ai-mic-card', 'Off')],
  },
  {
    action: 'action-ai-g2-reset-mic-pcm',
    tab: 'ai',
    reason: 'Resets the local LC3 decoder and PCM buffer; the protocol has no message for it.',
    expect: [quiet(), ui('ai-mic-card', 'PCM 0B · 0 frames')],
  },
  {
    action: 'action-ai-g2-even-ai-set-voice-wake',
    tab: 'ai',
    // Last, because the glasses no longer answer Hey Even after it.
    // Connecting the G2 already sent CONFIG with voice wake on (voiceSwitch=0), so the tap turns it off (voiceSwitch=1).
    steps: [{ waitUi: 'ai-session-card', contains: 'Voice wake ("Hey Even"): On', timeoutMs: 15_000 }],
    expect: [g2(0x07, 10, { field: 13, path: [13, 1], equals: 1 }), ui('ai-session-card', 'Voice wake ("Hey Even"): Off')],
  },
];

const apps = (section, entries) => entries.map((entry) => ({ tab: 'apps', section, ...entry }));
const op = (section, text) => ui(`apps-${section}-op`, text);
const sectionText = (section, text) => ui(`apps-section-${section}`, text);

const startTranscribe = [
  { tap: 'action-glassapps-g2-transcribe-start' },
  { waitUi: 'apps-transcribe-op', contains: 'transcribe start/results sent', timeoutMs: 45_000 },
];
const NO_TRANSCRIBE = 'G2 firmware 2.5.0.14 has no Transcribe app and never answers its service.';

const glassApps = [
  ...apps('translate', [
    { action: 'action-glassapps-g2-translate-control', expect: [g2(0x05, 1, { field: 3 }), op('translate', 'translate open acknowledged')] },
    {
      action: 'action-glassapps-g2-translate-set-language-pair',
      prerequisites: [
        { tap: 'action-glassapps-g2-translate-control', unless: op('translate', 'translate open acknowledged') },
        { waitUi: 'apps-translate-op', contains: 'translate open acknowledged' },
      ],
      steps: [{ tap: 'action-glassapps-g2-translate-set-language-pair-en-zh' }, { waitUi: 'apps-section-translate', contains: 'Language pair English to Chinese', timeoutMs: 10_000 }],
      expect: [g2(0x05, 1, { field: 3, path: [3, 2], text: 'en-ja' }), sectionText('translate', 'Language pair English to Japanese'), op('translate', 'translate open acknowledged')],
    },
    { action: 'action-glassapps-g2-translate-mode-switch', outcome: 'unsupported_by_emulator', reason: 'G2 firmware 2.5.0.14 answers command 163 with error 1.', rejects: /unknown command id=163|translate data recv handler failed/, expect: [g2(0x05, 163, { field: 6 }), op('translate', 'Translate rejected (error 1)')] },
    { action: 'action-glassapps-g2-translate-send-result', expect: [drew(), g2(0x05, 2, { field: 4 }), op('translate', 'translation sent')] },
  ]),
  ...apps('note', [
    { action: 'action-glassapps-g2-note-simulate-list-request', outcome: 'unsupported_by_emulator', reason: 'The button plays a request the glasses did not make. G2 firmware 2.5.0.14 takes a full list only while it waits for one.', rejects: /note list req matches failed/, expect: [g2(0x12, 1, { field: 3 }), op('note', 'note list packets sent')] },
    { action: 'action-glassapps-g2-note-simulate-detail-request', outcome: 'unsupported_by_emulator', reason: 'The button plays a request the glasses did not make. G2 firmware 2.5.0.14 takes a note detail only while it waits for one.', rejects: /not the open note|TX COMM_RESP: acked=2 err=7/, expect: [g2(0x12, 2, { field: 4 }), op('note', 'note meta sent')] },
    { action: 'action-glassapps-g2-note-simulate-page-request', outcome: 'unsupported_by_emulator', reason: 'The button plays a request the glasses did not make. G2 firmware 2.5.0.14 takes a note page only while it waits for one.', rejects: /note detail page dropped|TX COMM_RESP: acked=3 err=7/, expect: [g2(0x12, 3, { field: 5 }), op('note', 'note page sent')] },
    {
      action: 'action-glassapps-g2-note-simulate-draft-save',
      steps: [{ type: ['apps-note-draft-input', 'Matrix draft'] }],
      expect: [g2(0x12, 166, { field: 12 }), g2(0x12, 1, { field: 3 }), op('note', 'note saved locally')],
    },
    { action: 'action-glassapps-g2-note-refresh', expect: [g2(0x12, 4, { field: 6 }), op('note', 'note refresh acknowledged')] },
    { action: 'action-glassapps-g2-note-close', expect: [g2(0x12, 4, { field: 6 }), op('note', 'note close acknowledged')] },
  ]),
  ...apps('quicklist', [
    { action: 'action-glassapps-g2-quicklist-sync', expect: [g2(0x0c, 2, { field: 4 }), op('quicklist', 'quicklist sync acknowledged')] },
    {
      action: 'action-glassapps-g2-quicklist-add',
      steps: [{ type: ['apps-quicklist-input', 'Matrix item'] }],
      expect: [g2(0x0c, 2, { field: 4 }), op('quicklist', 'quicklist add acknowledged')],
    },
    { action: 'action-glassapps-g2-quicklist-toggle', expect: [g2(0x0c, 1, { field: 3 }), g2(0x0c, 3, { field: 9 }), op('quicklist', 'quicklist item acknowledged')] },
  ]),
  ...apps('teleprompt', [
    {
      action: 'action-glassapps-g2-teleprompt-present',
      expect: [drew(), g2(0x06, 1, { field: 3 }), g2(0x06, 3, { field: 5 }), op('teleprompt', 'teleprompt start/page sent')],
    },
    { action: 'action-glassapps-g2-teleprompt-request-file-list', outcome: 'unsupported_by_emulator', reason: 'The button sends a list the glasses did not ask for. G2 firmware 2.5.0.14 takes one only on its file list screen.', rejects: /FILE_LIST_UPDATE|file list unavailable|teleprompt data recv handler failed|action execution failed/, expect: [g2(0x06, 2, { field: 4 }), op('teleprompt', 'teleprompt file list sent')] },
    {
      action: 'action-glassapps-g2-teleprompt-control',
      expect: [g2(0x06, 1, { field: 3 }), g2(0x06, 3, { field: 5 }), op('teleprompt', 'teleprompt start/page sent')],
    },
  ]),
  ...apps('transcribe', [
    { action: 'action-glassapps-g2-transcribe-start', outcome: 'unsupported_by_emulator', reason: NO_TRANSCRIBE, rejects: /No callback found for applicationID: 10/, expect: [g2(0x0a, 1, { field: 3 }), g2(0x0a, 2, { field: 4 }), op('transcribe', 'transcribe start/results sent')] },
    { action: 'action-glassapps-g2-transcribe-control', outcome: 'unsupported_by_emulator', reason: NO_TRANSCRIBE, rejects: /No callback found for applicationID: 10/, prerequisites: startTranscribe, expect: [g2(0x0a, 1, { field: 3 }), op('transcribe', 'Timed out waiting for Transcribe response cmd=2')] },
    { action: 'action-glassapps-g2-transcribe-stop', outcome: 'unsupported_by_emulator', reason: NO_TRANSCRIBE, rejects: /No callback found for applicationID: 10/, prerequisites: startTranscribe, expect: [g2(0x0a, 1, { field: 3 }), op('transcribe', 'Timed out waiting for Transcribe response cmd=4')] },
  ]),
  ...apps('conversate', [
    { action: 'action-glassapps-g2-conversate-start', expect: [drew(), g2(0x0b, 1, { field: 3 }), g2(0x0b, 6), g2(0x0b, 5), op('conversate', 'conversate start sent')] },
    { action: 'action-glassapps-g2-conversate-control', expect: [g2(0x0b, 1, { field: 3 }), op('conversate', 'conversate control 3 acknowledged')] },
  ]),
  ...apps('navigation', [
    { action: 'action-glassapps-g2-navigation-start', expect: [drew(), g2(0x08, 5), g2(0x08, 2, { field: 4 }), sectionText('navigation', 'Navigating')] },
    {
      action: 'action-glassapps-g2-navigation-recalc',
      // Start sends a tick every 2 s until it arrives at tick 6, and each tick replaces the op line.
      // Waiting for the arrival keeps a tick from replacing the recalc result before it is read.
      prerequisites: [{ tap: 'action-glassapps-g2-navigation-start', unless: ui('apps-navigation-op', 'navigation arrive sent') }],
      steps: [{ waitUi: 'apps-navigation-op', contains: 'navigation arrive sent', timeoutMs: 45_000 }],
      expect: [g2(0x08, 10), op('navigation', 'navigation recalc sent')],
    },
    {
      action: 'action-glassapps-g2-navigation-switch-transport',
      // Basic info carries the mode, so start with mode 2 and switch the running navigation to 1.
      // The recalc before it ends with the arrival, so this needs a navigation of its own.
      steps: [
        { tap: 'action-glassapps-g2-navigation-switch-transport-transport-2' },
        { tap: 'action-glassapps-g2-navigation-start' },
        { waitUi: 'apps-section-navigation', contains: 'Navigating' },
      ],
      expect: [g2(0x08, 7, { field: 5, path: [5, 8], equals: 1 }), sectionText('navigation', 'Transport mode 1')],
    },
    { action: 'action-glassapps-g2-navigation-arrive', expect: [g2(0x08, 11), op('navigation', 'navigation arrive sent')] },
    { action: 'action-glassapps-g2-navigation-stop', expect: [g2(0x08, 12), op('navigation', 'navigation stop sent')] },
  ]),
  ...apps('terminal', [
    { action: 'action-glassapps-g2-terminal-open-demo', expect: [g2(0x30, 1, { field: 3 }), op('terminal', 'terminal open sent')] },
    { action: 'action-glassapps-g2-terminal-ask', expect: [drew(), g2(0x30, 8, { field: 10 }), g2(0x30, 5, { field: 7, path: [7, 3], equals: 2 }), op('terminal', 'terminal question/answer sent')] },
    { action: 'action-glassapps-g2-terminal-close', expect: [g2(0x30, 2, { field: 4 }), op('terminal', 'terminal close sent')] },
  ]),
  ...apps('dashboard', [
    {
      action: 'action-glassapps-g2-push-dashboard-demo',
      expect: [g2(0x01, 4, { field: 4, answered: true }), op('dashboard', 'dashboard weather/schedule sent')],
    },
    {
      action: 'action-glassapps-g2-push-health-snapshot',
      expect: [g2(0x0e, 1, { field: 3 }), g2(0x0e, 2, { field: 4 }), g2(0x0e, 5, { field: 7 })],
    },
    { action: 'action-glassapps-g2-push-menu-info', expect: [g2(0x03, 0, { field: 3 })] },
    { action: 'action-glassapps-g2-request-sync-info', expect: [g2(0x0d, 0), sectionText('dashboard', 'SyncInfo')] },
    { action: 'action-glassapps-g2-set-language-index',
      steps: [{ tap: 'dashboard-language-field' }, { tap: 'picker-option:\ud55c\uad6d\uc5b4' }],
      expect: [g2(0x20, 0, { field: 3, path: [3, 1], equals: 8 })],
      node: { steps: [{ tap: 'dashboard-language-option-8' }] },
    },
    { action: 'action-glassapps-g2-set-dashboard-auto-close',
      steps: [{ tap: 'dashboard-timeout-field' }, { tap: 'picker-option:Never' }],
      expect: [g2(0x20, 0, { field: 4, path: [4, 1], equals: 65365 })],
      node: { steps: [{ tap: 'dashboard-timeout-option-65365' }] },
    },
    { action: 'action-glassapps-g2-send-onboarding', expect: [drew(), g2(0x10, 1, { field: 3 }), sectionText('dashboard', 'Onboarding Process 1')] },
    { action: 'action-glassapps-g2-request-dashboard-ext-info', expect: [g2(0x1f, 0, { field: 3 }), op('dashboard', 'DashboardExt file info received')] },
    {
      action: 'action-glassapps-g2-dashboard-ext-set-pos',
      reason: 'Edits the local DashboardExt layout draft; the upload action sends it.',
      expect: [quiet(), op('dashboard', 'position')],
    },
    {
      action: 'action-glassapps-g2-dashboard-ext-toggle-widget',
      // The upload then carries a user widget in place of the first one.
      prerequisites: [{ tap: 'action-glassapps-g2-dashboard-ext-toggle-widget-widget-7', unless: sectionText('dashboard', '✔ User widget') }],
      reason: 'Edits the local DashboardExt layout draft; the upload action sends it.',
      expect: [quiet(), op('dashboard', 'widget order updated')],
    },
    {
      action: 'action-glassapps-g2-dashboard-ext-move-widget',
      steps: [{ tap: 'action-glassapps-g2-dashboard-ext-move-widget-select-4' }],
      reason: 'Edits the local DashboardExt layout draft; the upload action sends it.',
      expect: [quiet(), op('dashboard', 'widget moved')],
    },
    {
      action: 'action-glassapps-g2-dashboard-ext-set-user-ext',
      reason: 'Edits the local DashboardExt layout draft; the upload action sends it.',
      expect: [quiet(), op('dashboard', 'user extension config updated')],
    },
    {
      action: 'action-glassapps-g2-preview-dashboard-ext-layout',
      reason: 'Generates the layout file locally; the upload action sends it.',
      expect: [quiet(), op('dashboard', 'layout file generated')],
    },
    {
      action: 'action-glassapps-g2-upload-dashboard-ext-layout',
      timeoutMs: 20_000,
      expect: [g2(0x1f, 2), g2(0x1f, 5), op('dashboard', 'layout applied')],
    },
  ]),
  ...apps('image-hub', [
    {
      action: 'action-glassapps-g2-even-hub-show-sample-image',
      android: { timeoutMs: 60_000 },
      timeoutMs: 20_000,
      expect: [drew(), g2(0xe0, 0, { field: 3 }), g2(0xe0, 3, { field: 5 }), op('evenhub', 'image displayed')],
    },
    {
      action: 'action-glassapps-g2-even-hub-rebuild-image',
      android: { timeoutMs: 60_000 },
      prerequisites: [
        { tap: 'action-glassapps-g2-even-hub-show-sample-image', unless: op('evenhub', 'image displayed') },
        { waitUi: 'apps-evenhub-op', contains: 'image displayed', timeoutMs: 60_000 },
      ],
      timeoutMs: 20_000,
      expect: [g2(0xe0, 7, { field: 7 }), g2(0xe0, 3, { field: 5 }), op('evenhub', 'image rebuilt')],
    },
    { action: 'action-glassapps-g2-even-hub-set-imu', expect: [g2(0xe0, 19, { field: 22 }), op('evenhub', 'IMU enabled acknowledged')] },
    { action: 'action-glassapps-g2-even-hub-show-menu', expect: [drew(), g2(0xe0, 0, { field: 3 }), op('evenhub', 'EvenHub menu page acknowledged')] },
    {
      action: 'action-glassapps-g2-even-hub-show-bitmap',
      android: { timeoutMs: 60_000 },
      // The host seeds e2e/fixtures/gallery-pick.png (480x120) as the newest photo; the driver picks it.
      then: [{ pickPhoto: true }],
      timeoutMs: 30_000,
      expect: [drew(),
        g2(0xe0, 0, { field: 3 }),
        g2(0xe0, 3, { field: 5 }),
        ui('apps-evenhub-preview-size', 'PNG preview 480x120'),
        op('evenhub', 'image displayed'),
      ],
    },
  ]),
  ...apps('health-device', [
    {
      action: 'action-glassapps-g2-audio-report-start',
      expect: [g2(0x13, 1, { field: 3, path: [3, 1], equals: 1 }), ui('apps-audio-report-op', 'AudioReport start approved')],
    },
    {
      action: 'action-glassapps-g2-audio-report-stop',
      expect: [g2(0x13, 1, { field: 3, path: [3, 1], equals: 2, answered: true })],
    },
    {
      action: 'action-glassapps-g2-simulate-audio-report-end',
      reason: 'Simulates the glasses ending the report; the app only updates local state.',
      expect: [quiet(), ui('apps-audio-report-op', 'simulated result 1')],
    },
    {
      action: 'action-glassapps-g2-push-notification-settings',
      timeoutMs: 15_000,
      expect: [g2(0x04, 1, { field: 3 }), g2(0x04, 3, { field: 6 }), g2(0xc5), g2(0x04, 4, { field: 7 })],
    },
    { action: 'action-glassapps-g2-set-whitelist-disabled', expect: [g2(0x04, 3, { field: 6 }), sectionText('health-device', 'disabled=true')] },
    {
      action: 'action-glassapps-g2-retry-ring-bind',
      prerequisites: [{ ensure: 'g2-left' }, ringReady],
      expect: [g2(0x80, 6, { field: 5 }), r1(1, 0, 10), sectionText('health-device', 'R1 accepted linkToGlasses')],
    },
    { action: 'action-glassapps-r1-health-request-daily', expect: [r1(2, 5, 1), r1(2, 6, 1)] },
    { action: 'action-glassapps-r1-health-heart-rate-test', expect: [r1(2, 1, 4)] },
    { action: 'action-glassapps-r1-health-heart-rate-stop', expect: [r1(2, 1, 5)] },
    { action: 'action-glassapps-r1-health-spo2-test', expect: [r1(2, 2, 4)] },
    { action: 'action-glassapps-r1-health-hrv-test', expect: [r1(2, 4, 4)] },
    { action: 'action-glassapps-r1-health-vivo-test', expect: [r1(2, 8, 2)] },
    { action: 'action-glassapps-r1-health-force-awake-sleep', expect: [r1(2, 6, 2, { silent: true })] },
    { action: 'action-glassapps-r1-health-sport-start', outcome: 'unsupported_by_emulator', reason: 'The pinned R1 firmware lacks sportRunCtrl.', expect: [sectionText('health-device', 'Sport run start (cmd7/sub0) is unsupported by R1 firmware 2.5.0.0005')] },
    { action: 'action-glassapps-r1-health-sport-stop', outcome: 'unsupported_by_emulator', reason: 'The pinned R1 firmware lacks sportRunCtrl.', expect: [sectionText('health-device', 'Sport run stop (cmd7/sub1) is unsupported by R1 firmware 2.5.0.0005')] },
    {
      action: 'action-glassapps-r1-health-analyze-raw',
      reason: 'Analyzes the saved RAW frames on the phone; no message goes to the ring.',
      expect: [quiet(), sectionText('health-device', 'R1 summary')],
    },
    {
      action: 'action-glassapps-go-more-raw-export',
      reason: 'Writes the saved RAW frames to an app file; no message goes to the ring.',
      expect: [quiet(), sectionText('health-device', 'go_more_raw_export.tsv')],
    },
    {
      action: 'action-glassapps-go-more-raw-clear',
      reason: 'Clears the saved RAW frames on the phone.',
      expect: [quiet(), sectionText('health-device', '0 frames')],
    },
    {
      action: 'action-glassapps-go-more-ready-export',
      reason: 'Writes the ready GoMore data to an app file; no message goes to the ring.',
      expect: [quiet(), sectionText('health-device', 'health_ready.json')],
    },
    { action: 'action-glassapps-ring-request-go-more-status', expect: [r1(1, 0, 11), sectionText('health-device', 'Key')] },
    { action: 'action-glassapps-ring-activate-go-more-local', expect: [r1(1, 0, 12), sectionText('health-device', 'Local GoMore activation confirmed')] },
    { action: 'action-glassapps-ring-send-offline-algo-key', expect: [r1(1, 0, 12), sectionText('health-device', 'Local GoMore activation confirmed')] },
    {
      action: 'action-glassapps-ring-set-go-more-pkey',
      steps: [{ type: ['apps-health-manual-pkey', '0123456789abcdef'.repeat(4)] }],
      expect: [r1(1, 0, 12, { text: '0123456789abcdef'.repeat(4) }), sectionText('health-device', 'Local GoMore activation confirmed')],
    },
  ]),
];

const tools = [
  {
    action: 'action-tools-send-sample-notification',
    tab: 'tools',
    prerequisites: [g2Ready],
    timeoutMs: 15_000,
    expect: [drew(), g2(0xe0, 0, { field: 3 }), g2(0xe0, 5, { field: 9 }), ui('tools-recent-notifications-card', 'Recent notifications (1)')],
  },
  {
    action: 'action-tools-dismiss-notification',
    tab: 'tools',
    prerequisites: [
      g2Ready,
      { tap: 'action-tools-send-sample-notification',
        unless: ui('tools-recent-notifications-card', 'Recent notifications (1)'),
        then: [{ waitExpect: [g2(0xe0, 5, { field: 9 })], timeoutMs: 15_000 }] },
      { waitUi: 'tools-recent-notifications-card', contains: 'Recent notifications (1)', timeoutMs: 15_000 },
    ],
    reason: 'Dismisses the active EvenHub notification and removes its recent row.',
    expect: [g2(0xe0, 9, { field: 11 }), ui('tools-recent-notifications-card', 'Recent notifications (0)')],
  },
  {
    action: 'action-tools-clear-recent-notifications',
    tab: 'tools',
    prerequisites: [g2Ready],
    steps: [{ tap: 'action-tools-send-sample-notification' }, { waitUi: 'tools-recent-notifications-card', contains: 'Recent notifications (1)', timeoutMs: 15_000 }, { waitExpect: [g2(0xe0, 5, { field: 9 })] }],
    reason: 'Clears the recent list and closes its active EvenHub notification.',
    expect: [g2(0xe0, 9, { field: 11 }), ui('tools-recent-notifications-card', 'Recent notifications (0)')],
  },
  {
    action: 'action-tools-update-notification-prefs',
    tab: 'tools',
    prerequisites: [g2Ready],
    expect: [g2(0x04, 1, { field: 3 })],
  },
  {
    action: 'action-tools-g2-reset-whitelist-apps',
    android: { timeoutMs: 45_000 },
    tab: 'tools',
    prerequisites: [g2Ready],
    timeoutMs: 15_000,
    // "Whitelist reset to defaults" shows only until the push it starts reports back.
    expect: [g2(0x04, 1, { field: 3 }), g2(0xc5), ui('tools-feedback-ok', 'Notification settings sent')],
  },
  {
    action: 'action-tools-g2-whitelist-apps',
    tab: 'tools',
    tap: false,
    reason: 'A display-only list of whitelisted apps, not a control; it must show the default entries.',
    expect: [quiet(), ui('action-tools-g2-whitelist-apps', 'com.even.kotlin.sample')],
  },
  {
    action: 'action-tools-is-notification-listener-enabled',
    tab: 'tools',
    tap: false,
    reason: 'A state readout of Android notification access, not a control.',
    expect: [quiet(), ui('action-tools-is-notification-listener-enabled', 'Notification access: Not allowed')],
    ios: {
      outcome: 'unavailable_on_platform',
      reason: 'iOS has no API to read other apps\' notifications.',
      expect: [quiet(), ui('action-tools-is-notification-listener-enabled', 'Automatic forwarding from other apps is unavailable')],
    },
    node: {
      outcome: 'unavailable_on_platform',
      reason: 'The Node test renderer has no native notifications module.',
      expect: [quiet(), ui('action-tools-is-notification-listener-enabled', 'Automatic forwarding from other apps is unavailable')],
    },
  },
  {
    action: 'action-tools-mock-add-note',
    tab: 'tools',
    steps: [{ type: ['tools-note-body', 'Lens order'] }],
    reason: 'Adds a note to the phone-side mock list.',
    expect: [quiet(), ui('tools-feedback-ok', 'Note saved')],
  },
  {
    action: 'action-tools-mock-show-note',
    tab: 'tools',
    prerequisites: [
      g2Ready,
      { type: ['tools-note-body', 'Lens order'] },
      { tap: 'action-tools-mock-add-note', unless: ui('action-tools-mock-show-note', 'Show') },
    ],
    expect: [drew(), g2(0xe0, 0, { field: 3 }), ui('tools-feedback-ok', 'Shown on G2 glasses: Notes')],
  },
  {
    action: 'action-tools-mock-delete-note',
    tab: 'tools',
    prerequisites: [
      { type: ['tools-note-body', 'Lens order'] },
      { tap: 'action-tools-mock-add-note', unless: ui('action-tools-mock-delete-note', 'Delete') },
    ],
    reason: 'Deletes a note from the phone-side mock list.',
    expect: [quiet(), ui('tools-feedback-ok', 'Note deleted')],
  },
  {
    action: 'action-tools-mock-add-quick-item',
    tab: 'tools',
    steps: [{ type: ['tools-quick-input', 'Buy lenses'] }],
    reason: 'Adds an item to the phone-side mock quick list.',
    expect: [quiet(), ui('tools-feedback-ok', 'Quick list item added')],
  },
  {
    action: 'action-tools-mock-toggle-quick-item',
    tab: 'tools',
    prerequisites: [
      { type: ['tools-quick-input', 'Buy lenses'] },
      { tap: 'action-tools-mock-add-quick-item', unless: ui('action-tools-mock-toggle-quick-item', /done/i) },
    ],
    reason: 'Toggles an item of the phone-side mock quick list.',
    expect: [quiet(), ui('tools-feedback-ok', 'Quick list item updated')],
  },
  {
    action: 'action-tools-mock-show-quicklist',
    tab: 'tools',
    prerequisites: [g2Ready],
    expect: [drew(), g2(0xe0, 0, { field: 3 }), ui('tools-feedback-ok', 'Shown on G2 glasses: Quicklist')],
  },
  {
    action: 'action-tools-mock-refresh-briefing',
    tab: 'tools',
    reason: 'Refreshes the phone-side mock briefing data.',
    expect: [quiet(), ui('tools-weather-summary', 'Weather: Seoul')],
  },
  {
    action: 'action-tools-mock-show-briefing',
    tab: 'tools',
    prerequisites: [g2Ready],
    expect: [drew(), g2(0xe0, 0, { field: 3 }), ui('tools-feedback-ok', 'Shown on G2 glasses: Today')],
  },
  {
    action: 'action-tools-mock-translate',
    tab: 'tools',
    reason: 'A phone-side mock translation.',
    expect: [quiet(), ui('tools-translation-result', 'EN: ')],
  },
  {
    action: 'action-tools-send-text-to-glasses',
    tab: 'tools',
    prerequisites: [g2Ready],
    expect: [drew(), g2(0xe0, 0, { field: 3 }), ui('tools-feedback-ok', 'Shown on G2 glasses: Even Companion')],
  },
  {
    action: 'action-tools-start-ble-bridge',
    tab: 'tools',
    reason: 'Starts the on-device ADB socket bridge; it opens a local socket and sends no GATT traffic.',
    expect: [quiet(), ui('tools-bridge-state', 'Running')],
    ios: {
      outcome: 'unavailable_on_platform',
      tap: false,
      reason: 'The ADB BLE bridge needs Android; iOS has no adb.',
      expect: [quiet(), ui('tools-bridge-unavailable', 'ADB BLE bridge needs Android')],
    },
    node: {
      outcome: 'unavailable_on_platform',
      tap: false,
      reason: 'The Node test renderer has no EvenAdbBridge native module.',
      expect: [quiet(), ui('tools-bridge-unavailable', 'ADB BLE bridge needs Android')],
    },
  },
  {
    action: 'action-tools-stop-ble-bridge',
    tab: 'tools',
    reason: 'Stops the on-device ADB socket bridge.',
    expect: [quiet(), ui('tools-bridge-state', 'Stopped')],
    ios: {
      outcome: 'unavailable_on_platform',
      tap: false,
      reason: 'The ADB BLE bridge needs Android; iOS has no adb, so the bridge stays stopped.',
      expect: [quiet(), ui('tools-bridge-state', 'Stopped'), ui('tools-bridge-unavailable', 'ADB BLE bridge needs Android')],
    },
    node: {
      outcome: 'unavailable_on_platform',
      tap: false,
      reason: 'The Node test renderer has no EvenAdbBridge native module, so the bridge stays stopped.',
      expect: [quiet(), ui('tools-bridge-state', 'Stopped'), ui('tools-bridge-unavailable', 'ADB BLE bridge needs Android')],
    },
  },
];

const settingsAck = (label) => ui('settings-last-ack', `${label} saved`);
const infoFromApp = (path, equals) => g2(0x09, 1, { field: 3, path: [3, ...path], ...(equals === undefined ? {} : { equals }) });

const settings = [
  {
    action: 'action-settings-g2-set-brightness',
    tab: 'settings',
    steps: [{ type: ['settings-brightness-input', '37'] }],
    expect: [infoFromApp([1, 2], 37), settingsAck('G2_BRIGHTNESS_TX')],
  },
  { action: 'action-settings-g2-set-auto-brightness', tab: 'settings', expect: [infoFromApp([1]), settingsAck('G2_AUTO_BRIGHTNESS_TX')] },
  { action: 'action-settings-g2-set-silent-mode', tab: 'settings', expect: [infoFromApp([6]), settingsAck('G2_SILENT_TX')] },
  { action: 'action-settings-g2-set-wear-detection', tab: 'settings', expect: [infoFromApp([5]), settingsAck('G2_WEAR_TX')] },
  { action: 'action-settings-g2-set-head-up', tab: 'settings', expect: [infoFromApp([4]), settingsAck('G2_HEADUP_TX')] },
  { action: 'action-settings-g2-set-head-up-calibration', tab: 'settings', expect: [infoFromApp([4]), settingsAck('G2_HEADUP_CAL_TX')] },
  {
    action: 'action-settings-g2-set-x-coordinate',
    tab: 'settings',
    steps: [{ type: ['settings-x-input', '7'] }],
    expect: [infoFromApp([3, 1], 7), settingsAck('G2_X_COORD_TX')],
  },
  {
    action: 'action-settings-g2-set-y-coordinate',
    tab: 'settings',
    steps: [{ type: ['settings-y-input', '4'] }],
    expect: [infoFromApp([2, 1], 4), settingsAck('G2_Y_COORD_TX')],
  },
  {
    action: 'action-settings-g2-set-app-page',
    tab: 'settings',
    steps: [{ type: ['settings-app-page-input', '3'] }],
    expect: [infoFromApp([7, 1], 3), settingsAck('G2_APP_PAGE_TX')],
  },
  { action: 'action-settings-g2-set-shortcut-glasses', tab: 'settings', expect: [infoFromApp([13, 1, 2], 1), settingsAck('G2_SHORTCUT_GLASSES_TX')] },
  { action: 'action-settings-g2-set-shortcut-ring', tab: 'settings', expect: [infoFromApp([13, 2, 1], 1), settingsAck('G2_SHORTCUT_RING_TX')] },
  { action: 'action-settings-g2-set-dominant-hand', tab: 'settings', expect: [infoFromApp([11, 1], 1), settingsAck('G2_DOMINANT_HAND_TX')] },
  { action: 'action-settings-g2-set-universe', tab: 'settings',
    // The firmware does not report its formats, so Apply stays off until each one is chosen.
    steps: [['unit', 'Imperial'], ['distance', 'Miles'], ['time', '12-hour'], ['date', 'DD/MM/YYYY'], ['temperature', 'Fahrenheit (°F)']]
      .flatMap(([field, option]) => [{ tap: `settings-${field}-field` }, { tap: `picker-option:${option}` }]),
    expect: [infoFromApp([9, 1], 1), infoFromApp([9, 2], 1), infoFromApp([9, 3], 1),
      infoFromApp([9, 4], 2), infoFromApp([9, 5], 2), settingsAck('G2_UNIVERSE_TX')],
    node: {
      steps: ['unit-option-1', 'distance-option-1', 'time-option-1', 'date-option-2', 'temperature-option-2']
        .map(option => ({ tap: `settings-${option}` })),
    },
  },
  { action: 'action-settings-g2-send-ring-info', tab: 'settings', expect: [g2(0x80, 6, { field: 5 }), ui('settings-feedback-ok', 'RING_INFO sent')] },
];

const openConsolePage = [
  { tap: 'action-console-g2-even-hub-show', unless: ui('console-page-state', 'EvenHub page open') },
  { waitUi: 'console-page-state', contains: 'EvenHub page open' },
];

const consoleTab = [
  { action: 'action-console-g2-even-hub-show', tab: 'console', expect: [drew(), g2(0xe0, 0, { field: 3 }), ui('console-page-state', 'EvenHub page open')] },
  { action: 'action-console-g2-even-hub-update', tab: 'console', prerequisites: openConsolePage, steps: [{ type: ['console-display-body', 'Updated body'] }], expect: [drew(), g2(0xe0, 5, { field: 9 }), ui('console-feedback-ok', 'Display updated')] },
  { action: 'action-console-g2-even-hub-close', tab: 'console', prerequisites: openConsolePage, expect: [state('g2.display_on', false), g2(0xe0, 9, { field: 11 }), ui('console-page-state', 'EvenHub page closed')] },
  { action: 'action-console-g2-refresh-config', tab: 'console', expect: [g2(0x09, 2, { field: 4 }), ui('console-feedback-ok', 'Settings refreshed')] },
  { action: 'action-console-g2-send-heartbeat-now', tab: 'console', expect: [g2(0x80, 14), ui('console-feedback-ok', 'Heartbeat sent')] },
  {
    action: 'action-console-g2-send-raw',
    tab: 'console',
    steps: [{ type: ['console-raw-hex-input', '0102030405060708'] }],
    expect: [raw('g2_r', '5401', '0102030405060708'), ui('console-raw-status', 'raw to G2')],
  },
  {
    action: 'action-console-ring-send-raw',
    tab: 'console',
    // A whole firmware version request. Bytes that start with anything but 00 open a multi-packet
    // message, and the ring then reads the next command as its end.
    steps: [{ type: ['console-raw-hex-input', RING_VERSION_REQUEST] }],
    expect: [raw('r1', 'BAE80012', RING_VERSION_REQUEST), r1(1, 0, 2), ui('console-raw-status', 'raw to R1')],
  },
  { action: 'action-console-ring-time-sync', tab: 'console', expect: [r1(1, 0, 5), ui('console-feedback-ok', 'R1 time sync sent')] },
  { action: 'action-console-ring-read-config', tab: 'console', expect: [r1(1, 0, 14), r1(1, 0, 15), ui('console-feedback-ok', 'R1 settings requests sent')] },
  { action: 'action-console-ring-start-hrv', tab: 'console', expect: [r1(2, 4, 4), ui('console-feedback-ok', 'R1 HRV init sent')] },
  {
    action: 'action-console-ring-bind-to-glasses',
    prerequisites: [g2Ready, { ensure: 'g2-left' }, ringReady],
    tab: 'console',
    expect: [r1(1, 0, 10), ui('console-feedback-ok', 'R1 firmware confirmed modeled binding')],
  },
  {
    action: 'action-console-clear-logs',
    tab: 'console',
    reason: 'Clears the phone-side log.',
    // Heartbeat logs keep arriving, so the proof is a drop from hundreds of entries to under 100.
    steps: [{ waitUi: 'console-log-count', contains: /total \d{3,}/ }],
    expect: [quiet(), ui('console-log-count', /total \d{1,2}$/)],
    prerequisites: [ringReady],
    whenFiltered: {
      steps: [{ waitUi: 'console-log-count', contains: /total \d{2,}/ }],
      expect: [quiet(), ui('console-log-count', /total \d$/)],
    },
  },
];

const NODE_NO_FIRMWARE = 'The Node driver injects an empty firmware cache, so the pinned bundle is missing and the update stops before any transfer.';

const startRingDfu = [
  { ...ringReady, unless: state('r1.dfu.active', true) },
  { tap: 'action-glassapps-r1-firmware-update-latest', unless: state('r1.dfu.active', true) },
  { waitUi: 'apps-section-firmware', contains: 'R1 DFU: transferring (data)', timeoutMs: 60_000 },
];

/**
 * Link-changing actions run last, each with the links it needs restored first. The firmware
 * transfers run after every ring and G2 action because a started DFU leaves the ring in its
 * bootloader; clear-ota-state then cancels both transfers mid-flight, and offline pairing, which
 * cannot finish with the ring in its bootloader, is cancelled while it runs.
 */
const destructive = [
  {
    action: 'action-dashboard-disconnect-ring',
    tab: 'status',
    steps: [ringReady],
    expect: [bridge('disconnect', 'r1'), ui('state-r1', 'Ring R1: disconnected')],
  },
  {
    action: 'action-settings-ring-unpair',
    tab: 'settings',
    steps: [ringReady, g2Ready],
    then: confirm,
    expect: [g2(0x80, 9, { field: 8 }), bridge('disconnect', 'r1'), ui('settings-feedback-ok', 'R1 unpair requested')],
  },
  {
    action: 'action-tools-g2-unpair-ring',
    tab: 'tools',
    steps: [ringReady, g2Ready],
    then: toolsConfirm,
    expect: [g2(0x80, 9, { field: 8 }), ui('tools-feedback-ok', 'R1 unpair requested')],
  },
  {
    action: 'action-settings-g2-quick-restart',
    tab: 'settings',
    steps: [g2Ready],
    then: confirm,
    expect: [g2(0x80, 15), restarted('g2'), ui('settings-feedback-ok', 'Quick restart G2 sent')],
  },
  {
    action: 'action-settings-g2-unpair-glasses',
    tab: 'settings',
    steps: [g2Ready],
    then: confirm,
    expect: [g2(0x80, 9, { field: 8, path: [8, 1], equals: 1, answered: true }), ui('settings-feedback-ok', 'G2 unpair command sent')],
  },
  {
    action: 'action-settings-g2-restore-factory',
    tab: 'settings',
    steps: [g2Ready],
    then: confirm,
    expect: [g2(0x80, 13), restarted('g2'), ui('settings-feedback-ok', 'Factory reset G2 sent')],
  },
  {
    action: 'action-glassapps-r1-firmware-update-latest',
    tab: 'apps',
    section: 'firmware',
    steps: [ringReady],
    // The full 619 KB image takes minutes on the emulated ring; the entry proves the Secure DFU
    // data phase is running and clear-ota-state cancels it.
    timeoutMs: 60_000,
    expect: [
      bridge('disconnect', 'r1'),
      raw('r1', '8EC90001'),
      raw('r1', '8EC90002'),
      state('r1.dfu.active', true),
      sectionText('firmware', 'R1 DFU: transferring (data)'),
    ],
    node: {
      outcome: 'unavailable_on_platform',
      reason: NODE_NO_FIRMWARE,
      expect: [bridge('disconnect', 'r1'), sectionText('firmware', 'R1 DFU: failed')],
    },
  },
  {
    action: 'action-glassapps-g2-firmware-update-latest',
    tab: 'apps',
    section: 'firmware',
    steps: [g2Ready],
    timeoutMs: 60_000,
    expect: [
      bridge('disconnect', 'g2_r'),
      raw('g2_l', '0001'),
      state('g2.ota.active', true),
      sectionText('firmware', 'G2 OTA: transferring'),
    ],
    node: {
      outcome: 'unavailable_on_platform',
      reason: NODE_NO_FIRMWARE,
      expect: [bridge('disconnect', 'g2_r'), sectionText('firmware', 'G2 OTA: failed')],
    },
  },
  {
    action: 'action-glassapps-clear-ota-state',
    tab: 'apps',
    section: 'firmware',
    reason: 'Cancels both running transfers, which closes their firmware links, and returns them to idle.',
    prerequisites: [
      ...startRingDfu,
      // During an update of the left lens the firmware leaves the right one unanswered.
      { ...g2Ready, unless: state('g2.ota.active', true) },
      { tap: 'action-glassapps-g2-firmware-update-latest', unless: state('g2.ota.active', true) },
      { waitUi: 'apps-section-firmware', contains: 'G2 OTA: transferring', timeoutMs: 60_000 },
    ],
    timeoutMs: 20_000,
    expect: [bridge('disconnect', 'r1'), bridge('disconnect', 'g2_l'), sectionText('firmware', 'idle (idle)')],
    node: {
      reason: 'No transfer is running on Node, so clearing only resets the phone-side state.',
      expect: [quiet(), sectionText('firmware', 'idle (idle)')],
      prerequisites: [],
    },
  },
  {
    action: 'action-devices-cancel-offline-pairing',
    tab: 'devices',
    // The cancelled DFU left the ring in its bootloader, so pairing cannot finish and is still
    // running when the cancel lands; against two healthy devices it completes before a native
    // driver's second tap and disables the cancel button. Pairing either still scans for the ring
    // (the cancel stops the scan) or has started the failing ring connect and stopped the scan
    // itself (observed both ways), so the check is that no scan runs through the window after the
    // cancel. In the second case that holds before the tap, and only "Canceled" proves the cancel.
    steps: [g2Ready, { tab: 'devices' }, { tap: 'action-devices-start-offline-pairing' }, { waitUi: 'offline-pairing-status', contains: 'Connecting' }],
    whenFiltered: {
      steps: [
        g2Ready,
        { tab: 'devices' },
        { tap: 'action-devices-start-offline-pairing' },
        { waitEnabled: 'action-devices-cancel-offline-pairing' },
      ],
    },
    expect: [scanStopped(), ui('offline-pairing-status', 'Canceled')],
    node: {
      // The Node driver taps cancel before the first 400 ms pairing tick, while the scan still runs.
      steps: [{ tap: 'action-devices-start-offline-pairing' }],
      whenFiltered: { steps: [{ tap: 'action-devices-start-offline-pairing' }] },
      expect: [bridge('scan_stop'), ui('offline-pairing-status', 'Canceled')],
    },
  },
  {
    action: 'action-dashboard-disconnect-g2',
    tab: 'status',
    steps: [g2Ready],
    expect: [bridge('disconnect', 'g2_r'), ui('state-g2-r', 'G2 right: disconnected')],
  },
];

export const entries = [
  ...devices,
  ...withPrerequisites(status, g2Ready),
  ...withPrerequisites(ai, g2Ready),
  ...glassApps.map((entry) => ({
    ...entry,
    prerequisites: [
      ...(entry.action.startsWith('action-glassapps-r1-') || entry.action.startsWith('action-glassapps-ring-') ? [ringReady] : [g2Ready]),
      ...(/^action-glassapps-g2-(translate|transcribe|conversate)-/.test(entry.action) ? [{ ensure: 'g2-left' }] : []),
      ...(entry.prerequisites ?? []),
    ],
  })),
  ...tools,
  ...withPrerequisites(settings, g2Ready),
  ...consoleTab.map((entry) => ({
    ...entry,
    prerequisites: [
      ...(entry.action.startsWith('action-console-g2-') ? [g2Ready] : []),
      ...(entry.action.startsWith('action-console-ring-') ? [ringReady] : []),
      ...(entry.prerequisites ?? []),
    ],
  })),
  ...destructive,
];
