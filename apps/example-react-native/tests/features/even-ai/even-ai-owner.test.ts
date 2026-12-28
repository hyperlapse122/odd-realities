import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import {
  EvenAiCmd,
  sha256Hex,
  EvenAiEventType,
  EvenAiHistoryDirection,
  EvenAiHistoryPacketType,
  EvenAiProto,
  EvenAiSkill,
  EvenAiSkillFeature,
  EvenAiStatus,
  EvenAiVad,
  EvenHubCmd,
  EvenHubProto,
  G2Sid,
  MockBackend,
  ProtoWriter,
  type EvenAiHistoryRecord,
  type EvenAiSkillInfo,
} from '@hyperlapse122/odd-realities-protocol';

import { createEvenLc3, type EvenLc3Api } from '@hyperlapse122/odd-realities-lc3/pure';
import { createAiScreenPresenter } from '../../../src/features/even-ai/presenter';
import { createStubActions } from './presenter-fixture';
import {
  FIXED_EPOCH_MS,
  OwnerHarness,
  flushMicrotasks,
  makeAutoHubTimings,
  type HarnessOptions,
} from './harness';
import { createHostLc3Native, type HostLc3Native } from '../../../../../packages/lc3/tests/host-lc3-bridge';
import type { EvenAiTimings } from '../../../src/features/even-ai/owner';
import { drawAcrossWraparound, holdEveryMagic } from '../../session/magic-fixtures';
import { waitFor } from '../../support/wait';

const fixtureRoot = resolve(__dirname, '../../../../../packages/lc3/fixtures');
const valid204Fixture = JSON.parse(readFileSync(join(fixtureRoot, 'valid-packet-204.json'), 'utf8'));
const valid205Fixture = JSON.parse(readFileSync(join(fixtureRoot, 'valid-packet-205.json'), 'utf8'));
const expectedDecode = JSON.parse(readFileSync(join(fixtureRoot, 'expected-decode.json'), 'utf8'));
const packet204 = Uint8Array.from(Buffer.from(valid204Fixture.packetBase64, 'base64'));
const packet205 = Uint8Array.from(Buffer.from(valid205Fixture.packetBase64, 'base64'));

let bridge: HostLc3Native;
let decoder: EvenLc3Api;
const harnesses: OwnerHarness[] = [];

beforeAll(() => {
  bridge = createHostLc3Native();
  decoder = createEvenLc3(bridge, 'android');
});

afterAll(async () => {
  await bridge.dispose();
});

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.cleanup();
  }
});

function makeHarness(
  options: Omit<HarnessOptions, 'timings'> & { readonly timings?: Partial<EvenAiTimings> } = {},
): OwnerHarness {
  const harness = new OwnerHarness({
    autoHub: true,
    ...options,
    decoder: options.decoder ?? decoder,
    timings: makeAutoHubTimings(options.timings),
  });
  harnesses.push(harness);
  return harness;
}

function vadPacket(status: number): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, EvenAiCmd.VAD_INFO);
  writer.intAlways(2, 4);
  const body = new ProtoWriter();
  body.intAlways(1, status);
  writer.message(4, body.toByteArray());
  writer.intAlways(14, 7);
  return writer.toByteArray();
}

function historyRecord(overrides: Partial<EvenAiHistoryRecord> = {}): EvenAiHistoryRecord {
  return {
    createdAtUtcS: 1700000000n,
    ask: {
      cmdCnt: 0,
      streamEnable: 0,
      textMode: 0,
      text: 'Device question',
      errorCode: 0,
      replaceFrom: 0,
      turnId: 5n,
      id: 9007199254740993n,
    },
    reply: {
      cmdCnt: 0,
      streamEnable: 1,
      textMode: 0,
      text: 'Device answer',
      errorCode: 0,
      fTextEnd: 1,
      turnId: 5n,
      id: 9007199254740995n,
    },
    skill: null,
    prompt: null,
    agentSwitchInfo: null,
    ...overrides,
  };
}

function historyDeletePayload(options: {
  readonly magic: number;
  readonly sessionId: number;
  readonly recordId?: bigint;
  readonly createdAtUtcS?: bigint;
  readonly topicId?: bigint;
  readonly startAtUtcS?: bigint;
  readonly endAtUtcS?: bigint;
}): Uint8Array {
  const root = new ProtoWriter();
  root.intAlways(1, EvenAiCmd.HISTORY);
  root.intAlways(2, options.magic);
  const history = new ProtoWriter();
  history.intAlways(1, 0);
  if (options.recordId !== undefined) {
    const deleteRecord = new ProtoWriter();
    deleteRecord.int64Always(1, options.recordId);
    deleteRecord.int64Always(2, options.createdAtUtcS ?? 0n);
    history.message(6, deleteRecord.toByteArray());
  }
  if (options.topicId !== undefined) {
    const deleteTopic = new ProtoWriter();
    deleteTopic.int64Always(1, options.topicId);
    deleteTopic.int64Always(2, 0n);
    deleteTopic.int64Always(3, options.startAtUtcS ?? 0n);
    deleteTopic.int64Always(4, options.endAtUtcS ?? 0n);
    deleteTopic.intAlways(5, 1);
    history.message(8, deleteTopic.toByteArray());
  }
  root.message(16, history.toByteArray());
  root.intAlways(14, options.sessionId);
  return root.toByteArray();
}

