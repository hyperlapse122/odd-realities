import type { G2AppsSectionId } from '../features/g2-apps/types';

export const shelves = [
  { title: 'Capture a conversation', entries: [
    ['transcribe', 'Transcribe speech'],
    ['conversate', 'Conversation summary'],
    ['translate', 'Translate'],
  ] },
  { title: 'Read on your lenses', entries: [
    ['note', 'Write a note'],
    ['teleprompt', 'Read a script'],
    ['navigation', 'Follow directions'],
    ['quicklist', 'Quick list'],
    ['dashboard', 'Dashboard'],
    ['image-hub', 'Send an image'],
  ] },
  { title: 'Developer tools', entries: [
    ['terminal', 'Terminal'],
  ] },
  { title: 'Health and updates', entries: [
    ['health-device', 'Read ring health data'],
    ['firmware', 'Update device firmware'],
  ] },
] as const satisfies readonly { title: string; entries: readonly (readonly [G2AppsSectionId, string])[] }[];
