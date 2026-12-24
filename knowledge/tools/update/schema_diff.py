#!/usr/bin/env python3
"""Compare two proto schema/enum snapshots produced by parse_proto.py/extract_enums.py.

Exit 0 on success (or no differences), 1 on changes when --fail-on-diff is set.
"""
import argparse
import json
import sys


def load_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def schema_map(schema):
    messages = {}
    for m in schema:
        name = m.get('class') or '<unnamed>'
        key = name
        if key in messages:
            key = f"{name} [{m.get('file', '?')}]"
        messages[key] = m
    return messages


def field_key(field):
    tag = field.get('tag')
    return tag if tag is not None else field.get('name')


def field_view(field):
    view = {
        'name': field.get('name'),
        'tag': field.get('tag'),
        'type': field.get('type'),
        'repeated': bool(field.get('repeated')),
        'meth': field.get('meth'),
        'kind': field.get('kind'),
    }
    return view


def sort_key(value):
    if isinstance(value, int):
        return (0, value, '')
    if value is None:
        return (2, 0, '')
    return (1, 0, str(value))


def diff_schema(old, new):
    old_msgs, new_msgs = schema_map(old), schema_map(new)
    out = []
    for name in sorted(set(new_msgs) - set(old_msgs)):
        m = new_msgs[name]
        out.append(f"+ message {name} ({len(m.get('fields', []))} fields, {m.get('file')})")
    for name in sorted(set(old_msgs) - set(new_msgs)):
        m = old_msgs[name]
        out.append(f"- message {name} ({len(m.get('fields', []))} fields, {m.get('file')})")
    for name in sorted(set(old_msgs) & set(new_msgs)):
        of = {field_key(f): f for f in old_msgs[name].get('fields', [])}
        nf = {field_key(f): f for f in new_msgs[name].get('fields', [])}
        for key in sorted(nf, key=sort_key):
            if key not in of:
                f = nf[key]
                out.append(f"  + {name}.{f.get('name')} tag={f.get('tag')} type={f.get('type')} "
                           f"repeated={bool(f.get('repeated'))} meth={f.get('meth')}")
            else:
                ov, nv = field_view(of[key]), field_view(nf[key])
                if ov != nv:
                    changes = ', '.join(f"{k}: {ov[k]!r}->{nv[k]!r}" for k in ov if ov[k] != nv[k])
                    out.append(f"  ~ {name}.tag={key} ({changes})")
        for key in sorted(set(of) - set(nf), key=sort_key):
            f = of[key]
            out.append(f"  - {name}.{f.get('name')} tag={f.get('tag')} type={f.get('type')}")
    return out


def diff_enums(old, new):
    out = []
    for name in sorted(set(new) - set(old)):
        out.append(f"+ enum {name} ({len(new[name])} values)")
    for name in sorted(set(old) - set(new)):
        out.append(f"- enum {name} ({len(old[name])} values)")
    for name in sorted(set(old) & set(new)):
        ov, nv = old[name], new[name]
        for k in sorted(set(nv) - set(ov), key=int):
            out.append(f"  + {name}.{k} = {nv[k]}")
        for k in sorted(set(ov) - set(nv), key=int):
            out.append(f"  - {name}.{k} = {ov[k]}")
        for k in sorted(set(ov) & set(nv), key=int):
            if ov[k] != nv[k]:
                out.append(f"  ~ {name}.{k}: {ov[k]!r} -> {nv[k]!r}")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('old_schema')
    ap.add_argument('new_schema')
    ap.add_argument('--old-enums')
    ap.add_argument('--new-enums')
    ap.add_argument('--json', action='store_true', help='emit JSON {messages,enums} instead of text')
    ap.add_argument('--fail-on-diff', action='store_true', help='exit 1 when any change is found')
    args = ap.parse_args()
    if bool(args.old_enums) != bool(args.new_enums):
        ap.error('--old-enums and --new-enums must be given together')
    msg_changes = diff_schema(load_json(args.old_schema), load_json(args.new_schema))
    enum_changes = []
    if args.old_enums:
        enum_changes = diff_enums(load_json(args.old_enums), load_json(args.new_enums))
    changed = bool(msg_changes or enum_changes)
    if args.json:
        print(json.dumps({'messages': msg_changes, 'enums': enum_changes, 'changed': changed}, ensure_ascii=False, indent=1))
    else:
        for line in msg_changes:
            print(line)
        for line in enum_changes:
            print(line)
        if not changed:
            print('no schema/enum changes')
    if changed and args.fail_on_diff:
        sys.exit(1)


if __name__ == '__main__':
    main()
