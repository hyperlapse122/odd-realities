#!/usr/bin/env python3
"""Extract HTTP endpoint path strings from the official app's blutter pp.txt.

Usage:
  python3 knowledge/tools/analysis/extract_cloud_endpoints.py /path/to/blutter_out/pp.txt [out.json]

The output is a deterministic catalog of paths found in Dart AOT string
constants. It records *that the path exists*; request/response schemas and
method verbs still need asm/network analysis (see knowledge/docs/reference/cloud-api.md).
"""
import argparse
import json
import re
import sys
from collections import Counter

PATH_RE = re.compile(r'"(/[^"\n]{1,180})"')
PREFIXES = ('/v2/', '/v1/', '/g/', '/api/')


def categorize(path):
    if path in ('/api/pub_version', '/api/pub_acc_del', '/v2/g/get_privacy_urls') or (
        path.startswith('/g/') and not path.startswith('/g/navigate_')
    ):
        return 'even_public_api'
    if path.startswith('/v2/g/health/'):
        return 'even_health_cloud'
    if path.startswith('/v2/g/jarvis/'):
        return 'even_jarvis_cloud'
    if path.startswith('/v2/evenhub/') or path.startswith('/v2/g/evenhub/'):
        return 'evenhub_cloud'
    if path.startswith('/v2/g/even_asr/'):
        return 'even_asr_cloud'
    if path.startswith('/v2/g/'):
        return 'even_app_cloud'
    if path.startswith('/api/'):
        return 'terminal_agent_api'
    if path.startswith('/g/navigate_'):
        return 'navigation_service'
    if path.startswith('/v1/'):
        return 'v1_services'
    return 'other'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('pp_txt')
    ap.add_argument('out_json', nargs='?')
    args = ap.parse_args()

    text = open(args.pp_txt, encoding='utf-8', errors='ignore').read()
    found = {}
    for m in PATH_RE.finditer(text):
        raw = m.group(1).replace('\\?', '?').strip()
        if not raw.startswith(PREFIXES):
            continue
        # Keep trailing slash distinctions (/api/sessions vs /api/sessions/),
        # but catalog the base path before a query string.
        path = raw.split('?', 1)[0]
        if not path or path == '/':
            continue
        entry = found.setdefault(path, {'path': path, 'category': categorize(path), 'raw_variants': []})
        if raw not in entry['raw_variants']:
            entry['raw_variants'].append(raw)

    endpoints = []
    for path in sorted(found, key=lambda p: (found[p]['category'], p)):
        e = found[path]
        endpoints.append({
            'path': e['path'],
            'category': e['category'],
            'raw_variants': sorted(e['raw_variants']),
        })
    counts = dict(sorted(Counter(e['category'] for e in endpoints).items()))
    doc = {
        'source': 'com.even.sg 2.5.0 blutter pp.txt quoted "/..." path literals (String constants and Set/list dumps)',
        'counts': counts,
        'total': len(endpoints),
        'endpoints': endpoints,
    }
    out = json.dumps(doc, ensure_ascii=False, indent=1) + '\n'
    if args.out_json:
        with open(args.out_json, 'w', encoding='utf-8') as f:
            f.write(out)
        print(f'wrote {len(endpoints)} endpoints to {args.out_json}: {counts}')
    else:
        sys.stdout.write(out)


if __name__ == '__main__':
    main()
