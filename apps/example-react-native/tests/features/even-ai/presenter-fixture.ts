import type { AiScreenActions } from '../../../src/features/even-ai/presenter';

export function createStubActions(): AiScreenActions {
  const noop = async (): Promise<void> => {};
  return {
    simulateHeyEven: noop,
    exit: noop,
    setVoiceWake: noop,
    sendEvent: noop,
    sendAgentMenu: noop,
    selectAgent: noop,
    home: noop,
    sendDemoSkill: noop,
    confirmSkill: noop,
    cancelSkill: noop,
    skillTimeout: noop,
    suggestionConfirm: noop,
    requestHistory: noop,
    serveLocalHistory: noop,
    askMock: noop,
    askPhoneRecording: noop,
    askG2Recording: noop,
    audioStart: noop,
    audioStop: noop,
    resetMicPcm: noop,
    phoneMicStart: noop,
    phoneMicStop: noop,
  };
}
