#!/usr/bin/env python3
"""Filter firmware test output before it reaches a public CI log or artifact.

A failing test can print bytes it read from a firmware image, so long byte runs are
replaced and every line is reduced to bounded printable text.
"""
import re
import sys

MAX_LINE = 600
ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')
BYTE_RUNS = re.compile(
    # Hex, packed or separated: 0a1b2c..., "0a 1b 2c", "0a:1b:2c"
    r'(?:(?:0x)?[0-9a-fA-F]{2}[ ,:]{0,2}){16,}'
    # Decimal byte lists as Debug and JSON print them: 12, 0, 255, ...
    r'|(?:\b\d{1,3},\s*){16,}(?:\d{1,3})?'
    # Escaped byte strings: \x00\x01..., \u0000...
    r'|(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\}|[0-7nrt"\'\\])[^\\\s]{0,3}){8,}'
    # Base64 and other unbroken encodings
    r'|[A-Za-z0-9+/=]{64,}'
)
# Pretty-printed arrays put one element on each line, and assertion diffs mark it with - or +.
LONE_BYTE = re.compile(r'^\s*[-+]?\s*(?:0x[0-9a-fA-F]{1,2}|\d{1,3}),?\s*$')
LONE_BYTES_SHOWN = 8


def clean(line):
    line = ''.join(c if c.isprintable() or c == '\t' else '?' for c in line)
    line = BYTE_RUNS.sub('[bytes redacted]', line)
    if len(line) > MAX_LINE:
        line = line[:MAX_LINE] + ' [line truncated]'
    return line


def redact(lines):
    lone = 0
    for raw in lines:
        line = ANSI.sub('', raw.rstrip('\r\n'))
        if LONE_BYTE.match(line):
            lone += 1
            if lone == LONE_BYTES_SHOWN + 1:
                yield '[bytes redacted]'
            if lone > LONE_BYTES_SHOWN:
                continue
        else:
            lone = 0
        yield clean(line)


def main():
    text = (line.decode('utf-8', 'replace') for line in sys.stdin.buffer)
    for line in redact(text):
        print(line, flush=True)


if __name__ == '__main__':
    main()
