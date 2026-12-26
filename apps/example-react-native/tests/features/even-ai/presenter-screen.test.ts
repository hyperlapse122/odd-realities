import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  defaultSkillSelection,
  isSkillActionSelected,
  resolveSkillConfirmIds,
  selectedHistoryRecord,
  skillIsMultiSelect,
  toggleSkillActionSelection,
} from '../../../src/features/even-ai/presenter';
import {
  createEmptyBusyState,
  emptyMicState,
  initialEvenAiState,
  type EvenAiHistoryRecordView,
  type EvenAiSkillView,
} from '../../../src/features/even-ai/model';

function skill(overrides: Partial<EvenAiSkillView> = {}): EvenAiSkillView {
  return {
    instanceId: 7,
    skillId: 1,
    skillName: 'Brightness',
    text: 'Adjust brightness?',
    primaryText: 'Brightness',
    secondaryText: 'Current 60%',
    actions: [[1, 'Brighter'], [2, 'Darker'], [3, 'Auto']],
    focusedActionId: 1,
    selectionMode: 0,
    selectedActionIds: [],
    minSelectionCount: 0,
    maxSelectionCount: 0,
    resultText: '',
    textItems: [],
    secondaryTexts: [],
    todoItems: [],
    calendarItems: [],
    featureId: 0,
    featureName: 'None',
    featurePrimary: '',
    featureSecondary: '',
    brightnessPercent: 60,
    distance: null,
    heightLevel: null,
    valueResultText: '',
    fTextEnd: 1,
    active: true,
    updatedAt: '03:04:05.000',
    turnId: 1n,
    id: 1n,
    ...overrides,
  };
}

function historyRecord(overrides: Partial<EvenAiHistoryRecordView> = {}): EvenAiHistoryRecordView {
  return {
    stableId: 9007199254740995n,
    createdAtUtcS: 1700000000n,
    ask: 'Question',
    reply: 'Answer',
    timeText: '12-15 10:00',
    topicTitle: 'Topic',
    topicId: 1n,
    anchorId: 2n,
    skillName: null,
    skillId: null,
    skillInstanceId: null,
    agentName: null,
    directionText: 'LATEST',
    askId: 9007199254740993n,
    replyId: 9007199254740995n,
    promptText: '',
    ...overrides,
  };
}

describe('Even AI presenter helpers', () => {
  it('selects skill actions with single, multi and max-selection behavior', () => {
    const single = skill();
    expect(skillIsMultiSelect(single)).toBe(false);
    expect(defaultSkillSelection(single)).toEqual([1]);
    expect(toggleSkillActionSelection(single, [1], 2)).toEqual([2]);
    expect(isSkillActionSelected(single, [2], 2)).toBe(true);
    expect(resolveSkillConfirmIds(single, [])).toEqual([1]);

    const multi = skill({
      selectionMode: 1,
      maxSelectionCount: 2,
      focusedActionId: 1,
      selectedActionIds: [1],
    });
    expect(skillIsMultiSelect(multi)).toBe(true);
    expect(defaultSkillSelection(multi)).toEqual([1]);
    expect(toggleSkillActionSelection(multi, [1], 2)).toEqual([1, 2]);
    expect(toggleSkillActionSelection(multi, [1, 2], 3)).toEqual([2, 3]);
    expect(toggleSkillActionSelection(multi, [1, 3], 1)).toEqual([3]);
    expect(isSkillActionSelected(multi, [1, 3], 3)).toBe(true);
    expect(resolveSkillConfirmIds(multi, [1, 3])).toEqual([1, 3]);

    const ended = skill({ active: false, selectionMode: 1, maxSelectionCount: 0 });
    expect(toggleSkillActionSelection(ended, [], 2)).toEqual([2]);
    expect(resolveSkillConfirmIds(skill({ focusedActionId: 0 }), [])).toEqual([]);
  });

  it('finds selected history records by 64-bit key string', () => {
    const records = [historyRecord(), historyRecord({ stableId: 9007199254741003n })];
    expect(selectedHistoryRecord(records, null)).toBeNull();
    expect(selectedHistoryRecord(records, '9007199254740995')?.ask).toBe('Question');
    expect(selectedHistoryRecord(records, 'missing')).toBeNull();
    expect((records[0]?.stableId ?? 0n) > 9007199254740991n).toBe(true);
  });

  it('defines initial state with explicit unavailable phone capture', () => {
    const state = initialEvenAiState(true, false);
    expect(state.busy).toEqual(createEmptyBusyState());
    expect(state.mic).toEqual(emptyMicState(true));
    expect(state.mic.decoder).toBe('idle');
    expect(initialEvenAiState(false, false).mic.decoder).toBe('unavailable');
  });

  it('keeps all migrated AI action testIDs in the screen contract', () => {
    const exampleRoot = resolve(__dirname, '../../..');
    const actions = JSON.parse(readFileSync(join(exampleRoot, 'parity/actions.json'), 'utf8')) as {
      readonly actions: readonly { readonly id: string; readonly testID: string }[];
    };
    const screen = readFileSync(join(exampleRoot, 'src/screens/AIScreen.tsx'), 'utf8');
    const aiActions = actions.actions.filter((action) => action.id.startsWith('action.ai.'));
    expect(aiActions).toHaveLength(18);
    for (const action of aiActions) {
      expect(screen.includes(action.testID), `missing ${action.testID}`).toBe(true);
    }
    expect(screen.includes('not migrated yet')).toBe(false);
  });
});
