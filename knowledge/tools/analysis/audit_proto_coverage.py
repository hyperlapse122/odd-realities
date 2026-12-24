#!/usr/bin/env python3
"""Compare recovered protobuf registrations with their generated assembly.

Pass a private Blutter output directory after running parse_proto.py. This check
covers the assembly files that were emitted. It does not establish that the
application, unreachable classes, or extracted field types are complete.
"""
import argparse
import collections
import json
from pathlib import Path
import re


CLASS = re.compile(r'^class (\w+) extends GeneratedMessage\b', re.MULTILINE)
BUILDER = re.compile(r'^\s*static BuilderInfo _i\(\)', re.MULTILINE)
FIELD_CALL = re.compile(r';\s*\[[^\n]*\]\s*BuilderInfo::(\w+)')


def audit(output: Path, all_packages: bool = False) -> dict:
    asm = output / 'asm'
    pattern = '**/*.pb.dart' if all_packages else 'even_connect/g*/proto/generated/**/*.pb.dart'
    files = sorted(asm.glob(pattern))
    if not files:
        raise ValueError('no generated protobuf assembly files found')
    filename = 'proto_schema_all_raw.json' if all_packages else 'proto_schema_raw.json'
    extracted = json.loads((output / filename).read_text())
    indexed = {(row['file'], row['class']): row for row in extracted}
    if len(indexed) != len(extracted):
        raise ValueError('duplicate generated class in extracted schema')
    issues = []
    classes = builder_count = field_calls = 0
    for path in files:
        source = path.read_text(errors='replace')
        matches = list(CLASS.finditer(source))
        relative = path.relative_to(asm).as_posix()
        classes += len(matches)
        for i, match in enumerate(matches):
            section = source[match.end():matches[i + 1].start() if i + 1 < len(matches) else len(source)]
            starts = list(BUILDER.finditer(section))
            builder_count += len(starts)
            key = (relative, match.group(1))
            row = indexed.pop(key, None)
            if len(starts) != 1 or row is None:
                issues.append(f'{key}: expected one builder and one extracted class')
                continue
            end = re.search(r'^  \}', section[starts[0].end():], re.MULTILINE)
            if not end:
                issues.append(f'{key}: missing builder end')
                continue
            block = section[starts[0].end():starts[0].end() + end.start()]
            methods = [x for x in FIELD_CALL.findall(block) if x not in ('BuilderInfo', 'oo')]
            field_calls += len(methods)
            fields = row['fields']
            if collections.Counter(methods) != collections.Counter(f['meth'] for f in fields):
                issues.append(f'{key}: field registration methods differ')
            tags = [f.get('tag') for f in fields]
            if any(f.get('name') is None or f.get('tag') is None or f.get('type') is None for f in fields):
                issues.append(f'{key}: unresolved field name, tag, or type')
            if len(tags) != len(set(tags)):
                issues.append(f'{key}: duplicate tag')
    issues.extend(f'{key}: extracted class missing from assembly' for key in indexed)
    if not classes:
        issues.append('no generated message classes found')
    return {'generated_files': len(files), 'classes': classes, 'builders': builder_count,
            'field_registrations': field_calls, 'issues': issues}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--all', action='store_true', help='include every emitted protobuf package')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    report = audit(args.output, args.all)
    print(json.dumps(report, indent=2))
    return int(bool(report['issues']))


if __name__ == '__main__':
    raise SystemExit(main())