describe('EvenAiOwner', () => {
  it('publishes immutable feature state and configures voice wake once per G2 generation', async () => {
    const harness = makeHarness();
    const initial = harness.state();
    expect(initial.active).toBe(false);
    expect(initial.voiceEnabled).toBe(false);
    expect(harness.host.getSnapshot().features.ai).toBe(initial);
    expect(Object.isFrozen(harness.host.getSnapshot().features)).toBe(true);

    await harness.owner.onG2Ready();
    await flushMicrotasks();
    const afterReady = harness.state();
    expect(afterReady).not.toBe(initial);
    expect(afterReady.voiceEnabled).toBe(true);
    expect(afterReady.busy.voiceWake).toBe(false);
    const configs = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.CONFIG);
    expect(configs).toHaveLength(1);
    expect(configs[0]?.config).toMatchObject({
      voiceSwitch: 0,
      streamSpeed: 1,
      duplexMode: 0,
      streamEnable: 1,
      autoExitTimeoutS: 30,
    });
    expect(configs[0]?.sessionId).toBe(1);

    await harness.owner.onG2Ready();
    expect(harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.CONFIG)).toHaveLength(1);

    await harness.owner.setVoiceWake(false);
    const afterDisable = harness.state();
    expect(afterDisable.voiceEnabled).toBe(false);
    expect(afterDisable).not.toBe(afterReady);
    const disabledConfigs = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.CONFIG);
    expect(disabledConfigs).toHaveLength(2);
    expect(disabledConfigs[1]?.config?.voiceSwitch).toBe(1);
  });

  it('clears an orphaned dual-firmware wake once before configuring the new phone session', async () => {
    const harness = makeHarness({
      capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: true, g2LeftMic: true, g2Ota: true, r1Dfu: true },
    });
    await harness.owner.onG2Ready();
    await harness.owner.onG2Ready();
    const packets = harness.evenAiSent();
    expect(packets.map((packet) => packet.commandId)).toEqual([EvenAiCmd.CTRL, EvenAiCmd.CONFIG]);
    expect(packets[0]?.ctrl?.status).toBe(EvenAiStatus.EXIT);
  });

  it('requires a firmware-originated wake on Renode instead of fabricating a session', async () => {
    const harness = makeHarness({ capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: false, g2LeftMic: true, g2Ota: true, r1Dfu: true } });
    await harness.owner.simulateHeyEven();
    expect(harness.state().active).toBe(false);
    expect(harness.state().error).toContain('emulator');
    expect(harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.CTRL)).toHaveLength(0);
  });

  it('keeps native Even AI on the lens during a dual-firmware wake', async () => {
    const harness = makeHarness({
      capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: true, g2LeftMic: true, g2Ota: true, r1Dfu: true },
      timings: { heartbeatIntervalMs: 10 },
    });
    harness.emitEvenAi(EvenAiProto.ctrl(3, EvenAiStatus.WAKE_UP, 3045033448, 1, 1));
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.HEARTBEAT && packet.sessionId === 3045033448));
    expect(harness.evenHubSent()).toHaveLength(0);
    expect(harness.state().mic.streaming).toBe(false);
  });

  it('runs wake setup through correlated EvenHub page/audio acks and stops on exit', async () => {
    const harness = makeHarness({ timings: { heartbeatIntervalMs: 10 } });
    await harness.owner.simulateHeyEven();
    const active = harness.state();
    expect(active.active).toBe(true);
    expect(active.status).toBe('Invoked — listening');
    expect(active.trigger).toBe('Hey Even (voice)');
    expect(active.lastEvent).toBe('WAKE_UP (Hey Even (voice))');
    expect(active.sessionId).toBe(2);

    await waitFor(() => harness.state().mic.armed && harness.state().pageOpen);
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.HEARTBEAT));
    const aiPackets = harness.evenAiSent();
    const wake = aiPackets.find((packet) => packet.commandId === EvenAiCmd.CTRL);
    expect(wake?.ctrl).toMatchObject({ status: EvenAiStatus.WAKE_UP, triggerSource: 1, displayLayer: 1 });
    expect(wake?.sessionId).toBe(2);
    expect(aiPackets.some((packet) => packet.commandId === EvenAiCmd.CONFIG && packet.config?.voiceSwitch === 0)).toBe(true);
    const hub = harness.evenHubSent();
    expect(hub.some((event) => event.cmd === EvenHubCmd.CREATE_PAGE)).toBe(true);
    expect(hub.some((event) => event.cmd === EvenHubCmd.AUDIO_CTR && event.magic > 0)).toBe(true);
    const heartbeat = aiPackets.find((packet) => packet.commandId === EvenAiCmd.HEARTBEAT);
    expect(heartbeat?.heartbeat?.hbCnt).toBe(1);
    expect(heartbeat?.sessionId).toBe(2);

    await harness.owner.exit();
    const exited = harness.state();
    expect(exited.active).toBe(false);
    expect(exited.status).toBe('Ended');
    expect(exited.mic.streaming).toBe(false);
    expect(exited.mic.armed).toBe(false);
    expect(exited.busy.exit).toBe(false);
    const exitPackets = harness.evenAiSent();
    expect(exitPackets.some((packet) => packet.commandId === EvenAiCmd.CTRL && packet.ctrl?.status === EvenAiStatus.EXIT)).toBe(true);
    expect(harness.logs.some((log) => log.label === 'EVENAI_WAKE')).toBe(true);
    expect(harness.logs.some((log) => log.label === 'EVENAI_END')).toBe(true);
    await flushMicrotasks();
  });

  it('does not send exit again when the session has already ended', async () => {
    const harness = makeHarness();
    await harness.owner.simulateHeyEven();
    await harness.owner.exit();
    const sent = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.CTRL && packet.ctrl?.status === EvenAiStatus.EXIT).length;
    await harness.owner.exit();
    expect(harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.CTRL && packet.ctrl?.status === EvenAiStatus.EXIT)).toHaveLength(sent);
    expect(harness.state().active).toBe(false);
  });

  it('answers questions with local MockBackend, explicit clock, split UTF-8 chunks and local history', async () => {
    const harness = makeHarness();
    const question = 'What time is it?';
    await harness.owner.askMock(question);
    await waitFor(
      () => harness.state().lastAnswer !== null && !harness.state().busy.ask && harness.state().historyRecords.length > 0,
    );
    const expected = MockBackend.aiAnswer(question, '', FIXED_EPOCH_MS, 0);
    const state = harness.state();
    expect(state.active).toBe(true);
    expect(state.lastQuestion).toBe(question);
    expect(state.lastAnswer).toBe(expected);
    expect(state.lastReplyTurnId).toBe(1n);
    expect(state.status).toBe('Idle (response complete)');
    const packets = harness.evenAiSent();
    const ask = packets.find((packet) => packet.commandId === EvenAiCmd.ASK_INFO);
    expect(ask?.ask?.text).toBe(question);
    expect(ask?.sessionId).toBe(2);
    expect(ask?.ask?.turnId).toBe(state.lastReplyTurnId);
    harness.emitEvenAi(EvenAiProto.reply(9, 2, 'Delayed demo', 0, 1, 0, 1, ask?.ask?.turnId, 9n, 7));
    expect(harness.state().lastAnswer).toBe(expected);
    expect(harness.state().error).toBeNull();
    expect(packets.some((packet) => packet.commandId === EvenAiCmd.ANALYSE_INFO)).toBe(true);
    const replies = packets.filter((packet) => packet.commandId === EvenAiCmd.REPLY_INFO);
    expect(replies.length).toBeGreaterThanOrEqual(1);
    expect(replies[replies.length - 1]?.reply).toMatchObject({
      fTextEnd: 1,
      turnId: 1n,
      streamEnable: 1,
    });
    const latest = state.historyRecords[0];
    expect(latest?.ask).toBe(question);
    expect(latest?.reply).toBe(expected);
    expect(latest?.createdAtUtcS).toBe(BigInt(Math.floor(FIXED_EPOCH_MS / 1000)));
    expect(latest?.replyId).toBeGreaterThan(latest?.askId ?? 0n);
    expect(latest?.stableId).toBe(latest?.replyId);
    const logBlob = JSON.stringify(harness.logs);
    expect(logBlob.includes(question)).toBe(false);
    expect(harness.logs.some((log) => log.label === 'AI_ASK' && log.redacted)).toBe(true);
    expect(harness.logs.some((log) => log.label === 'AI_ASK' && log.hex === '[redacted]')).toBe(true);

    harness.clearWrites();
    const longQuestion = `Please answer a long question ${'x'.repeat(560)}`;
    await harness.owner.askMock(longQuestion);
    await waitFor(
      () => harness.state().lastQuestion === longQuestion && !harness.state().busy.ask && harness.state().lastAnswer !== null,
    );
    const longAnswer = MockBackend.aiAnswer(longQuestion, '', FIXED_EPOCH_MS, 0);
    expect(harness.state().lastAnswer).toBe(longAnswer);
    const longReplies = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.REPLY_INFO);
    expect(longReplies.length).toBeGreaterThan(1);
    expect(longReplies.map((packet) => packet.reply?.cmdCnt)).toEqual(
      longReplies.map((_packet, index) => index),
    );
    expect(longReplies[longReplies.length - 1]?.reply?.fTextEnd).toBe(1);
    expect(harness.state().historyRecords[0]?.reply).toBe(longAnswer);
  });

  it('handles VAD, prompt, reply, config, ask, comm errors and ctrl exit from device', async () => {
    const harness = makeHarness();
    harness.emitEvenAi(EvenAiProto.ctrl(3, EvenAiStatus.WAKE_UP, 7, 2, 1));
    await waitFor(() => harness.state().mic.armed);
    expect(harness.state().trigger).toBe('Long press');

    harness.emitEvenAi(vadPacket(EvenAiVad.START));
    expect(harness.state().status).toBe('Voice detected (VAD start)');
    expect(harness.state().lastEvent).toBe('VAD_START');
    harness.emitEvenAi(vadPacket(EvenAiVad.TIMEOUT));
    expect(harness.state().status).toBe('Input timed out (VAD timeout)');
    expect(harness.state().lastEvent).toBe('VAD_TIMEOUT');

    harness.emitEvenAi(EvenAiProto.prompt(1, 7, 7, 5n, 6n));
    expect(harness.state().error).toBe('ASR server error');
    expect(harness.state().status).toBe('ASR server error');

    harness.emitEvenAi(EvenAiProto.reply(1, 7, 'Hel', 0, 1, 0, 0, 5n, 9007199254740993n));
    expect(harness.state().lastAnswer).toBe('Hel');
    expect(harness.state().status).toBe('Streaming response');
    harness.emitEvenAi(EvenAiProto.reply(2, 7, 'lo', 1, 1, 0, 1, 5n, 9007199254740995n));
    expect(harness.state().lastAnswer).toBe('Hello');
    expect(harness.state().lastReplyTurnId).toBe(5n);
    expect(harness.state().status).toBe('Idle (response complete)');

    harness.emitEvenAi(EvenAiProto.ask(4, 7, 'Device ASR text'));
    expect(harness.state().lastQuestion).toBe('Device ASR text');

    harness.emitEvenAi(
      EvenAiProto.config(1, 1, 1, 0, 1, 30, 7),
    );
    expect(harness.state().voiceEnabled).toBe(false);
    harness.emitEvenAi(
      EvenAiProto.config(2, 0, 1, 0, 1, 30, 7),
    );
    expect(harness.state().voiceEnabled).toBe(true);

    const comm = new ProtoWriter();
    comm.intAlways(1, 161);
    comm.intAlways(2, 10);
    const commBody = new ProtoWriter();
    commBody.intAlways(1, 5);
    comm.message(12, commBody.toByteArray());
    comm.intAlways(14, 7);
    harness.emitEvenAi(comm.toByteArray());
    expect(harness.state().error).toBe('EvenAI response error 5');

    harness.clearWrites();
    harness.emitEvenAi(EvenAiProto.event(11, 7, EvenAiEventType.HOME_REQUEST));
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.HOME));
    const homePacket = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.HOME);
    expect(homePacket?.home?.greeting).toBe('How can I help?');
    expect(homePacket?.home?.suggestions).toHaveLength(3);

    harness.emitEvenAi(EvenAiProto.ctrl(9, EvenAiStatus.EXIT, 7));
    expect(harness.state().active).toBe(false);
    expect(harness.state().status).toBe('Ended from glasses');
    expect(harness.state().mic.streaming).toBe(false);
  });

  it('migrates skill UI models with 64-bit IDs and action confirm/cancel/timeout events', async () => {
    const harness = makeHarness();
    const skillInfo: EvenAiSkillInfo = {
      streamEnable: 1,
      skillId: EvenAiSkill.CALENDAR,
      skillParam: 2,
      text: 'Calendar',
      errorCode: 0,
      fTextEnd: 1,
      skillInstanceId: 555,
      actionUi: {
        primaryText: 'Check calendar',
        secondaryText: 'Today',
        actions: [
          { actionId: 1, text: 'Open' },
          { actionId: 2, text: 'Cancel' },
        ],
        focusedActionId: 1,
        selectionMode: 1,
        selectedActionIds: [1],
        minSelectionCount: 1,
        maxSelectionCount: 2,
      },
      itemListUi: {
        resultText: '2 events today',
        textList: { items: ['Meeting', 'Lunch'], secondaryTexts: ['10:00', '12:30'] },
        todoList: [{ title: 'Drink water', dueTimeText: 'Today', completed: false }],
        calendarList: [{ title: 'Design review', timeText: '10:00-11:00', locationText: 'Room A' }],
      },
      valueUi: { brightnessPercent: 70, distance: 0, heightLevel: 2, resultText: 'Brightness 70%' },
      featureUi: { feature: EvenAiSkillFeature.TRANSLATE, primaryText: 'Translate', secondaryText: 'Real-time' },
      turnId: 9007199254740997n,
      id: 9007199254740999n,
    };
    harness.emitEvenAi(EvenAiProto.skill(42, 2, skillInfo));
    let state = harness.state();
    const skill = state.selectedSkill;
    expect(skill).not.toBeNull();
    expect(skill?.instanceId).toBe(555);
    expect(skill?.skillName).toBe('Calendar');
    expect(skill?.turnId).toBe(9007199254740997n);
    expect(skill?.id).toBe(9007199254740999n);
    expect(skill?.actions).toEqual([[1, 'Open'], [2, 'Cancel']]);
    expect(skill?.textItems).toEqual(['Meeting', 'Lunch']);
    expect(skill?.secondaryTexts).toEqual(['10:00', '12:30']);
    expect(skill?.todoItems).toEqual([['Drink water', false]]);
    expect(skill?.calendarItems).toEqual(['Design review / 10:00-11:00 / Room A']);
    expect(skill?.brightnessPercent).toBe(70);
    expect(skill?.featureName).toBe('Translate');
    expect(state.status).toBe('Skill UI: Calendar (#555)');

    harness.emitEvenAi(
      EvenAiProto.skill(43, 2, {
        skillId: EvenAiSkill.NONE,
        skillInstanceId: 555,
        text: '',
        actionUi: {
          primaryText: '',
          secondaryText: '',
          actions: [],
          focusedActionId: 0,
          selectionMode: 0,
          selectedActionIds: [],
          minSelectionCount: 0,
          maxSelectionCount: 0,
        },
      }),
    );
    state = harness.state();
    expect(state.selectedSkill?.skillName).toBe('Calendar');
    expect(state.selectedSkill?.text).toBe('Calendar');
    expect(state.selectedSkill?.actions).toHaveLength(2);
    expect(state.skills).toHaveLength(1);

    harness.emitEvenAi(EvenAiProto.skillActionConfirm(1, 2, 555, [1, 2]));
    state = harness.state();
    expect(state.selectedSkill?.active).toBe(false);
    expect(state.selectedSkill?.selectedActionIds).toEqual([1, 2]);
    expect(state.skillEvent).toContain('SKILL_ACTION_CONFIRM received #555');
    expect(state.skillEvent).toContain('Open,Cancel');

    harness.emitEvenAi(EvenAiProto.skillActionConfirmTimeout(2, 2, 555));
    expect(harness.state().skillEvent).toContain('SKILL_ACTION_CONFIRM_TIMEOUT received #555');

    harness.emitEvenAi(EvenAiProto.skillActionCancel(3, 2, 555));
    expect(harness.state().skillEvent).toContain('SKILL_ACTION_CANCEL received #555');

    harness.emitEvenAi(EvenAiProto.suggestionConfirm(4, 2, 9));
    expect(harness.state().lastSuggestionId).toBe(9);
    expect(harness.state().skillEvent).toContain('SUGGESTION_CONFIRM received #9');
  });

  it('sends demo skills, confirm/cancel/timeout and suggestion packets and updates state', async () => {
    const harness = makeHarness({ brightness: 72 });
    await harness.owner.sendDemoSkill(EvenAiSkill.BRIGHTNESS);
    let state = harness.state();
    const sentSkill = state.selectedSkill;
    expect(sentSkill?.skillName).toBe('Brightness');
    expect(sentSkill?.brightnessPercent).toBe(72);
    expect(sentSkill?.instanceId).toBe(1001);
    const skillPacket = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.SKILL);
    expect(skillPacket?.skill?.skillId).toBe(EvenAiSkill.BRIGHTNESS);
    expect(skillPacket?.skill?.actionUi?.actions.map((action) => action.text)).toEqual([
      'Brighter',
      'Darker',
      'Auto',
    ]);

    await harness.owner.confirmSkill(1001, [1]);
    state = harness.state();
    expect(state.selectedSkill?.active).toBe(false);
    expect(state.selectedSkill?.selectedActionIds).toEqual([1]);
    expect(state.skillEvent).toContain('SKILL_ACTION_CONFIRM #1001');
    const confirmPacket = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.EVENT && packet.event?.event === EvenAiEventType.SKILL_ACTION_CONFIRM);
    expect(confirmPacket?.event?.skillAction).toEqual({ skillInstanceId: 1001, selectedActionIds: [1] });
    expect(harness.logs.some((log) => log.label === 'EVENAI_SKILL_BRIGHTNESS')).toBe(true);

    await harness.owner.cancelSkill(1001);
    expect(harness.state().skillEvent).toContain('SKILL_ACTION_CANCEL #1001');
    const cancelPacket = harness.evenAiSent().find((packet) => packet.event?.event === EvenAiEventType.SKILL_ACTION_CANCEL);
    expect(cancelPacket?.event?.skillActionCancel?.skillInstanceId).toBe(1001);

    await harness.owner.skillTimeout(1001);
    expect(harness.state().skillEvent).toContain('SKILL_ACTION_CONFIRM_TIMEOUT #1001');
    const timeoutPacket = harness.evenAiSent().find((packet) => packet.event?.event === EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT);
    expect(timeoutPacket?.event?.skillActionConfirmTimeout?.skillInstanceId).toBe(1001);

    await harness.owner.suggestionConfirm(3);
    expect(harness.state().lastSuggestionId).toBe(3);
    expect(harness.state().skillEvent).toContain('SUGGESTION_CONFIRM #3');
    const suggestionPacket = harness.evenAiSent().find((packet) => packet.event?.event === EvenAiEventType.SUGGESTION_CONFIRM);
    expect(suggestionPacket?.event?.suggestionConfirm?.suggestionId).toBe(3);

    await harness.owner.home();
    const home = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.HOME);
    expect(home?.home?.greeting).toBe('How can I help?');
    expect(home?.home?.suggestions.map(([id]) => id)).toEqual([1, 2, 3]);

    await harness.owner.sendEvent(1);
    expect(harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.EVENT && packet.event?.event === 1)).toBe(true);

    await harness.owner.sendDemoSkill(EvenAiSkill.QUICKLIST);
    expect(harness.state().selectedSkill?.skillName).toBe('Quicklist');
    expect(harness.state().selectedSkill?.todoItems.length).toBeGreaterThan(0);
  });

  it('correlates agent menu requests and switch responses by requestId/session with bounded timeouts', async () => {
    const harness = makeHarness({ timeoutMs: 120 });
    await harness.owner.sendAgentMenu();
    expect(harness.state().agents).toEqual(['Even AI', 'Muse', 'Grok Bot', 'Hark Pro', 'Custom agent']);
    const menuPacket = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.AGENT_SYNC);
    expect(menuPacket?.agentMenu).toMatchObject({ revision: 1, currentAgentId: 1 });
    expect(menuPacket?.agentMenu?.items).toHaveLength(5);
    expect(menuPacket?.sessionId).toBe(0);

    harness.clearWrites();
    const selection = harness.owner.selectAgent(2, 'Muse');
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_REQUEST));
    const request = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_REQUEST);
    expect(request?.agentSwitchReq).toMatchObject({ revision: 1, agentId: 2 });
    expect(harness.state().busy.selectAgent).toBe(true);
    const requestId = request?.agentSwitchReq?.requestId ?? 0;
    const sessionId = request?.sessionId ?? 0;
    expect(requestId).toBeGreaterThan(0);

    harness.emitEvenAi(EvenAiProto.agentSwitchResponse(1, sessionId, {
      requestId: requestId + 7,
      result: 0,
      revision: 1,
      currentAgentId: 2,
    }));
    await flushMicrotasks();
    expect(harness.state().busy.selectAgent).toBe(true);

    harness.emitEvenAi(EvenAiProto.agentSwitchResponse(2, 99, {
      requestId,
      result: 0,
      revision: 1,
      currentAgentId: 2,
    }));
    await flushMicrotasks();
    expect(harness.state().busy.selectAgent).toBe(true);
    expect(harness.state().currentAgent).toBe('Even AI');

    harness.emitEvenAi(EvenAiProto.agentSwitchResponse(3, sessionId, {
      requestId,
      result: 0,
      revision: 1,
      currentAgentId: 2,
    }));
    await selection;
    expect(harness.state().busy.selectAgent).toBe(false);
    expect(harness.state().currentAgent).toBe('Muse');
    expect(harness.state().status).toBe('Agent switched: Muse');

    harness.clearWrites();
    const rejected = harness.owner.selectAgent(3, 'Grok Bot');
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_REQUEST));
    const { magic } = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_REQUEST)!;
    // G2 2.5.0.14 answers command 15 with COMM_RSP error 7 for the frame magic.
    harness.emitEvenAi(new ProtoWriter().intAlways(1, 161).intAlways(2, magic).message(12, new Uint8Array([8, 7])).toByteArray());
    await rejected;
    expect(harness.state().error).toContain('This G2 firmware rejected the agent switch (error 7)');
    expect(harness.state().currentAgent).toBe('Muse');

    const timeoutPromise = harness.owner.selectAgent(3, 'Grok Bot');
    await timeoutPromise;
    expect(harness.state().error).toContain('Timed out waiting for Even AI agent switch response');
    expect(harness.state().busy.selectAgent).toBe(false);

    harness.emitEvenAi(
      EvenAiProto.agentMenu(5, 2, {
        revision: 2,
        currentAgentId: 2,
        items: [{ agentId: 2, name: 'Muse' }, { agentId: 3, name: 'Grok Bot' }],
      }, EvenAiCmd.AGENT_SYNC),
    );
    expect(harness.state().agents).toEqual(['Muse', 'Grok Bot']);
    expect(harness.state().currentAgent).toBe('Muse');

    harness.clearWrites();
    harness.emitEvenAi(EvenAiProto.agentMenu(6, 2, {}, EvenAiCmd.AGENT_MENU_REQUEST));
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.AGENT_SYNC));
    expect(harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.AGENT_SYNC)).toBe(true);

    harness.clearWrites();
    harness.emitEvenAi(EvenAiProto.agentSwitchRequest(7, 2, {
      requestId: 44,
      revision: 1,
      agentId: 3,
    }));
    await waitFor(
      () => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_INFO),
    );
    const response = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_RESPONSE);
    const info = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.AGENT_SWITCH_INFO);
    expect(response?.agentSwitchRsp).toEqual({
      requestId: 44,
      result: 0,
      revision: 1,
      currentAgentId: 3,
    });
    expect(info?.agentSwitchInfo?.primaryText).toBe('Grok Bot');
    expect(info?.agentSwitchInfo?.id).toBe(3n);
    expect(harness.state().currentAgent).toBe('Grok Bot');
  });

  it('correlates history page requests, keeps 64-bit IDs, times out bounded and serves local history', async () => {
    const harness = makeHarness({ timeoutMs: 80 });
    const requestPromise = harness.owner.requestHistory(EvenAiHistoryDirection.OLDER);
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.HISTORY));
    const request = harness.evenAiSent().find((packet) => packet.commandId === EvenAiCmd.HISTORY);
    expect(request?.history?.packetType).toBe(EvenAiHistoryPacketType.PAGE_REQUEST);
    expect(request?.history?.pageRequest).toMatchObject({
      requestId: 1,
      direction: EvenAiHistoryDirection.OLDER,
      anchorId: BigInt(Math.floor(FIXED_EPOCH_MS / 1000)),
      maxRecords: 20,
    });
    expect(harness.state().busy.history).toBe(true);
    expect(harness.state().lastHistoryRequestId).toBe(1);

    harness.emitEvenAi(
      EvenAiProto.historyPageItem(2, 1, 99, EvenAiHistoryDirection.OLDER, 0, historyRecord()),
    );
    harness.emitEvenAi(
      EvenAiProto.historyPageItem(2, 99, 1, EvenAiHistoryDirection.OLDER, 0, historyRecord()),
    );
    harness.emitEvenAi(
      EvenAiProto.historyPageEnd(2, 99, 1, EvenAiHistoryDirection.OLDER, undefined, 1, false, false),
    );
    expect(harness.state().historyRecords).toHaveLength(0);
    expect(harness.state().historyStatus).toBe('Request sent: OLDER (requestId=1)');

    const firstRecord = historyRecord();
    const secondRecord = historyRecord({
      createdAtUtcS: 1700000600n,
      ask: { ...firstRecord.ask!, text: 'Second ask', id: 9007199254741001n },
      reply: { ...firstRecord.reply!, text: 'Second reply', id: 9007199254741003n },
    });
    harness.emitEvenAi(
      EvenAiProto.historyPageItem(3, 1, 1, EvenAiHistoryDirection.OLDER, 0, firstRecord, {
        topicId: 77n,
        anchorId: 99n,
        title: 'Conversation topic',
        startAtUtcS: 1000n,
        endAtUtcS: 2000n,
        recordCount: 2,
        timeText: '12-15 10:00',
      }),
    );
    harness.emitEvenAi(
      EvenAiProto.historyPageItem(4, 1, 1, EvenAiHistoryDirection.OLDER, 1, secondRecord),
    );
    harness.emitEvenAi(
      EvenAiProto.historyPageEnd(5, 1, 1, EvenAiHistoryDirection.OLDER, undefined, 2, true, false),
    );
    await requestPromise;
    const state = harness.state();
    expect(state.busy.history).toBe(false);
    expect(state.historyStatus).toBe('Complete: 2 items (status=0, older=true, newer=false)');
    expect(state.historyPageInfo).toBe('requestId=1 dir=2 items=2 older=true newer=false');
    expect(state.historyRecords).toHaveLength(2);
    expect(state.historyRecords[0]?.stableId).toBe(9007199254741003n);
    expect(state.historyRecords[0]?.replyId).toBe(9007199254741003n);
    expect(state.historyRecords[0]?.askId).toBe(9007199254741001n);
    expect(state.historyRecords[0]?.createdAtUtcS).toBe(1700000600n);
    expect(state.historyRecords[1]?.stableId).toBe(9007199254740995n);
    expect(state.historyRecords[1]?.askId).toBe(9007199254740993n);
    expect(state.historyRecords[1]?.topicTitle).toBe('Conversation topic');
    expect(state.historyRecords[1]?.topicId).toBe(77n);
    expect(state.historyRecords[1]?.anchorId).toBe(99n);

    harness.emitEvenAi(historyDeletePayload({
      magic: 6,
      sessionId: 1,
      recordId: 9007199254740995n,
      createdAtUtcS: 1700000000n,
    }));
    expect(harness.state().historyRecords).toHaveLength(1);
    expect(harness.state().historyStatus).toContain('Record deleted id=9007199254740995');

    harness.emitEvenAi(historyDeletePayload({
      magic: 8,
      sessionId: 1,
      topicId: 9n,
      startAtUtcS: 0n,
      endAtUtcS: 2000000000n,
    }));
    expect(harness.state().historyRecords).toHaveLength(0);
    expect(harness.state().historyStatus).toContain('Topic deleted topic=9 (1)');

    const timeoutPromise = harness.owner.requestHistory(EvenAiHistoryDirection.LATEST);
    await timeoutPromise;
    expect(harness.state().busy.history).toBe(false);
    expect(harness.state().error).toContain('Timed out waiting for Even AI history page end');
    expect(harness.state().historyStatus).toContain('Request failed');

    harness.clearWrites();
    await harness.owner.serveLocalHistory();
    const served = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.HISTORY);
    const items = served.filter((packet) => packet.history?.packetType === EvenAiHistoryPacketType.PAGE_ITEM);
    const end = served.find((packet) => packet.history?.packetType === EvenAiHistoryPacketType.PAGE_END);
    expect(items).toHaveLength(3);
    expect(end?.history?.pageEnd).toMatchObject({
      requestId: 3,
      direction: EvenAiHistoryDirection.LATEST,
      status: 0,
      itemCount: 3,
      hasOlder: false,
      hasNewer: false,
    });
    expect(items[0]?.history?.pageItem?.topic?.topicId).toBe(1n);
    expect(items[0]?.history?.pageItem?.record?.ask?.id).toBe(101n);
    expect(items[0]?.history?.pageItem?.record?.reply?.id).toBe(102n);
    expect(items[2]?.history?.pageItem?.record?.reply?.id).toBe(106n);
    expect(harness.state().historyStatus).toBe('Local history sent: 3 items (requestId=3)');

    harness.clearWrites();
    harness.emitEvenAi(EvenAiProto.historyPageRequest(7, 1, 5, EvenAiHistoryDirection.OLDER, 0n, 2));
    await waitFor(() => harness.evenAiSent().some((packet) => packet.commandId === EvenAiCmd.HISTORY && packet.history?.packetType === EvenAiHistoryPacketType.PAGE_END));
    const deviceServed = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.HISTORY);
    expect(deviceServed.filter((packet) => packet.history?.packetType === EvenAiHistoryPacketType.PAGE_ITEM)).toHaveLength(2);
    const deviceEnd = deviceServed.find((packet) => packet.history?.packetType === EvenAiHistoryPacketType.PAGE_END);
    expect(deviceEnd?.history?.pageEnd).toMatchObject({
      requestId: 5,
      direction: EvenAiHistoryDirection.OLDER,
      itemCount: 2,
      hasOlder: false,
      hasNewer: true,
    });
    expect(harness.state().lastHistoryRequestId).toBe(5);
    expect(harness.state().historyStatus).toBe('Local history sent: 2 items (requestId=5)');
  });

  it('starts and stops the microphone for an app utterance and ignores buffered PCM', async () => {
    const harness = makeHarness({ timings: { speechCaptureMs: 200 } });
    await harness.emitMic(packet204);
    await harness.owner.audioStop();
    const staleBytes = harness.owner.getMicStreamSnapshot().pcm.length;
    harness.clearWrites();

    const capture = harness.owner.captureG2Pcm(new AbortController().signal);
    await waitFor(() => harness.state().mic.armed);
    await harness.emitMic(packet205);
    const fresh = harness.owner.getMicStreamSnapshot().pcm.slice(staleBytes);
    expect(fresh.length).toBeGreaterThan(0);
    expect(await capture).toEqual(fresh);
    expect(harness.evenHubSent().filter((packet) => packet.cmd === EvenHubCmd.AUDIO_CTR)).toHaveLength(2);
    expect(harness.state().mic.armed).toBe(false);
  });

  it.each([
    { activation: 'speech capture', alreadyEnabling: false },
    { activation: 'manual start', alreadyEnabling: true },
  ])('captures a full window after the $activation microphone acknowledgment', async ({ alreadyEnabling }) => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 1_000, timings: { speechCaptureMs: 200 } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const start = alreadyEnabling ? harness.owner.audioStart() : undefined;
      const capture = harness.owner.captureG2Pcm(new AbortController().signal);
      void capture.catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      const [page] = harness.evenHubSent();
      expect(page?.cmd).toBe(EvenHubCmd.CREATE_PAGE);
      harness.ackCreatePage(page!.magic);

      await vi.advanceTimersByTimeAsync(250);
      const [, audio] = harness.evenHubSent();
      expect(audio?.cmd).toBe(EvenHubCmd.AUDIO_CTR);
      expect(harness.state().mic.armed).toBe(false);
      harness.ackAudio(audio!.magic, 1);
      await vi.advanceTimersByTimeAsync(0);
      await start;
      expect(harness.state().mic.armed).toBe(true);

      await vi.advanceTimersByTimeAsync(199);
      await harness.emitMic(packet205);
      const fresh = harness.owner.getMicStreamSnapshot().pcm;
      expect(fresh.length).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(1);
      await expect(capture).resolves.toEqual(fresh);
      expect(harness.state().mic.armed).toBe(alreadyEnabling);
      expect(harness.evenHubSent().filter((packet) => packet.cmd === EvenHubCmd.AUDIO_CTR))
        .toHaveLength(alreadyEnabling ? 1 : 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('times out with no fresh audio and leaves an existing microphone stream armed', async () => {
    const harness = makeHarness({ timings: { speechCaptureMs: 25 } });
    await harness.owner.audioStart();
    await harness.emitMic(packet204);
    harness.clearWrites();

    await expect(harness.owner.captureG2Pcm(new AbortController().signal)).rejects.toThrow('No fresh G2 microphone audio');
    expect(harness.evenHubSent().filter((packet) => packet.cmd === EvenHubCmd.AUDIO_CTR)).toHaveLength(0);
    expect(harness.state().mic.armed).toBe(true);
  });

  it('stops an owned microphone when app capture is cancelled', async () => {
    const harness = makeHarness();
    const controller = new AbortController();
    const failure = expect(harness.owner.captureG2Pcm(controller.signal)).rejects.toThrow('Microphone capture cancelled');
    await waitFor(() => harness.state().mic.armed);
    controller.abort();
    await failure;
    expect(harness.evenHubSent().filter((packet) => packet.cmd === EvenHubCmd.AUDIO_CTR)).toHaveLength(2);
    expect(harness.state().mic.armed).toBe(false);
  });

  it('keeps a peer auto-reply out of a locally generated answer', async () => {
    let finish!: (answer: string) => void;
    const harness = makeHarness({
      providers: {
        mode: 'local',
        source: 'apple',
        asr: { transcribe: async () => '' },
        ai: {
          answer: () => new Promise<string>(resolve => { finish = resolve; }),
          translate: async () => '',
          summarize: async () => '',
        },
      },
    });
    const ask = harness.owner.askMock('What is the capital of France?');
    await waitFor(() => finish !== undefined);
    harness.emitEvenAi(EvenAiProto.reply(1, 7, 'Peer demo', 0, 1, 0, 1, 5n, 1n));
    expect(harness.state().lastAnswer).toBeNull();
    finish('Paris');
    await ask;
    expect(harness.state().lastAnswer).toBe('Paris');
    const turn = harness.state().lastReplyTurnId!;
    harness.emitEvenAi(EvenAiProto.reply(2, 7, 'Late demo', 0, 1, 0, 1, turn, 3n));
    expect(harness.state().lastAnswer).toBe('Paris');
    harness.emitEvenAi(EvenAiProto.reply(3, 7, 'Delayed peer chunk', 1, 1, 0, 1, 5n, 4n));
    expect(harness.state().lastAnswer).toBe('Paris');
    harness.emitEvenAi(EvenAiProto.reply(2, 7, 'Next turn', 0, 1, 0, 1, 6n, 2n));
    expect(harness.state().lastAnswer).toBe('Next turn');
  });

  it.each([false, true])('asks from recent decoded Renode audio with delayed VAD end=%s', async (vad) => {
    const inputs: Uint8Array[] = [];
    const harness = makeHarness({
      capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: true, g2LeftMic: true, g2Ota: true, r1Dfu: true },
      providers: {
        mode: 'local',
        asr: {
          transcribe: async ({ pcm }) => {
            inputs.push(pcm);
            return '\uc9c0\uae08 \uba87 \uc2dc\uc57c?';
          },
        },
        ai: {
          answer: async () => 'Local answer',
          translate: async () => '',
          summarize: async () => '',
        },
      },
    });
    await harness.emitMic(packet204);
    const staleBytes = harness.owner.getMicStreamSnapshot().pcm.length;
    harness.emitEvenAi(EvenAiProto.ctrl(3, EvenAiStatus.WAKE_UP, 7, 2, 1));
    await harness.owner.askG2Recording();
    expect(harness.state().error).toContain('No recent decoded glasses audio');
    if (vad) harness.emitEvenAi(vadPacket(EvenAiVad.START));
    for (let i = 0; i < 4; i += 1) await harness.emitMic(packet205);
    const current = harness.owner.getMicStreamSnapshot().pcm.slice(staleBytes);
    const read = vi.spyOn(harness.owner.mic, 'readPcmRing');
    read.mockReturnValueOnce(Uint8Array.from([...new Uint8Array(current.length).fill(32), ...new Uint8Array(current.length)]));
    await harness.owner.askG2Recording();
    expect(harness.state().error).toContain('too quiet');
    expect(inputs).toHaveLength(0);
    read.mockReturnValueOnce(Uint8Array.from([...new Uint8Array(current.length), ...current]));
    const ask = harness.owner.askG2Recording();
    if (vad) harness.emitEvenAi(vadPacket(EvenAiVad.END));
    await ask;
    expect(inputs).toEqual([harness.owner.getMicStreamSnapshot().pcm.slice(staleBytes)]);
    expect(harness.state().lastQuestion).toBe('\uc9c0\uae08 \uba87 \uc2dc\uc57c?');
    expect(harness.state().lastAnswer).toBe('Local answer');
  });

  it('automatically submits one Renode utterance after silence and ignores silence alone', async () => {
    const inputs: Uint8Array[] = [];
    const harness = makeHarness({
      capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: true, g2LeftMic: true, g2Ota: true, r1Dfu: true },
      providers: {
        mode: 'local',
        asr: { transcribe: async ({ pcm }) => { inputs.push(pcm); return 'hello'; } },
        ai: { answer: async () => 'answer', translate: async () => '', summarize: async () => '' },
      },
    });
    harness.emitEvenAi(EvenAiProto.ctrl(3, EvenAiStatus.WAKE_UP, 7, 2, 1));
    const process = harness.owner.mic.processPacket.bind(harness.owner.mic);
    let speech = false;
    vi.spyOn(harness.owner.mic, 'processPacket').mockImplementation(async (...args) => {
      const result = await process(...args);
      if (result === null) return null;
      return { ...result, pcm: new Uint8Array(1600).fill(speech ? 32 : 0) };
    });
    vi.spyOn(harness.owner.mic, 'readPcmRing').mockReturnValue(new Uint8Array(32000).fill(32));
    for (let i = 0; i < 12; i++) await harness.emitMic(packet205);
    expect(inputs).toHaveLength(0);
    speech = true;
    await harness.emitMic(packet205);
    speech = false;
    for (let i = 0; i < 12; i++) await harness.emitMic(packet205);
    await waitFor(() => inputs.length === 1);
    for (let i = 0; i < 12; i++) await harness.emitMic(packet205);
    expect(inputs).toHaveLength(1);
  });

  it('passes only PCM received between VAD start and end to local AI', async () => {
    const inputs: Uint8Array[] = [];
    const harness = makeHarness({
      providers: {
        mode: 'local',
        asr: {
          transcribe: async ({ pcm }) => {
            inputs.push(pcm);
            return 'Fresh question';
          },
        },
        ai: {
          answer: async () => 'Local answer',
          translate: async () => '',
          summarize: async () => '',
        },
      },
    });
    harness.emitEvenAi(EvenAiProto.ctrl(3, EvenAiStatus.WAKE_UP, 7, 2, 1));
    await waitFor(() => harness.state().mic.armed);
    await harness.emitMic(packet204);
    const staleBytes = harness.owner.getMicStreamSnapshot().pcm.length;
    harness.queueMic(packet204);
    harness.emitEvenAi(vadPacket(EvenAiVad.START));
    harness.queueMic(packet205);
    harness.emitEvenAi(vadPacket(EvenAiVad.END));
    harness.queueMic(packet204);
    await harness.owner.whenMicIdle();
    await waitFor(() => harness.state().lastAnswer === 'Local answer');
    const ring = harness.owner.getMicStreamSnapshot().pcm;
    expect(inputs).toEqual([ring.slice(staleBytes * 2, -staleBytes)]);
    expect(harness.state().lastQuestion).toBe('Fresh question');
    expect(harness.state().mic.armed).toBe(true);
  });

  it('recreates a stale EvenHub page when microphone enable is rejected', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 100 });
    let attempts = 0;
    harness.autoAckHub(() => ++attempts === 2 ? 0 : 1);
    await harness.owner.audioStart();
    await harness.owner.audioStop();
    await harness.owner.audioStart();
    expect(attempts).toBe(3);
    expect(harness.state().error).toBeNull();
    expect(harness.state().mic.armed).toBe(true);
  });

  it('bounds audio control waiters and rejects unsupported capture states', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 40 });
    await harness.owner.audioStart();
    expect(harness.state().error).toContain('Timed out waiting for EvenHub create page ack');
    expect(harness.state().pageOpen).toBe(false);
    expect(harness.state().mic.armed).toBe(false);
    expect(harness.state().mic.streaming).toBe(false);
    expect(harness.state().busy.audioStart).toBe(false);

    harness.autoAckHub(1);
    await harness.owner.audioStart();
    expect(harness.state().error).toBeNull();
    expect(harness.state().pageOpen).toBe(true);
    expect(harness.state().mic.armed).toBe(true);
    expect(harness.state().mic.streaming).toBe(false);
    await harness.owner.audioStop();
    expect(harness.state().mic.armed).toBe(false);
    expect(harness.state().mic.streaming).toBe(false);

    const rejecting = makeHarness({ autoHub: 0, timeoutMs: 80 });
    await rejecting.owner.audioStart();
    expect(rejecting.state().error).toContain('Microphone stream enable rejected (AudioStat=0)');
    expect(rejecting.state().mic.armed).toBe(false);
    expect(rejecting.state().busy.audioStart).toBe(false);

    const unsupported = makeHarness({
      capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: true, g2LeftMic: false, g2Ota: true, r1Dfu: true },
    });
    await unsupported.owner.audioStart();
    expect(unsupported.state().error).toContain('unsupported on this backend');
    expect(unsupported.rightConnection.writes).toHaveLength(0);
  });

  it('cancels waiters and resets session state on reconnect and dispose', async () => {
    const harness = makeHarness({ timeoutMs: 500 });
    await harness.owner.sendAgentMenu();
    const pending = harness.owner.selectAgent(2, 'Muse');
    await waitFor(() => harness.state().busy.selectAgent);
    harness.owner.cancelWaitersForRole('g2_r', 'replaced', 'Connection generation was replaced');
    await pending;
    expect(harness.state().busy.selectAgent).toBe(false);
    expect(harness.state().active).toBe(false);

    await harness.owner.sendAgentMenu();
    expect(harness.state().currentAgent).toBe('Even AI');

    harness.owner.cancelAllWaiters('disposed', 'Session was disposed');
    await harness.owner.dispose();
    expect(harness.state().status).toBe('Disposed');
    expect(harness.state().mic.decoder).toBe('closed');
    expect(harness.state().mic.streaming).toBe(false);
    expect(harness.state().busy.wake).toBe(false);
    const writesBefore = harness.rightConnection.writes.length;
    await harness.owner.simulateHeyEven();
    expect(harness.rightConnection.writes.length).toBe(writesBefore);
    expect(harness.logs.some((log) => log.label === 'EVENAI_DISPOSED')).toBe(true);
  });

  it('presents explicit presenter capabilities and disables unsupported capture with a reason', () => {
    const harness = makeHarness();
    const state = harness.state();
    const presenter = createAiScreenPresenter({
      snapshot: harness.host.getSnapshot(),
      state,
      actions: createStubActions(),
      decoderSupported: false,
    });
    expect(presenter.g2Ready).toBe(true);
    expect(presenter.audioDisabledReason).toContain('EvenLc3 native decoder is unavailable');
    expect(presenter.capabilities.phoneMicrophone).toEqual({
      available: false,
      reason: expect.stringContaining('no recorded sample is substituted'),
    });

    const noLeft = makeHarness({
      capabilities: { backend: 'renode', executesFirmware: true, bondControl: false, macAddress: true, g2LeftMic: false, g2Ota: true, r1Dfu: true },
    });
    const renodePresenter = createAiScreenPresenter({
      snapshot: noLeft.host.getSnapshot(),
      state: noLeft.state(),
      actions: createStubActions(),
      decoderSupported: true,
    });
    expect(renodePresenter.audioDisabledReason).toContain('g2LeftMic=false');
  });

  it('publishes mic stats to UI state at most every 100 ms while keeping exact totals', async () => {
    const harness = makeHarness();
    let nowMs = harness.clock.date.now().getTime();
    harness.clock.date.now = () => new Date(nowMs);
    const micStates = () => new Set(harness.publishedAiStates.map((state) => state.mic)).size;

    const before = micStates();
    for (let i = 0; i < 50; i++) harness.queueMic(packet204);
    await harness.owner.whenMicIdle();
    // The first packet of a stream shows at once; the other 49 land in one publish when the queue drains.
    expect(micStates() - before).toBe(2);
    expect([harness.state().mic.packets, harness.state().mic.bytes]).toEqual([50, 50 * 204]);

    nowMs += 100;
    const due = micStates();
    harness.queueMic(packet204);
    await waitFor(() => harness.state().mic.packets === 51);
    expect(micStates() - due).toBe(1);

    // Not due yet: the publish timer shows it once the interval passes.
    harness.queueMic(packet204);
    await waitFor(() => harness.state().mic.packets === 52);
  });

  it('decodes supplied valid LC3 fixture packets through the EvenLc3 wrapper in owner state', async () => {
    const harness = makeHarness();
    await harness.emitMic(packet204);
    let state = harness.state();
    expect(state.mic.packets).toBe(1);
    expect(state.mic.lastPacketLength).toBe(204);
    expect(state.mic.metadataLength).toBe(4);
    expect(state.mic.metadataHex).toBe('00010203');
    expect(state.mic.pcmBytes).toBe(1600);
    expect(state.mic.pcmFrames).toBe(5);
    expect(state.mic.pcmRingBytes).toBe(1600);
    expect(state.mic.pcmError).toBeNull();
    expect(state.mic.pcmSha256).toBe(expectedDecode.pcmSha256);
    expect(state.mic.waveform).toHaveLength(32);
    expect(state.mic.lastHex.length).toBe(48);
    expect(state.mic.pcmLastHex.length).toBe(64);
    expect(state.mic.lastMarker).toBe(0x15);
    expect(state.mic.lastSeq).toBeNull();
    expect(state.mic.decoder).toBe('open');

    await harness.emitMic(packet205);
    state = harness.state();
    expect(state.mic.packets).toBe(2);
    expect(state.mic.bytes).toBe(409);
    expect(state.mic.lastPacketLength).toBe(205);
    expect(state.mic.metadataLength).toBe(5);
    expect(state.mic.metadataHex).toBe('0001020304');
    expect(state.mic.pcmBytes).toBe(3200);
    expect(state.mic.pcmFrames).toBe(10);
    expect(state.mic.pcmRingBytes).toBe(3200);
    const opened = await decoder.open();
    if (!opened.ok) throw new Error(opened.message);
    const firstDirect = await decoder.decodePacket(opened.handle, packet204);
    const secondDirect = await decoder.decodePacket(opened.handle, packet205);
    await decoder.close(opened.handle);
    if (!firstDirect.ok || !secondDirect.ok) throw new Error('direct fixture decode failed');
    expect(sha256Hex(firstDirect.pcm)).toBe(expectedDecode.pcmSha256);
    expect(state.mic.pcmSha256).toBe(sha256Hex(secondDirect.pcm));
    expect(state.mic.pcmSha256).not.toBe(expectedDecode.pcmSha256);
    const snapshot = harness.owner.getMicStreamSnapshot();
    expect(snapshot.pcm).toHaveLength(3200);
    expect(sha256Hex(snapshot.pcm.subarray(0, 1600))).toBe(expectedDecode.pcmSha256);
    expect(sha256Hex(snapshot.pcm.subarray(1600))).toBe(state.mic.pcmSha256);
    expect(snapshot.pcmSha256).toBe(sha256Hex(snapshot.pcm));
    expect(snapshot.rawPackets).toHaveLength(2);
    expect(snapshot.rawPackets[0]?.data).toEqual(packet204);
    expect(snapshot.rawPackets[0]?.metadata).toEqual(packet204.subarray(200));
    expect(snapshot.rawPackets[1]?.metadata).toEqual(packet205.subarray(200));

    const malformed = new Uint8Array(203);
    malformed.set(packet204.subarray(0, 203));
    await harness.emitMic(malformed);
    state = harness.state();
    expect(state.mic.pcmError).toContain('invalid_length');
    expect(state.mic.pcmBytes).toBe(3200);
    expect(state.mic.metadataLength).toBe(3);

    await harness.emitMic(packet204);
    state = harness.state();
    expect(state.mic.pcmError).toBeNull();
    expect(state.mic.pcmBytes).toBe(4800);

    await harness.owner.resetMicPcm();
    await harness.owner.whenMicIdle();
    state = harness.state();
    expect(state.mic.pcmBytes).toBe(0);
    expect(state.mic.pcmFrames).toBe(0);
    expect(state.mic.pcmRingBytes).toBe(0);
    expect(state.mic.pcmLastHex).toBe('');
    expect(state.mic.pcmError).toBeNull();
    expect(state.mic.pcmSha256).toBeNull();
    expect(state.mic.waveform).toEqual([]);
    expect(state.mic.decoder).toBe('idle');
    expect(harness.owner.getMicStreamSnapshot().pcm).toHaveLength(0);
    expect(harness.owner.getMicStreamSnapshot().rawPackets).toHaveLength(0);

    await harness.emitMic(packet205);
    state = harness.state();
    expect(state.mic.pcmBytes).toBe(1600);
    expect(state.mic.pcmSha256).toBe(expectedDecode.pcmSha256);
    expect(state.mic.decoder).toBe('open');
  });

  it('recovers from failed native decode and left-lens reconnect without faking PCM', async () => {
    let failOnce = true;
    const native = bridge;
    const flaky = {
      async open(dtUs: number, srHz: number, channels: number, frameBytes: number): Promise<unknown> {
        return native.open(dtUs, srHz, channels, frameBytes);
      },
      async reset(handle: number): Promise<unknown> {
        return native.reset(handle);
      },
      async close(handle: number): Promise<unknown> {
        return native.close(handle);
      },
      async decodePacket(handle: number, packetBase64: string): Promise<unknown> {
        if (failOnce) {
          failOnce = false;
          return { ok: false, code: 'decode_failed', message: 'host/native PCM mismatch' };
        }
        return native.decodePacket(handle, packetBase64);
      },
    };
    const flakyDecoder = createEvenLc3(flaky, 'ios');
    const harness = makeHarness({ decoder: flakyDecoder });
    await harness.emitMic(packet204);
    let state = harness.state();
    expect(state.mic.pcmError).toBe('decode_failed: host/native PCM mismatch');
    expect(state.mic.pcmBytes).toBe(0);
    expect(state.mic.pcmSha256).toBeNull();
    expect(state.mic.waveform).toEqual([]);
    expect(state.mic.decoder).toBe('open');

    await harness.emitMic(packet204);
    state = harness.state();
    expect(state.mic.pcmError).toBeNull();
    expect(state.mic.pcmBytes).toBe(1600);
    expect(state.mic.pcmSha256).toBe(expectedDecode.pcmSha256);

    harness.owner.cancelWaitersForRole('g2_l', 'replaced', 'g2_l replaced');
    await harness.owner.whenMicIdle();
    state = harness.state();
    expect(state.mic.streaming).toBe(false);
    expect(state.mic.armed).toBe(false);
    expect(state.mic.decoder).toBe('idle');
    expect(state.mic.pcmBytes).toBe(1600);

    await harness.emitMic(packet205);
    state = harness.state();
    expect(state.mic.streaming).toBe(true);
    expect(state.mic.decoder).toBe('open');
    expect(state.mic.pcmBytes).toBe(3200);
    expect(state.mic.pcmSha256).toBe(expectedDecode.pcmSha256);
  });
});

