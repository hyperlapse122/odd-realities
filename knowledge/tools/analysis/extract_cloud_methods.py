#!/usr/bin/env python3
"""Extract HTTP method hints for catalogued API paths from blutter asm.

Usage:
  python3 knowledge/tools/analysis/extract_cloud_methods.py \
      /path/to/blutter_out/asm /path/to/external/cloud-endpoints.json /path/to/external/cloud-methods.json

Only path occurrences whose nearby call target identifies a method are
recorded. Unknown methods stay absent; the OpenAPI builder marks those paths
`x-method-status: unknown` rather than guessing.
"""
import argparse
import json
import re
from collections import defaultdict
from pathlib import Path

PATH_LITERAL_RE = re.compile(r'\[pp\+0x[0-9a-f]+\]\s*"([^"]+)"')
FUNCTION_RE = re.compile(r'^  (?:static |_ |[A-Za-z_\[\]])[^\n]*\([^\n]*\)')
CALL_RE = re.compile(
    r'\] [A-Za-z0-9_]+::('
    r'get|post|put|delete|patch|'
    r'upload|lineStream|'
    r'request(?:Get|Post|Put|Delete|Patch)|'
    r'prepare[A-Za-z0-9]*(?:Get|Post|Put|Delete|Patch)|'
    r'_?(?:get|post|put|delete|patch)[A-Z][A-Za-z0-9_]*'
    r')\b')
PREP_RE = re.compile(r'\br0 = (prepare[A-Za-z0-9]*(?:Get|Post|Put|Delete|Patch)|request(?:Get|Post|Put|Delete|Patch))\b')


def method_from_call(raw):
    low = raw.lower()
    if raw == 'upload':
        return 'post'
    if low in ('get', 'post', 'put', 'delete', 'patch'):
        return low
    if low.startswith('linestream'):
        return None
    for verb in ('delete', 'patch', 'post', 'put', 'get'):
        if verb in low:
            return verb
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('asm_dir')
    ap.add_argument('catalog_json')
    ap.add_argument('out_json')
    args = ap.parse_args()

    catalog = json.loads(Path(args.catalog_json).read_text(encoding='utf-8'))
    raw_to_path = {}
    for e in catalog['endpoints']:
        for raw in e.get('raw_variants', [e['path']]):
            raw_to_path[raw.split('?', 1)[0]] = e['path']

    asm_root = Path(args.asm_dir)
    found = defaultdict(lambda: defaultdict(list))
    for f in sorted(asm_root.rglob('*.dart')):
        lines = f.read_text(encoding='utf-8', errors='ignore').splitlines()
        for i, line in enumerate(lines):
            if not any(p in line for p in ('/v2/', '/v1/', '/api/', '/g/')):
                continue
            m = PATH_LITERAL_RE.search(line)
            if not m:
                continue
            base = m.group(1).replace('\\?', '?').split('?', 1)[0]
            if base not in raw_to_path:
                continue
            path = raw_to_path[base]
            method = None
            call_line = None
            call_name = None
            for j in range(i + 1, min(len(lines), i + 160)):
                if j > i and FUNCTION_RE.match(lines[j]):
                    break
                cm = CALL_RE.search(lines[j])
                if cm:
                    candidate = cm.group(1)
                    method = method_from_call(candidate)
                    if method:
                        call_line = j
                        call_name = candidate
                        break
                pm = PREP_RE.search(lines[j])
                if pm:
                    candidate = pm.group(1)
                    method = method_from_call(candidate)
                    if method:
                        call_line = j
                        call_name = candidate
                        break
            if not method:
                continue
            loc = 'body' if call_name == 'upload' else ''
            for j in range(i, call_line + 1):
                s = lines[j]
                if '"body"' in s:
                    loc = 'body'
                elif '"query"' in s:
                    loc = 'query'
            rel = str(f.relative_to(asm_root.parent))
            entry = {
                'client_call': call_name,
                'request_location': loc or None,
                'evidence': f'{rel}:{i + 1}',
            }
            bucket = found[path][method]
            if entry not in bucket:
                bucket.append(entry)

    paths = {}
    for p in sorted(found):
        methods = {}
        for meth in sorted(found[p]):
            methods[meth] = {
                'request_locations': sorted({x['request_location'] for x in found[p][meth] if x['request_location']}),
                'client_calls': sorted({x['client_call'] for x in found[p][meth]}),
                'evidence': sorted({x['evidence'] for x in found[p][meth]}),
            }
        paths[p] = {'methods': methods}
    doc = {
        'source': 'com.even.sg 2.5.0 blutter_out/asm method hints near path literals',
        'catalog': 'knowledge/specs/app/cloud-endpoints.json',
        'total_paths': catalog['total'],
        'paths_with_methods': len(paths),
        'paths': paths,
    }
    Path(args.out_json).write_text(json.dumps(doc, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'wrote method hints for {len(paths)}/{catalog["total"]} paths to {args.out_json}')


if __name__ == '__main__':
    main()
