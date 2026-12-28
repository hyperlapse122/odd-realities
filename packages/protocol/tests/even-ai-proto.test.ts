import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import {
  EvenAiCmd,
  EvenAiEventType,
  EvenAiHistoryDirection,
  EvenAiHistoryPacketType,
  EvenAiHistoryStatus,
  EvenAiProto,
  EvenAiSkill,
  EvenAiSkillFeature,
} from '../src/g2/even-ai-proto.js';
import { ProtoReader, ProtoWriter } from '../src/g2/proto.js';
import { encodeHex } from '../src/hex.js';
import { requireValue } from './helpers.js';

describe('EvenAiProtoTest', () => {
  it('preserves optional uint32 voice wakeup settings and existing session IDs', () => {
    const legacy = EvenAiProto.config(1, 1, 2, 0, 1, 30, 42);
    expect(new ProtoReader(legacy).message(13)?.has(7)).toBe(false);
    expect(EvenAiProto.parse(legacy).config).not.toHaveProperty('disableVoiceWakeupDuringFeatures');
    expect(EvenAiProto.parse(legacy).sessionId).toBe(42);

    for (const value of [0, 1, 0xffffffff]) {
      const payload = EvenAiProto.config(1, 1, 2, 0, 1, 30, 42, value);
      expect(new ProtoReader(payload).message(13)?.varint(7)).toBe(BigInt(value));
      expect(EvenAiProto.parse(payload).config?.disableVoiceWakeupDuringFeatures).toBe(value);
    }
  });

  it('historyPageRequestRoundTrip', () => {
    const raw = EvenAiProto.historyPageRequest(
      7,
      3,
      12,
      EvenAiHistoryDirection.OLDER,
      1700000000n,
      15,
    );
    const packet = EvenAiProto.parse(raw);
    expect(packet.commandId).toBe(EvenAiCmd.HISTORY);
    expect(packet.magic).toBe(7);
    expect(packet.sessionId).toBe(3);
    const history = requireValue(packet.history, 'history');
    expect(history.packetType).toBe(EvenAiHistoryPacketType.PAGE_REQUEST);
    const request = requireValue(history.pageRequest, 'page request');
    expect(request.requestId).toBe(12);
    expect(request.direction).toBe(EvenAiHistoryDirection.OLDER);
    expect(request.anchorId).toBe(1700000000n);
    expect(request.maxRecords).toBe(15);
  });

  it('historyPageItemAndEndRoundTripWithTopicAndRecord', () => {
    const topic = {
      topicId: 1n,
      anchorId: 99n,
      title: 'Conversation topic',
      startAtUtcS: 1000n,
      endAtUtcS: 2000n,
      recordCount: 2,
      timeText: '12-15 10:00',
    };
    const record = {
      createdAtUtcS: 1500n,
      ask: { text: "How's the weather?", turnId: 5n, id: 1n },
      reply: { text: "It's sunny", fTextEnd: 1, turnId: 5n, id: 2n },
      skill: {
        skillId: EvenAiSkill.BRIGHTNESS,
        skillInstanceId: 77,
        text: 'Brightness',
      },
    };
    const itemRaw = EvenAiProto.historyPageItem(
      1,
      1,
      4,
      EvenAiHistoryDirection.LATEST,
      0,
      record,
      topic,
    );
    const item = requireValue(
      requireValue(EvenAiProto.parse(itemRaw).history, 'history').pageItem,
      'page item',
    );
    expect(item.requestId).toBe(4);
    expect(item.direction).toBe(EvenAiHistoryDirection.LATEST);
    expect(item.itemIndex).toBe(0);
    expect(requireValue(item.topic, 'topic').title).toBe('Conversation topic');
    expect(requireValue(item.topic, 'topic').anchorId).toBe(99n);
    const parsedRecord = requireValue(item.record, 'record');
    expect(requireValue(parsedRecord.ask, 'ask').text).toBe("How's the weather?");
    expect(requireValue(parsedRecord.reply, 'reply').text).toBe("It's sunny");
    expect(requireValue(parsedRecord.skill, 'skill').skillId).toBe(
      EvenAiSkill.BRIGHTNESS,
    );

    const endRaw = EvenAiProto.historyPageEnd(
      1,
      1,
      4,
      EvenAiHistoryDirection.LATEST,
      undefined,
      1,
      true,
      false,
    );
    const end = requireValue(
      requireValue(EvenAiProto.parse(endRaw).history, 'history').pageEnd,
      'page end',
    );
    expect(end.requestId).toBe(4);
    expect(end.itemCount).toBe(1);
    expect(end.hasOlder).toBe(true);
    expect(end.hasNewer).toBe(false);
    expect(end.status).toBe(EvenAiHistoryStatus.OK);
  });

  it('skillInfoAllUiModelsRoundTrip', () => {
    const info = {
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
        selectionMode: 0,
        selectedActionIds: [1],
        minSelectionCount: 1,
        maxSelectionCount: 1,
      },
      itemListUi: {
        resultText: '2 events today',
        textList: {
          items: ['Meeting', 'Lunch'],
          secondaryTexts: ['10:00', '12:30'],
        },
        todoList: [{ title: 'Drink water', dueTimeText: 'Today', completed: false }],
        calendarList: [
          { title: 'Design review', timeText: '10:00-11:00', locationText: 'Room A' },
        ],
      },
      valueUi: {
        brightnessPercent: 70,
        distance: 0,
        heightLevel: 2,
        resultText: 'Brightness 70%',
      },
      featureUi: {
        feature: EvenAiSkillFeature.TRANSLATE,
        primaryText: 'Translate',
        secondaryText: 'Real-time',
      },
      turnId: 9n,
      id: 10n,
    };
    const raw = EvenAiProto.skill(42, 2, info);
    const packet = EvenAiProto.parse(raw);
    expect(packet.commandId).toBe(EvenAiCmd.SKILL);
    const skill = requireValue(packet.skill, 'skill');
    expect(skill.skillId).toBe(EvenAiSkill.CALENDAR);
    expect(skill.skillInstanceId).toBe(555);
    const actionUi = requireValue(skill.actionUi, 'actionUi');
    expect(actionUi.primaryText).toBe('Check calendar');
    expect(actionUi.selectedActionIds).toEqual([1]);
    const itemListUi = requireValue(skill.itemListUi, 'itemListUi');
    const textList = requireValue(itemListUi.textList, 'textList');
    expect(textList.items).toEqual(['Meeting', 'Lunch']);
    expect(textList.secondaryTexts).toEqual(['10:00', '12:30']);
    expect(itemListUi.todoList).toHaveLength(1);
    expect(itemListUi.todoList[0]?.title).toBe('Drink water');
    expect(itemListUi.todoList[0]?.completed).toBe(false);
    expect(itemListUi.calendarList[0]?.locationText).toBe('Room A');
    const valueUi = requireValue(skill.valueUi, 'valueUi');
    expect(valueUi.brightnessPercent).toBe(70);
    expect(valueUi.heightLevel).toBe(2);
    expect(requireValue(skill.featureUi, 'featureUi').feature).toBe(
      EvenAiSkillFeature.TRANSLATE,
    );
    expect(skill.turnId).toBe(9n);
    expect(skill.id).toBe(10n);
  });

  it('skillActionEventsRoundTrip', () => {
    const confirm = EvenAiProto.parse(
      EvenAiProto.skillActionConfirm(1, 2, 777, [1, 3]),
    );
    expect(confirm.commandId).toBe(EvenAiCmd.EVENT);
    const confirmEvent = requireValue(confirm.event, 'confirm event');
    expect(confirmEvent.event).toBe(EvenAiEventType.SKILL_ACTION_CONFIRM);
    const action = requireValue(confirmEvent.skillAction, 'skill action');
    expect(action.skillInstanceId).toBe(777);
    expect(action.selectedActionIds).toEqual([1, 3]);

    const timeout = EvenAiProto.parse(EvenAiProto.skillActionConfirmTimeout(1, 2, 777));
    expect(timeout.event?.event).toBe(EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT);
    expect(timeout.event?.skillActionConfirmTimeout?.skillInstanceId).toBe(777);

    const cancel = EvenAiProto.parse(EvenAiProto.skillActionCancel(1, 2, 777));
    expect(cancel.event?.event).toBe(EvenAiEventType.SKILL_ACTION_CANCEL);
    expect(cancel.event?.skillActionCancel?.skillInstanceId).toBe(777);

    const suggestion = EvenAiProto.parse(EvenAiProto.suggestionConfirm(1, 2, 9));
    expect(suggestion.event?.event).toBe(EvenAiEventType.SUGGESTION_CONFIRM);
    expect(suggestion.event?.suggestionConfirm?.suggestionId).toBe(9);
  });

  it('existingEventAndAskStillParse', () => {
    const event = EvenAiProto.parse(
      EvenAiProto.event(5, 1, EvenAiEventType.LONG_PRESS, 0, 2),
    );
    const parsedEvent = requireValue(event.event, 'event');
    expect(parsedEvent.event).toBe(EvenAiEventType.LONG_PRESS);
    expect(parsedEvent.longPressDurationType).toBe(2);
    expect(EvenAiProto.parse(EvenAiProto.ask(1, 1, 'hello', 0, 0, 0, 0, 3n, 4n)).ask).not.toBeNull();
  });
});