describe('EvenAiOwner correlation and staleness', () => {
  function hubSent(harness: OwnerHarness, cmd: number) {
    return harness.evenHubSent().filter((event) => event.cmd === cmd);
  }

  it('ignores EvenHub page and audio acks that no live operation is waiting for', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 40 });
    harness.ackCreatePage(4242);
    harness.ackAudio(4243, 1);
    expect(harness.state().pageOpen).toBe(false);
    expect(harness.state().mic.armed).toBe(false);
    expect(harness.state().mic.streaming).toBe(false);

    await harness.owner.audioStart();
    const [create] = hubSent(harness, EvenHubCmd.CREATE_PAGE);
    expect(create).toBeDefined();
    harness.ackCreatePage(create!.magic);
    expect(harness.state().pageOpen).toBe(false);
    expect(harness.logs.some((log) => log.label === 'EVENHUB_ACK_UNMATCHED')).toBe(true);

    harness.clearWrites();
    harness.autoAckHub(1);
    await harness.owner.audioStart();
    expect(hubSent(harness, EvenHubCmd.CREATE_PAGE)).toHaveLength(1);
    expect(harness.state().pageOpen).toBe(true);
    expect(harness.state().mic.armed).toBe(true);
  });

  it('keeps the stream stopped while packets received before the stop finish decoding', async () => {
    const harness = makeHarness();
    await harness.owner.audioStart();
    expect(harness.state().mic.armed).toBe(true);
    expect(harness.state().mic.streaming).toBe(false);

    for (let i = 0; i < 200; i++) harness.queueMic(packet204);
    await harness.owner.audioStop();
    await harness.owner.whenMicIdle();

    expect(harness.state().mic.streaming).toBe(false);
    expect(harness.state().mic.packets).toBe(200);
  });

  it('keeps the stream stopped when a packet arrives while the stop is being written', async () => {
    const harness = makeHarness();
    await harness.owner.audioStart();
    const autoAck = harness.rightConnection.onWrite;
    let queued = false;
    harness.rightConnection.onWrite = (characteristic, data) => {
      autoAck?.(characteristic, data);
      if (!queued && hubSent(harness, EvenHubCmd.AUDIO_CTR).length === 2) {
        queued = true;
        harness.queueMic(packet204);
      }
    };

    await harness.owner.audioStop();
    await harness.owner.whenMicIdle();

    expect(harness.state().mic.packets).toBe(1);
    expect(harness.state().mic.streaming).toBe(false);
  });

  it('does not re-enable the microphone when an enable ack arrives after stop', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 1000 });
    const start = harness.owner.audioStart();
    await waitFor(() => hubSent(harness, EvenHubCmd.CREATE_PAGE).length === 1);
    harness.ackCreatePage(hubSent(harness, EvenHubCmd.CREATE_PAGE)[0]!.magic);
    await waitFor(() => hubSent(harness, EvenHubCmd.AUDIO_CTR).length === 1);
    const enableMagic = hubSent(harness, EvenHubCmd.AUDIO_CTR)[0]!.magic;

    await harness.owner.audioStop();
    harness.ackAudio(enableMagic, 1);
    await start;

    expect(harness.state().mic.armed).toBe(false);
    expect(harness.state().mic.streaming).toBe(false);
  });

  it('fails the waiting request at once when its response carries a nonzero result code', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 5000 });
    const startedAt = Date.now();
    const start = harness.owner.audioStart();
    await waitFor(() => hubSent(harness, EvenHubCmd.CREATE_PAGE).length === 1);
    const magic = hubSent(harness, EvenHubCmd.CREATE_PAGE)[0]!.magic;
    const body = new ProtoWriter();
    body.intAlways(1, 0);
    const ack = EvenHubProto.wrapperRaw(EvenHubCmd.CREATE_PAGE_ACK, magic, 4, body.toByteArray());
    harness.rejectG2(G2Sid.UI_EVENHUB, ack, 9);
    await start;

    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(harness.state().error).toContain('result code 9');
    expect(harness.state().pageOpen).toBe(false);
    expect(harness.state().mic.armed).toBe(false);
  });

  it('keeps an in-flight request magic reserved until the request settles', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 5000 });
    const start = harness.owner.audioStart();
    await waitFor(() => hubSent(harness, EvenHubCmd.CREATE_PAGE).length === 1);
    const magic = hubSent(harness, EvenHubCmd.CREATE_PAGE)[0]!.magic;

    expect(drawAcrossWraparound(harness.link)).not.toContain(magic);

    harness.ackCreatePage(magic);
    await waitFor(() => hubSent(harness, EvenHubCmd.AUDIO_CTR).length === 1);
    harness.ackAudio(hubSent(harness, EvenHubCmd.AUDIO_CTR)[0]!.magic, 1);
    await start;
    expect(drawAcrossWraparound(harness.link)).toContain(magic);
  });

  it('fails a request without sending it when every magic is in flight', async () => {
    const harness = makeHarness({ autoHub: false, timeoutMs: 5000 });
    const release = holdEveryMagic(harness.link);

    await harness.owner.audioStart();

    expect(hubSent(harness, EvenHubCmd.CREATE_PAGE)).toHaveLength(0);
    expect(harness.state().mic.armed).toBe(false);
    expect(harness.logs.some((log) => log.summary.includes('g2_magic_exhausted'))).toBe(true);
    await release();
  });

  it('answers a device history page request in the request session, local serving in the current one', async () => {
    const harness = makeHarness();
    harness.emitEvenAi(EvenAiProto.historyPageRequest(7, 7, 5, EvenAiHistoryDirection.OLDER, 0n, 2));
    await waitFor(() => harness.evenAiSent().some((packet) => packet.history?.packetType === EvenAiHistoryPacketType.PAGE_END));
    const served = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.HISTORY);
    expect(served.length).toBeGreaterThan(1);
    expect(served.map((packet) => packet.sessionId)).toEqual(served.map(() => 7));

    harness.clearWrites();
    await harness.owner.serveLocalHistory();
    const local = harness.evenAiSent().filter((packet) => packet.commandId === EvenAiCmd.HISTORY);
    expect(local.length).toBeGreaterThan(1);
    expect(local.map((packet) => packet.sessionId)).toEqual(local.map(() => harness.state().sessionId));
  });

  it('never publishes a superseded ask reply over a newer ask', async () => {
    const harness = makeHarness({ timings: { analyseDelayMs: 30 } });
    await harness.owner.simulateHeyEven();
    await waitFor(() => harness.state().mic.armed);

    const connection = harness.rightConnection;
    const write = connection.write.bind(connection);
    let gateArmed = false;
    let release: (() => void) | null = null;
    connection.write = async (characteristic, data, withResponse) => {
      if (gateArmed) {
        gateArmed = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return write(characteristic, data, withResponse);
    };

    const first = harness.owner.askMock('What time is it?');
    await waitFor(() => harness.logs.some((log) => log.label === 'AI_ANALYSE'));
    gateArmed = true;
    await waitFor(() => release !== null);

    const publishedBefore = harness.publishedAiStates.length;
    const second = harness.owner.askMock('Hello Even');
    release!();
    await Promise.all([first, second]);

    const finalAnswer = harness.state().lastAnswer;
    expect(harness.state().lastQuestion).toBe('Hello Even');
    expect(finalAnswer).not.toBeNull();
    const staleAnswers = harness.publishedAiStates
      .slice(publishedBefore)
      .map((state) => state.lastAnswer)
      .filter((answer) => answer !== null && !finalAnswer!.startsWith(answer));
    expect(staleAnswers).toEqual([]);
  });

  it('clears the current-packet PCM view when an LC3 packet fails but keeps totals', async () => {
    const harness = makeHarness();
    await harness.emitMic(packet204);
    expect(harness.state().mic.pcmSha256).toBe(expectedDecode.pcmSha256);

    await harness.emitMic(packet204.subarray(0, 203));
    const mic = harness.state().mic;
    expect(mic.pcmError).toContain('invalid_length');
    expect(mic.pcmSha256).toBeNull();
    expect(mic.waveform).toEqual([]);
    expect(mic.pcmLastHex).toBe('');
    expect(mic.pcmBytes).toBe(1600);
    expect(mic.pcmRingBytes).toBe(1600);
    expect(harness.owner.getMicStreamSnapshot().rawPackets).toHaveLength(2);
  });
});
