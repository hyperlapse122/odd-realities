export type TabId =
  | 'devices'
  | 'status'
  | 'ai'
  | 'apps'
  | 'tools'
  | 'settings'
  | 'console'
  | 'info';

export type TabSpec = {
  readonly id: TabId;
  readonly label: string;
  readonly title: string;
  readonly subtitle: string;
  readonly glyph: string;
};

export const TABS = [
  {
    id: 'devices',
    label: 'Devices',
    title: 'Devices',
    glyph: '⌕',
    subtitle: 'Scan and connect Even G2 / R1 over BLE. Supports using G2 and R1 together.',
  },
  {
    id: 'status',
    label: 'Status',
    title: 'Status',
    glyph: '◉',
    subtitle: 'Summarizes G2/R1 connection status, battery, firmware, and communication.',
  },
  {
    id: 'ai',
    label: 'AI',
    title: 'Even AI',
    glyph: '✦',
    subtitle: 'Provides Hey Even invocation, glasses microphone (LC3) stream access, and mock AI replies.',
  },
  {
    id: 'apps',
    label: 'Apps',
    title: 'G2 Apps',
    glyph: '▦',
    subtitle:
      'Runs Even app-level features offline: Translate, Note, Quicklist, Teleprompt, Transcribe, Conversate, Navigation, Terminal, Dashboard, EvenHub, Health, and Firmware.',
  },
  {
    id: 'tools',
    label: 'Tools',
    title: 'Tools',
    glyph: '⚒',
    subtitle:
      'Manage notifications, translation/notes/quicklist/weather, pairing, and reset. All features run locally without an account or sign-in.',
  },
  {
    id: 'settings',
    label: 'Settings',
    title: 'Settings',
    glyph: '⚙',
    subtitle:
      'Control Even G2 brightness, silent mode, wear detection, head-up, display position, units/format, and shortcuts.',
  },
  {
    id: 'console',
    label: 'Console',
    title: 'Console',
    glyph: '▤',
    subtitle: 'Send text to the glasses display and work with raw BLE frames and logs.',
  },
  {
    id: 'info',
    label: 'Info',
    title: 'Info',
    glyph: 'ⓘ',
    subtitle: 'Even Realities 2.5.0 analysis results and protocol summary',
  },
] satisfies readonly [TabSpec, ...TabSpec[]];

export const PRIMARY_TABS = [
  { name: 'index', id: 'home', label: 'Home', sf: 'house', md: 'home' },
  { name: 'ai', id: 'ai', label: 'Talk', sf: 'waveform', md: 'graphic_eq' },
  { name: 'apps', id: 'apps', label: 'Library', sf: 'books.vertical', md: 'library_books' },
  { name: 'more', id: 'more', label: 'Gear', sf: 'eyeglasses', md: 'devices' },
] as const;

export const MORE_SCREENS = [
  { id: 'devices', label: 'Devices', detail: 'Find and pair glasses or a ring', href: '/more/devices' },
  { id: 'status', label: 'Status', detail: 'Battery, firmware and active links', href: '/more/status' },
  { id: 'settings', label: 'Settings', detail: 'Display, gestures and shortcuts', href: '/more/settings' },
  { id: 'tools', label: 'Tools', detail: 'Notifications, local data and device maintenance', href: '/more/tools' },
  { id: 'console', label: 'Console', detail: 'Send a frame or inspect the connection log', href: '/more/console' },
  { id: 'diagnostics', label: 'Diagnostics', detail: 'Connection details and raw activity log', href: '/more/diagnostics' },
  { id: 'info', label: 'Info', detail: 'About Example and its transports', href: '/more/info' },
] as const;
