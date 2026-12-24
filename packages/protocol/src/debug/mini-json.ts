import { parseInt64 } from '../num/int64.js';
import { formatJavaDouble } from '../num/jvm-number.js';

export class MiniJsonReal {
  constructor(readonly value: number) {}

  valueOf(): number {
    return this.value;
  }

  toString(): string {
    return formatJavaDouble(this.value);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Map)
  );
}

function writeString(out: string[], value: string): void {
  out.push('"');
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    switch (code) {
      case 0x22:
        out.push('\\"');
        break;
      case 0x5c:
        out.push('\\\\');
        break;
      case 0x08:
        out.push('\\b');
        break;
      case 0x0c:
        out.push('\\f');
        break;
      case 0x0a:
        out.push('\\n');
        break;
      case 0x0d:
        out.push('\\r');
        break;
      case 0x09:
        out.push('\\t');
        break;
      default:
        if (code < 0x20) {
          out.push(`\\u${code.toString(16).padStart(4, '0')}`);
        } else {
          out.push(value.charAt(index));
        }
        break;
    }
  }
  out.push('"');
}

function writeValue(out: string[], value: unknown): void {
  if (value === null || value === undefined) {
    out.push('null');
    return;
  }
  if (typeof value === 'string') {
    writeString(out, value);
    return;
  }
  if (typeof value === 'boolean') {
    out.push(value ? 'true' : 'false');
    return;
  }
  if (value instanceof MiniJsonReal) {
    out.push(Number.isFinite(value.value) ? formatJavaDouble(value.value) : 'null');
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      out.push('null');
      return;
    }
    if (Number.isSafeInteger(value) && !Object.is(value, -0)) {
      out.push(String(value));
      return;
    }
    out.push(formatJavaDouble(value));
    return;
  }
  if (typeof value === 'bigint') {
    out.push(value.toString());
    return;
  }
  if (Array.isArray(value)) {
    out.push('[');
    value.forEach((item, index) => {
      if (index > 0) out.push(',');
      writeValue(out, item);
    });
    out.push(']');
    return;
  }
  if (value instanceof Map) {
    out.push('{');
    let first = true;
    for (const [key, item] of value) {
      if (!first) out.push(',');
      first = false;
      writeString(out, String(key));
      out.push(':');
      writeValue(out, item);
    }
    out.push('}');
    return;
  }
  if (value instanceof Set) {
    out.push('[');
    let first = true;
    for (const item of value) {
      if (!first) out.push(',');
      first = false;
      writeValue(out, item);
    }
    out.push(']');
    return;
  }
  if (isRecord(value)) {
    out.push('{');
    let first = true;
    for (const [key, item] of Object.entries(value)) {
      if (!first) out.push(',');
      first = false;
      writeString(out, key);
      out.push(':');
      writeValue(out, item);
    }
    out.push('}');
    return;
  }
  writeString(out, String(value));
}

class Parser {
  private pos = 0;

  constructor(private readonly source: string) {}

  get position(): number {
    return this.pos;
  }

  eof(): boolean {
    return this.pos >= this.source.length;
  }

  skipWhitespace(): void {
    while (this.pos < this.source.length) {
      const char = this.source.charAt(this.pos);
      if (char === ' ' || char === '\n' || char === '\r' || char === '\t') {
        this.pos += 1;
      } else {
        break;
      }
    }
  }

  parseValue(): unknown {
    this.skipWhitespace();
    if (this.eof()) throw new Error('unexpected end of input');
    const char = this.source.charAt(this.pos);
    switch (char) {
      case '{':
        return this.parseObject();
      case '[':
        return this.parseArray();
      case '"':
        return this.parseString();
      case 't':
        return this.parseLiteral('true', true);
      case 'f':
        return this.parseLiteral('false', false);
      case 'n':
        return this.parseLiteral('null', null);
      default:
        if (char === '-' || this.isDigit(char)) return this.parseNumber();
        throw new Error(`unexpected '${char}' at ${this.pos}`);
    }
  }

  private isDigit(char: string): boolean {
    return char >= '0' && char <= '9';
  }

  private parseLiteral(word: string, value: unknown): unknown {
    if (!this.source.startsWith(word, this.pos)) {
      throw new Error(`invalid literal at ${this.pos}`);
    }
    this.pos += word.length;
    return value;
  }