describe('EvenAiProtoPortableCoverage', () => {
  it('encodesExplicitZerosAndRepeatedFields', () => {
    const ask = EvenAiProto.ask(1, 0, '', 0, 0, 0, 0, 0n, 0n);
    const root = new ProtoReader(ask);
    expect(root.int(1)).toBe(EvenAiCmd.ASK_INFO);
    expect(root.int(14)).toBe(0);
    const askBody = requireValue(root.message(5), 'ask body');
    expect(askBody.int(1)).toBe(0);
    expect(askBody.int(2)).toBe(0);
    expect(askBody.int(3)).toBe(0);
    expect(askBody.has(4)).toBe(true);
    expect(askBody.bytes(4)).toEqual(new Uint8Array(0));
    expect(askBody.has(6)).toBe(false);
    expect(askBody.has(7)).toBe(false);
    expect(askBody.has(8)).toBe(false);

    const skill = EvenAiProto.skill(1, 2, {
      skillId: EvenAiSkill.NONE,
      actionUi: { selectedActionIds: [0, 2] },
    });
    const skillBody = requireValue(new ProtoReader(skill).message(8), 'skill body');
    const actionBody = requireValue(skillBody.message(8), 'action ui');
    expect(actionBody.repeatedInts(6)).toEqual([0, 2]);
    expect(actionBody.all().filter((field) => field.number === 6)).toHaveLength(2);

    const endFalse = EvenAiProto.historyPageEnd(
      1,
      1,
      1,
      1,
      EvenAiHistoryStatus.OK,
      0,
      false,
      false,
    );
    const endFalseBody = requireValue(
      requireValue(new ProtoReader(endFalse).message(16), 'history').message(4),
      'page end',
    );
    expect(endFalseBody.has(5)).toBe(false);
    expect(endFalseBody.has(6)).toBe(false);
  });

  it('parsesHistoryDeleteAndTopicVariants', () => {
    const topic = new ProtoWriter()
      .int64(1, 5n)
      .int64(2, 6n)
      .bytesAlways(3, encodeUtf8('Topic'))
      .int64(4, 7n)
      .int64(5, 8n)
      .intAlways(6, 9)
      .bytesAlways(7, encodeUtf8('10:00'))
      .toByteArray();
    const deleteRecord = new ProtoWriter().varint(1, 11n).varint(2, 12n).toByteArray();
    const deleteTopic = new ProtoWriter()
      .varint(1, 13n)
      .varint(2, 14n)
      .varint(3, 15n)
      .varint(4, 16n)
      .intAlways(5, 17)
      .toByteArray();
    const history = new ProtoWriter()
      .intAlways(1, 0)
      .message(5, topic)
      .message(6, deleteRecord)
      .intAlways(7, 4)
      .message(8, deleteTopic)
      .toByteArray();
    const payload = new ProtoWriter()
      .intAlways(1, EvenAiCmd.HISTORY)
      .intAlways(2, 3)
      .message(16, history)
      .intAlways(14, 9)
      .toByteArray();
    const packet = EvenAiProto.parse(payload);
    const parsed = requireValue(packet.history, 'history');
    expect(parsed.packetType).toBe(0);
    expect(parsed.errorCode).toBe(4);
    expect(requireValue(parsed.topic, 'topic').title).toBe('Topic');
    expect(requireValue(parsed.deleteRecord, 'deleteRecord').id).toBe(11n);
    const parsedDeleteTopic = requireValue(parsed.deleteTopic, 'deleteTopic');
    expect(parsedDeleteTopic.topicId).toBe(13n);
    expect(parsedDeleteTopic.recordCount).toBe(17);
  });

  it('roundTripsAgentHomePromptConfigAndProvidesLabels', () => {
    const home = EvenAiProto.home(1, 2, 'Hi', [
      [1, 'One'],
      [2, 'Two'],
    ]);
    const homePacket = EvenAiProto.parse(home);
    expect(homePacket.home).toEqual({
      greeting: 'Hi',
      suggestions: [
        [1, 'One'],
        [2, 'Two'],
      ],
    });

    const menu = EvenAiProto.agentMenu(3, 4, {
      revision: 5,
      currentAgentId: 6,
      items: [
        { agentId: 1, name: 'Even AI' },
        { agentId: 2, name: 'Muse' },
      ],
    });
    const menuPacket = EvenAiProto.parse(menu);
    expect(menuPacket.commandId).toBe(EvenAiCmd.AGENT_SYNC);
    expect(menuPacket.agentMenu?.items[1]?.name).toBe('Muse');
    expect(menuPacket.agentMenuReq).toBe(false);

    const switchReq = EvenAiProto.parse(
      EvenAiProto.agentSwitchRequest(3, 4, { requestId: 1, revision: 2, agentId: 7 }),
    );
    expect(switchReq.agentSwitchReq?.agentId).toBe(7);
    const switchRsp = EvenAiProto.parse(
      EvenAiProto.agentSwitchResponse(3, 4, {
        requestId: 1,
        result: 2,
        revision: 3,
        currentAgentId: 8,
      }),
    );
    expect(switchRsp.agentSwitchRsp?.currentAgentId).toBe(8);
    const switchInfo = EvenAiProto.parse(
      EvenAiProto.agentSwitchInfo(3, 4, {
        id: 9n,
        primaryText: 'A',
        secondaryText: 'B',
        anchorId: 10n,
      }),
    );
    expect(switchInfo.agentSwitchInfo?.anchorId).toBe(10n);

    const prompt = EvenAiProto.parse(EvenAiProto.prompt(1, 2, 3, 4n, 5n, 'ask'));
    expect(prompt.prompt).toEqual({
      promptType: 3,
      errorCode: 0,
      turnId: 4n,
      id: 5n,
      text: 'ask',
    });
    const config = EvenAiProto.parse(EvenAiProto.config(1, 1, 2, 0, 1, 30));
    expect(config.config?.duplexMode).toBe(0);
    expect(config.config?.autoExitTimeoutS).toBe(30);
    const heartbeat = EvenAiProto.parse(EvenAiProto.heartbeat(1, 2, 3));
    expect(heartbeat.heartbeat).toEqual({ hbCnt: 3, errorCode: 0 });
    const ctrl = EvenAiProto.parse(EvenAiProto.ctrl(1, 1, 2, 3, 4));
    expect(ctrl.ctrl?.triggerSource).toBe(3);
    expect(ctrl.ctrl?.displayLayer).toBe(4);

    expect(EvenAiSkill.name(EvenAiSkill.TRANSLATE_CTRL)).toBe('Translate');
    expect(EvenAiSkill.name(99)).toBe('Skill 99');
    expect(EvenAiSkillFeature.name(EvenAiSkillFeature.NAVIGATE)).toBe('Navigation');
    expect(EvenAiSkillFeature.name(99)).toBe('Feature 99');
  });

  it('splitsTextAtUtf8BoundariesWithoutBreakingCodePoints', () => {
    expect(EvenAiProto.splitText('')).toEqual(['']);
    expect(EvenAiProto.splitText('hello', 512)).toEqual(['hello']);
    const text = 'ab😀cd';
    const chunks = EvenAiProto.splitText(text, 4);
    expect(chunks).toEqual(['ab', '😀', 'cd']);
    expect(chunks.join('')).toBe(text);
    expect(chunks.every((chunk) => encodeUtf8(chunk).length <= 4)).toBe(true);
    expect(EvenAiProto.splitText('😀', 1)).toEqual(['😀']);
  });

  it('preservesRawPayloadAndStopsAtMalformedTail', () => {
    const valid = new ProtoWriter()
      .intAlways(1, EvenAiCmd.ASK_INFO)
      .intAlways(2, 5)
      .message(5, new ProtoWriter().bytesAlways(4, encodeUtf8('hi')).toByteArray())
      .toByteArray();
    const truncated = new Uint8Array(valid.length + 1);
    truncated.set(valid);
    truncated[valid.length] = 0x80;
    const packet = EvenAiProto.parse(truncated);
    expect(packet.raw).toBe(truncated);
    expect(packet.ask?.text).toBe('hi');
    const empty = EvenAiProto.parse(new Uint8Array(0));
    expect(empty.commandId).toBe(0);
    expect(empty.raw).toHaveLength(0);
  });

  it('encodes a history item with ask, reply, prompt, agent switch and topic', () => {
    const payload = EvenAiProto.historyPageItem(
      9,
      4,
      21,
      EvenAiHistoryDirection.NEWER,
      5,
      {
        createdAtUtcS: 1900000000n,
        ask: {
          cmdCnt: 2,
          streamEnable: 1,
          textMode: 0,
          text: 'Find\nnext',
          errorCode: 4096,
          replaceFrom: 3,
          turnId: 123456789012n,
          id: 98765432100n,
        },
        reply: {
          cmdCnt: 3,
          streamEnable: 1,
          textMode: 0,
          text: 'Next train in 4 min',
          errorCode: 2048,
          fTextEnd: 1,
          turnId: 123456789012n,
          id: 98765432101n,
        },
        prompt: { promptType: 6, errorCode: 17, turnId: 55n, id: 66n, text: 'Prompt • text' },
        agentSwitchInfo: { id: 77n, primaryText: 'Even AI', secondaryText: 'Muse', anchorId: 88n },
      },
      {
        topicId: 501n,
        anchorId: 502n,
        title: 'Planning • trip',
        startAtUtcS: 1800000000n,
        endAtUtcS: 1800003600n,
        recordCount: 8,
        timeText: '12-18 09:00',
      },
    );
    expect(encodeHex(payload).toLowerCase()).toBe(
      '080c10098201d00108021acb01081510031805223408f50310f6031a11506c616e6e696e6720e280a2207472' +
      '69702080a4a7da062890c0a7da0630083a0b31322d31382030393a30302a8c010880e6fe8907122408021001' +
      '1800220946696e640a6e65787428802030033894b4e4f4cb0340a4ca83f7ef021a2e08031001180022134e65' +
      '787420747261696e20696e2034206d696e28801030014094b4e4f4cb0348a5ca83f7ef022a19080610111837' +
      '20422a0f50726f6d707420e280a220746578743213084d12074576656e2041491a044d75736520587004',
    );
  });

  it('ends a failed history page that has newer records only', () => {
    const payload = EvenAiProto.historyPageEnd(
      12,
      6,
      22,
      EvenAiHistoryDirection.NEWER,
      EvenAiHistoryStatus.ERROR,
      7,
      false,
      true,
    );
    expect(encodeHex(payload).toLowerCase()).toBe('080c100c82010e0803220a081610031801200730017006');
  });

  it('confirms skill actions with an error and keeps action id zero', () => {
    const payload = EvenAiProto.skillActionConfirm(13, 8, 909, [0, 7, 12], 5);
    expect(encodeHex(payload).toLowerCase()).toBe('0808100d520f080610052209088d0710001007100c7008');
  });

  it('encodes a multi-select skill action sheet', () => {
    const payload = EvenAiProto.skill(68, 6, {
      streamEnable: 1,
      skillId: EvenAiSkill.QUICKLIST,
      skillParam: 9,
      text: 'Choose items',
      errorCode: 3,
      fTextEnd: 1,
      skillInstanceId: 808,
      actionUi: {
        primaryText: 'Pick',
        secondaryText: 'Multi select',
        actions: [
          { actionId: 4, text: 'Apply' },
          { actionId: 9, text: 'Reset' },
        ],
        focusedActionId: 4,
        selectionMode: 1,
        selectedActionIds: [0, 4, 9],
        minSelectionCount: 1,
        maxSelectionCount: 3,
      },
      valueUi: { distance: 120, resultText: 'Distance 120m' },
      turnId: 12345678901n,
      id: 12345678902n,
    });
    expect(encodeHex(payload).toLowerCase()).toBe(
      '080610444274080110071809220c43686f6f7365206974656d732803300138a80642380a045069636b120c4d' +
      '756c74692073656c6563741a09080412054170706c791a090809120552657365742004280130003004300938' +
      '01400352111078220d44697374616e6365203132306d68b5b8f0fe2d70b6b8f0fe2d7006',
    );
  });
});
