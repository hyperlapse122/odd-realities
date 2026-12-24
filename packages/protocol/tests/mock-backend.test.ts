import { describe, expect, it } from 'vitest';
import { MockBackend } from '../src/mock/mock-backend.js';
import type { MockNote, MockQuickItem } from '../src/model/models.js';

describe('MockBackendTest', () => {
  it('translateUsesSampleDictionaryAndFallback', () => {
    expect(MockBackend.translate('Hello', 'en')).toBe('Hello');
    expect(MockBackend.translate('Hello' + '?!'.repeat(10000), 'en')).toBe('Hello');
    expect(MockBackend.translate('Hello', 'ja')).toBe('こんにちは');
    expect(MockBackend.translate('Hello', 'ko')).toBe('[Mock KO] Hello');
    expect(MockBackend.translate('Unknown sentence', 'en').startsWith('[Mock EN]')).toBe(true);
    expect(MockBackend.translate('Hello', 'zh')).toBe('你好');
    expect(MockBackend.translate('How is the weather today', 'ja')).toBe(
      '今日の天気はどうですか',
    );
    expect(MockBackend.translate("Tell me today's schedule", 'en')).toBe(
      "Tell me today's schedule",
    );
    expect(MockBackend.translate('   ', 'en')).toBe('');
  });

  it('localAiTranscribeAndConversateWorkWithoutAccount', () => {
    const nowMs = Date.UTC(2024, 11, 18, 8, 0, 0);
    expect(MockBackend.aiAnswer('How is the weather today', '', nowMs)).toContain('22°C');
    expect(MockBackend.aiAnswer('How to use translation', '', nowMs)).toContain('Translate');
    expect(MockBackend.aiAnswer('What time is it now?', '', nowMs)).toContain(
      'It is 08:00 now.',
    );
    expect(MockBackend.aiAnswer('What time is it now?', '', nowMs, 540)).toContain(
      'It is 17:00 now.',
    );
    expect(
      MockBackend.aiAnswer("Tell me today's schedule", '', nowMs, 540),
    ).toContain('Today (Dec 18, Wed)');
    expect(
      MockBackend.aiAnswer("Tell me today's schedule", '', nowMs, -300),
    ).toContain('Today (Dec 18, Wed)');
    expect(MockBackend.transcribeText('  ')).toBe('This is a transcription result.');
    expect(MockBackend.transcribeText(' test ')).toBe('test');
    expect(MockBackend.conversateSummary([])).toBe('No conversation yet.');
    expect(MockBackend.conversateSummary(['a', 'b', 'c'])).toContain('b / c');
    expect(MockBackend.sampleNotes().length > 0).toBe(true);
    expect(MockBackend.sampleQuicklist().length > 0).toBe(true);
    const notes: MockNote[] = [
      { id: 9_223_372_036_854_775_807n, title: 'max', body: 'int64' },
      { id: -9_223_372_036_854_775_808n, title: 'min', body: 'int64' },
    ];
    const items: MockQuickItem[] = [
      { id: 9_007_199_254_740_993n, text: 'Big', done: true },
    ];
    expect(notes.map((note) => note.id)).toEqual([
      9_223_372_036_854_775_807n,
      -9_223_372_036_854_775_808n,
    ]);
    expect(items[0]!.id).toBe(9_007_199_254_740_993n);
    expect(MockBackend.quicklistText(items)).toBe('☑ Big');
  });

  it('briefingAndQuicklistFormatting', () => {
    const weather = MockBackend.weather();
    const events = MockBackend.calendar();
    const briefing = MockBackend.briefingText(weather, events);
    expect(briefing).toContain('Seoul');
    expect(briefing).toContain('22°C');
    expect(briefing).toContain("Today's events: 3");
    const quick = MockBackend.quicklistText([
      { id: 1, text: 'Water', done: true },
      { id: 2, text: 'Walk', done: false },
    ]);
    expect(quick).toBe('☑ Water\n☐ Walk');
  });
});
