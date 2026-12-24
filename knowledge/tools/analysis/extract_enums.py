#!/usr/bin/env python3
"""Extract generated protobuf enums from blutter objs.txt/pp.txt into JSON.

blutter prints enum constants in `objs.txt` as:

    Obj!ConversateCtrlCmd@45899e1 : {
      Super!ProtobufEnum : {
        off_8: int(0x2),
        off_10: "CLOSE"
      }
    }

`pp.txt` has the same blocks with a `[pp+0x...]` prefix, but only for objects
referenced from the object pool. Prefer `objs.txt` so enum constants that are
not referenced in code are still captured.

Only blocks whose superclass is ProtobufEnum are kept. Runtime/UI enums
(`Super!_Enum`, `Super!Enum`, etc.) are ignored, and later duplicate objects
do not overwrite the protobuf values.

Usage: extract_enums.py <objs.txt|pp.txt> <out.json>
"""
import argparse
import json
import re
import sys

OBJ_RE = re.compile(r'(?:\[pp\+0x[0-9a-fA-F]+\]\s+)?Obj!([A-Za-z_][A-Za-z0-9_]*)@[0-9a-fA-F]+\s*:\s*\{')
VALUE_RE = re.compile(r'off_8:\s*int\((?P<value>-?0x[0-9a-fA-F]+|-?\d+)\)')
NAME_RE = re.compile(r'off_10:\s*"(?P<name>[^"]*)"')


def extract(text):
    lines = text.splitlines()
    enums = {}
    i = 0
    while i < len(lines):
        m = OBJ_RE.search(lines[i])
        if not m:
            i += 1
            continue
        name = m.group(1)
        depth = lines[i].count('{') - lines[i].count('}')
        j = i + 1
        block = []
        while j < len(lines) and depth > 0:
            depth += lines[j].count('{') - lines[j].count('}')
            block.append(lines[j])
            j += 1
        body = '\n'.join(block)
        if 'Super!ProtobufEnum' not in body:
            i = j
            continue
        vm = VALUE_RE.search(body)
        nm = NAME_RE.search(body)
        if vm and nm:
            value = int(vm.group('value'), 0)
            enums.setdefault(name, {})[value] = nm.group('name')
        i = j
    # Stable numeric key order, matching proto_enums.json and human-readable diffs.
    return {name: {str(k): vals[k] for k in sorted(vals)} for name, vals in sorted(enums.items())}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('pp')
    ap.add_argument('out')
    args = ap.parse_args()
    enums = extract(open(args.pp, errors='ignore').read())
    with open(args.out, 'w') as f:
        json.dump(enums, f, indent=1)
    print(f'enums={len(enums)} values={sum(len(v) for v in enums.values())}', file=sys.stderr)


if __name__ == '__main__':
    main()
