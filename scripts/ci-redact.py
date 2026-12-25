#!/usr/bin/env python3
"""Filter firmware test output before it reaches a public CI log or artifact.

A failing test can print the firmware's own log or bytes read from its image. Once the
tests start, only lines the test runners write pass: results, error classes and source
locations. Everything else is counted and withheld. Rerun the test locally to see it.
"""
import re
import sys
from pathlib import Path

ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')
TESTS_START = re.compile(r'\s*Nextest run ID |\s*RUN  v\d')
RUNNER_LINES = re.compile(
    # cargo nextest: "PASS [   1.234s] (1/9) crate::binary test", "Summary [ ...", "SLOW [> 60.000s] ..."
    r'\s+[A-Z][\w -]* \[[> ]*[\d.]+s\] .*'
    r'|\s+Starting \d+ tests? across .*'
    r'|\s+Cancell?ing due to .*'
    r'|error: test run failed'
    # Vitest: results, failure headings, stack frames and totals
    r'|\s*[✓×↓] tests/.*'
    r'|\s*FAIL  tests/.*'
    r'|\s*❯ (?:\S+ )?\(?[\w./@-]+:\d+:\d+\)?'
    r'|\s*(?:Test Files|Tests|Errors|Duration)  .*'
)
PANIC = re.compile(r"\s*thread '.*' .*panicked at (\S+):\d+:\d+:")
ERROR_CLASS = re.compile(r'\s*(\w*Error): ')
STANDARD_MESSAGES = ('assertion `', 'called `Result::', 'called `Option::')
LITERAL = re.compile(r'"([^"{\\\n]{8,})')
MAX_LINE = 300


def panic_message(line, source):
    """Return the part of a panic message that its source file wrote, or None.

    A message can be a bare `{log}`, so it must start with text from the source. What
    follows the first colon is a formatted value.
    """
    message = line.strip()
    try:
        literals = LITERAL.findall(Path(source).read_text(encoding='utf-8'))
    except OSError:
        literals = []
    if message.startswith((*STANDARD_MESSAGES, *literals)):
        return '    ' + message.split(': ', 1)[0]
    return None


def redact(lines):
    started = False
    panic_source = None
    withheld = 0
    for raw in lines:
        line = ANSI.sub('', raw.rstrip('\r\n'))
        line = ''.join(c if c.isprintable() or c == '\t' else '?' for c in line)
        if not started:
            started = bool(TESTS_START.match(line))
            shown = line
        elif not line.strip():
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
