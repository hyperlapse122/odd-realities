import { R1HealthFrameUi } from '../model/models.js';
import { formatInt64, parseInt64 } from '../num/int64.js';

export const RAW_STORE_HEADER =
  '# GoMore local RAW export (no API) — epochMs/module/cmd/sub/status/metric/time/summary/values/hex';

const INTEGER_PATTERN = /^[+-]?\d+$/;
const INT32_MIN = -2_147_483_648;
const INT32_MAX = 2_147_483_647;

function parseIntOrNull(text: string): number | null {
  if (!INTEGER_PATTERN.test(text)) return null;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    return null;
  }
  return value;
}

function sanitizeField(value: string, replacement: string): string {
  return value
    .replace(/\t/g, replacement)
    .replace(/\n/g, ' ')
    .replace(/\r/g, ' ');
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function formatHealthFrame(frame: R1HealthFrameUi): string {
  const cleanSummary = frame.summary
    .replace(/\t/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\r/g, ' ');
  const values = Object.entries(frame.values)
    .map(([key, value]) => `${key}=${value}`)
    .join(',');
  return [
    formatInt64(frame.epochMs),
    frame.moduleWire.toString(),
    frame.cmdWire.toString(),
    frame.subWire.toString(),
    frame.status.toString(),
    sanitizeField(frame.metric, '_'),
    sanitizeField(frame.time, '_'),
    cleanSummary,
    sanitizeField(values, ' '),
    sanitizeField(frame.hex, ' '),
  ].join('\t');
}

export function parseHealthFrame(line: string): R1HealthFrameUi | null {
  if (line.trim().length === 0 || line.startsWith('#')) return null;
  const parts = line.split('\t');
  if (parts.length < 10) return null;
  const epochMs = parseInt64(parts[0]!);
  if (epochMs === null) return null;
  const values: Record<string, number> = {};
  for (const entry of parts[8]!.split(',')) {
    const separator = entry.indexOf('=');
    if (separator <= 0) continue;
    const value = parseIntOrNull(entry.slice(separator + 1));
    if (value === null) continue;
    values[entry.slice(0, separator)] = value;
  }
  return {
    time: parts[6]!,
    metric: parts[5]!,
    summary: parts[7]!,
    hex: parts[9]!,
    values,
    epochMs,
    moduleWire: parseIntOrNull(parts[1]!) ?? 0,
    cmdWire: parseIntOrNull(parts[2]!) ?? 0,
    subWire: parseIntOrNull(parts[3]!) ?? 0,
    status: parseIntOrNull(parts[4]!) ?? 0,
  };
}

export function formatRawExport(rawTsv: string): string | null {
  const valid = splitLines(rawTsv).filter(
    (line) => parseHealthFrame(line) !== null,
  );
  if (valid.length === 0) return null;
  return `${RAW_STORE_HEADER}\n${valid.join('\n')}\n`;
}

export class GoMoreRawStore {
  static readonly MAX_LINES = 2000;

  private cachedCount: number | null = null;
  private rawContent: string;
  private exportedContent: string | null = null;

  constructor(initialTsv = '') {
    this.rawContent = initialTsv;
  }

  get rawTsv(): string {
    return this.rawContent;
  }

  get exportTsv(): string | null {
    return this.exportedContent;
  }

  append(frame: R1HealthFrameUi): boolean {
    let line: string;
    try {
      line = formatHealthFrame(frame);
    } catch {
      return false;
    }
    const previous = this.cachedCount ?? this.countLines();
    this.rawContent += `${line}\n`;
    this.cachedCount = previous + 1;
    if (previous + 1 > GoMoreRawStore.MAX_LINES) this.trim();
    return true;
  }

  load(limit = 200): R1HealthFrameUi[] {
    if (this.rawContent.length === 0) return [];
    const parsed: R1HealthFrameUi[] = [];
    for (const line of splitLines(this.rawContent)) {
      const frame = parseHealthFrame(line);
      if (frame !== null) parsed.push(frame);
    }
    this.cachedCount = parsed.length;
    if (limit <= 0) return [];
    return parsed.slice(-limit);
  }

  count(): number {
    return this.cachedCount ?? 0;
  }

  exportText(): string | null {
    const exported = formatRawExport(this.rawContent);
    if (exported === null) return null;
    this.exportedContent = exported;
    return exported;
  }

  clear(): void {
    this.rawContent = '';
    this.exportedContent = null;
    this.cachedCount = 0;
  }

  private countLines(): number {
    let count = 0;
    for (const line of splitLines(this.rawContent)) {
      if (parseHealthFrame(line) !== null) count += 1;
    }
    return count;
  }

  private trim(maxLines: number = GoMoreRawStore.MAX_LINES): void {
    const lines = splitLines(this.rawContent);
    if (lines.length <= maxLines) return;
    const kept = lines.slice(-maxLines);
    this.rawContent = `${kept.join('\n')}\n`;
    let count = 0;
    for (const line of kept) {
      if (parseHealthFrame(line) !== null) count += 1;
    }
    this.cachedCount = count;
  }
}
