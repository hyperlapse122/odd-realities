#!/usr/bin/env python3
"""Filter firmware test output before it reaches a public CI log or artifact.

A failing test can print the firmware's own log or bytes read from its image. Only lines
the test runners write pass: results, error classes and source locations. Everything else
is counted and withheld. Rerun the test locally to see it.
"""
import re
import sys
from pathlib import Path

ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')
RUNNER_LINES = re.compile(
    # cargo nextest: "PASS [   1.234s] (1/9) crate::binary test", "Summary [ ...", "SLOW [> 60.000s] ..."
    r'\s+[A-Z][\w +-]* \[[> ]*[\d.]+s\] (?:\(\s*[\d─]*/?[\d─]*\) \S+ \S+|\d+(?:/\d+)? tests? run: [\w ,():]*)'
    r'|\s+Starting \d+ tests? across \d+ binar(?:y|ies)(?: \([\w ,;]+\))?'
    r'|\s+Cancell?ing due to (?:test failure|interrupt|signal|terminate signal)(?:: \d+ tests? still running)?'
    r'|error: test run failed'
    # Vitest: results, failure headings, stack frames and totals
    r'|\s*(?:[✓×↓]|FAIL ) tests/\S+\.test\.ts\b.*'
    r'|\s*❯ (?:\S+ )?\(?[\w./@-]+:\d+:\d+\)?'
    r'|\s*(?:Test Files|Tests|Errors)  \d+ (?:passed|failed|skipped|errors?)\b.*'
)
PANIC = re.compile(r"\s*thread '.*' .*panicked at (\S+):\d+:\d+:")
ERROR_CLASS = re.compile(r'\s*((?:Assertion|Type|Range|Reference|Syntax)?Error): ')
STANDARD_MESSAGES = (
    'assertion `left == right` failed',
    'assertion `left != right` failed',
    'called `Result::unwrap()` on an `Err` value',
    'called `Result::unwrap_err()` on an `Ok` value',
    'called `Option::unwrap()` on a `None` value',
)
LITERAL = re.compile(r'"([^"{\\\n]{8,})')
MAX_LINE = 300


def panic_message(line, source):
    """Return the text that the panicking source file wrote, or None for a bare value.

    Only the matching literal is safe: anything after it is a formatted value.
    """
    try:
        literals = LITERAL.findall(Path(source).read_text(encoding='utf-8'))
    except OSError:
        literals = []
    message = line.strip()
    matches = [text for text in (*STANDARD_MESSAGES, *literals) if message.startswith(text)]
    return '    ' + max(matches, key=len) if matches else None


def redact(lines):
    panic_source = None
    withheld = 0
    for raw in lines:
        line = ANSI.sub('', raw.rstrip('\r\n'))
        line = ''.join(c if c.isprintable() or c == '\t' else '?' for c in line)
        if not line.strip():
            continue
        elif panic_source:
            shown = panic_message(line, panic_source)
            panic_source = None
        elif panic := PANIC.fullmatch(line):
            shown = line
            panic_source = panic[1]
        elif RUNNER_LINES.fullmatch(line):
            shown = line
        elif error := ERROR_CLASS.match(line):
            shown = error[1]
        else:
            shown = None
        if shown is None:
            withheld += 1
            continue
        if withheld:
            yield f'    [{withheld} lines withheld]'
            withheld = 0
        yield shown[:MAX_LINE]
    if withheld:
        yield f'    [{withheld} lines withheld]'


def main():
    text = (line.decode('utf-8', 'replace') for line in sys.stdin.buffer)
    for line in redact(text):
        print(line, flush=True)


if __name__ == '__main__':
    main()