  private parseObject(): Record<string, unknown> {
    this.expect('{');
    const map: Record<string, unknown> = {};
    this.skipWhitespace();
    if (this.peek() === '}') {
      this.pos += 1;
      return map;
    }
    while (true) {
      this.skipWhitespace();
      if (this.peek() !== '"') {
        throw new Error(`expected string key at ${this.pos}`);
      }
      const key = this.parseString();
      this.skipWhitespace();
      this.expect(':');
      this.skipWhitespace();
      const value = this.parseValue();
      Object.defineProperty(map, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      this.skipWhitespace();
      switch (this.peek()) {
        case ',':
          this.pos += 1;
          break;
        case '}':
          this.pos += 1;
          return map;
        default:
          throw new Error(`expected ',' or '}' at ${this.pos}`);
      }
    }
  }

  private parseArray(): unknown[] {
    this.expect('[');
    const list: unknown[] = [];
    this.skipWhitespace();
    if (this.peek() === ']') {
      this.pos += 1;
      return list;
    }
    while (true) {
      this.skipWhitespace();
      list.push(this.parseValue());
      this.skipWhitespace();
      switch (this.peek()) {
        case ',':
          this.pos += 1;
          break;
        case ']':
          this.pos += 1;
          return list;
        default:
          throw new Error(`expected ',' or ']' at ${this.pos}`);
      }
    }
  }

  private parseString(): string {
    this.expect('"');
    const parts: string[] = [];
    while (true) {
      if (this.eof()) throw new Error('unterminated string');
      const char = this.source.charAt(this.pos);
      this.pos += 1;
      if (char === '"') return parts.join('');
      if (char !== '\\') {
        parts.push(char);
        continue;
      }
      if (this.eof()) throw new Error('unterminated escape');
      const escape = this.source.charAt(this.pos);
      this.pos += 1;
      switch (escape) {
        case '"':
          parts.push('"');
          break;
        case '\\':
          parts.push('\\');
          break;
        case '/':
          parts.push('/');
          break;
        case 'b':
          parts.push('\b');
          break;
        case 'f':
          parts.push('\f');
          break;
        case 'n':
          parts.push('\n');
          break;
        case 'r':
          parts.push('\r');
          break;
        case 't':
          parts.push('\t');
          break;
        case 'u': {
          if (this.pos + 4 > this.source.length) {
            throw new Error('bad unicode escape');
          }
          const hex = this.source.slice(this.pos, this.pos + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new Error('bad unicode escape');
          }
          parts.push(String.fromCharCode(Number.parseInt(hex, 16)));
          this.pos += 4;
          break;
        }
        default:
          throw new Error(`bad escape '\\${escape}'`);
      }
    }
  }

  private parseNumber(): number | bigint | MiniJsonReal {
    const start = this.pos;
    if (this.peek() === '-') this.pos += 1;
    while (this.pos < this.source.length && this.isDigit(this.source.charAt(this.pos))) {
      this.pos += 1;
    }
    let isDouble = false;
    if (this.peek() === '.') {
      isDouble = true;
      this.pos += 1;
      while (this.pos < this.source.length && this.isDigit(this.source.charAt(this.pos))) {
        this.pos += 1;
      }
    }
    if (this.peek() === 'e' || this.peek() === 'E') {
      isDouble = true;
      this.pos += 1;
      if (this.peek() === '+' || this.peek() === '-') this.pos += 1;
      while (this.pos < this.source.length && this.isDigit(this.source.charAt(this.pos))) {
        this.pos += 1;
      }
    }
    const token = this.source.slice(start, this.pos);
    if (!isDouble) {
      const value = parseInt64(token);
      if (value === null) throw new Error(`bad number '${token}'`);
      return value;
    }
    const parsed = Number(token);
    if (Number.isNaN(parsed)) {
      throw new Error(`bad number '${token}'`);
    }
    return Number.isFinite(parsed) && Number.isSafeInteger(parsed) && !Object.is(parsed, -0)
      ? new MiniJsonReal(parsed)
      : parsed;
  }

  private peek(): string {
    return this.pos < this.source.length ? this.source.charAt(this.pos) : '\u0000';
  }

  private expect(char: string): void {
    if (this.peek() !== char) {
      throw new Error(`expected '${char}' at ${this.pos}`);
    }
    this.pos += 1;
  }
}

export class MiniJson {
  private constructor() {}

  static parse(text: string): unknown {
    const parser = new Parser(text);
    const value = parser.parseValue();
    parser.skipWhitespace();
    if (!parser.eof()) {
      throw new Error(`trailing data at ${parser.position}`);
    }
    return value;
  }

  static stringify(value: unknown): string {
    const out: string[] = [];
    writeValue(out, value);
    return out.join('');
  }
}
