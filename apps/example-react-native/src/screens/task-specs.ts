export const tasks = {
  tools: [
    ['Notifications', [
      ['notifications', 'Send a notification'],
      ['recent-notifications', 'Recent notifications'],
      ['notification-settings', 'Delivery preferences'],
      ['whitelist', 'Allowed apps'],
    ]],
    ['Lens display', [
      ['send-text', 'Send text'],
      ['storage', 'Transfer status'],
    ]],
    ['Offline demos', [
      ['translate', 'Translation'],
      ['notes', 'Notes'],
      ['quicklist', 'Quick list'],
      ['briefing', 'Weather and calendar'],
    ]],
    ['Maintenance', [
      ['pairing', 'Pairing and reset'],
      ['bridge', 'Developer bridge'],
    ]],
  ],
  settings: [
    ['Display', [
      ['brightness', 'Brightness'],
      ['display', 'Position and pages'],
      ['head', 'Head gestures'],
    ]],
    ['Preferences', [
      ['wear', 'Wear detection and silent mode'],
      ['button', 'Button shortcuts'],
      ['units', 'Language and units'],
      ['advanced', 'Advanced settings'],
    ]],
  ],
} as const;

export type TaskArea = keyof typeof tasks;

export function sectionId(area: TaskArea, task: string) {
  return area === 'tools' ? `tools-${task}-card` : `settings-${task}`;
}
