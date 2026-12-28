import { formatHourMinute, formatMonthDayWeekday } from '../date/civil-date.js';
import {
  MockCalendarEvent,
  MockNote,
  MockQuickItem,
  MockWeather,
} from '../model/models.js';

const EN_TO_EN: Readonly<Record<string, string>> = {
  hello: 'Hello',
  'thank you': 'Thank you',
  'how is the weather today': 'How is the weather today?',
  'what time is it now': 'What time is it now?',
  "tell me today's schedule": "Tell me today's schedule",
  restroom: 'Restroom',
  station: 'Station',
};

const EN_TO_JA: Readonly<Record<string, string>> = {
  hello: 'こんにちは',
  'thank you': 'ありがとうございます',
  'how is the weather today': '今日の天気はどうですか',
  'what time is it now': '今何時ですか',
  "tell me today's schedule": '今日の予定を教えて',
  restroom: 'トイレ',
  station: '駅',
};

const EN_TO_ZH: Readonly<Record<string, string>> = {
  hello: '你好',
  'thank you': '谢谢',
  'how is the weather today': '今天天气怎么样',
  restroom: '洗手间',
};

export class MockBackend {
  private constructor() {}

  static translate(text: string, targetLang: string): string {
    const trimmed = text.trim();
    if (trimmed.length === 0) return '';
    let end = trimmed.length;
    while (end > 0 && '?.!'.includes(trimmed.charAt(end - 1))) end--;
    const normalized = trimmed.slice(0, end).toLowerCase();
    switch (targetLang.toLowerCase()) {
      case 'en':
        return EN_TO_EN[normalized] ?? `[Mock EN] ${trimmed}`;
      case 'ja':
      case 'jp':
        return EN_TO_JA[normalized] ?? `[Mock JA] ${trimmed}`;
      case 'zh':
      case 'cn':
        return EN_TO_ZH[normalized] ?? `[Mock ZH] ${trimmed}`;
      case 'ko':
      case 'kr':
        return `[Mock KO] ${trimmed}`;
      default:
        return `[Mock ${targetLang}] ${trimmed}`;
    }
  }

  static weather(): MockWeather {
    return {
      city: 'Seoul',
      tempC: 22,
      condition: 'Sunny',
      icon: 1,
    };
  }

  static calendar(): MockCalendarEvent[] {
    return [
      { title: 'Design review', time: '10:00-11:00', location: 'Meeting room A' },
      { title: 'Lunch walk', time: '12:30-13:00', location: 'Park' },
      { title: 'Development meeting', time: '15:00-16:00', location: 'Online' },
    ];
  }

  static sampleNotes(): MockNote[] {
    return [
      {
        id: 1,
        title: 'Welcome',
        body: 'This is a sample note from Odd Realities. You can send it to the glasses screen.',
      },
    ];
  }

  static sampleQuicklist(): MockQuickItem[] {
    return [
      { id: 1, text: 'Drink water', done: false },
      { id: 2, text: 'Bring an umbrella', done: true },
    ];
  }

  static briefingText(weather: MockWeather, events: readonly MockCalendarEvent[]): string {
    const lines: string[] = [
      `${weather.city} ${weather.condition} ${weather.tempC}°C\n`,
    ];
    if (events.length === 0) {
      lines.push('No events today.');
    } else {
      lines.push(`Today's events: ${events.length}\n`);
      for (const event of events) {
        lines.push(`• ${event.time} ${event.title}\n`);
      }
    }
    return lines.join('');
  }

  static quicklistText(items: readonly MockQuickItem[]): string {
    let text = '';
    if (items.length === 0) text += 'No tasks.';
    for (const item of items) {
      text += `${item.done ? '☑ ' : '☐ '}${item.text}\n`;
    }
    return text.trimEnd();
  }

  static aiAnswer(
    question: string,
    context: string,
    nowMs: number,
    offsetMinutes = 0,
  ): string {
    const trimmed = question.trim();
    const time = formatHourMinute(nowMs, offsetMinutes);
    const today = formatMonthDayWeekday(nowMs, offsetMinutes);
    const lower = trimmed.toLowerCase();
    if (lower.includes('weather')) {
      return 'It is sunny and 22°C today. Low chance of rain. (Local mock AI)';
    }
    if (lower.includes('time')) {
      return `It is ${time} now. (Local mock AI)`;
    }
    if (lower.includes('schedule') || lower.includes('calendar')) {
      return `Today (${today}) has 3 events: Design review, Lunch walk, Development meeting. (Local mock AI)`;
    }
    if (lower.includes('translate') || lower.includes('translation')) {
      return 'Open the Translate (0x05) mini app for real-time translation. (Local mock AI)';
    }
    if (lower.includes('ring') || lower.includes('r1') || lower.includes('heart')) {
      return 'You can check heart rate, steps, SpO2, temperature, and HRV status from the R1 ring. (Local mock AI)';
    }
    if (lower.includes('help')) {
      return context.trim().length > 0
        ? context
        : 'You can use G2 settings, EvenHub screens, translation, notes, quicklist, teleprompter, and Even AI. (Local mock AI)';
    }
    if (trimmed.length === 0) return 'How can I help? (Local mock AI)';
    return `This is a local mock AI response to "${trimmed}". It answers inside the app without a cloud account.`;
  }

  static transcribeText(utterance: string): string {
    const trimmed = utterance.trim();
    return trimmed.length === 0 ? 'This is a transcription result.' : trimmed;
  }

  static conversateSummary(turns: readonly string[]): string {
    if (turns.length === 0) return 'No conversation yet.';
    return `Conversation summary: ${turns.slice(-3).join(' / ')}`;
  }
}
