#!/usr/bin/env python3
"""Build an OpenAPI 3.1 catalog from cloud-endpoints.json + cloud-methods.json.

Usage:
  python3 knowledge/tools/analysis/build_cloud_openapi.py \
      /path/to/external/cloud-endpoints.json /path/to/external/cloud-methods.json \
      /path/to/external/cloud-api.openapi.json

The generated spec keeps paths whose HTTP method is not recovered as path
items with `x-method-status: unknown` instead of inventing a verb. Recovered
operations carry the asm evidence in `x-method-source`/`x-evidence`.
"""
import argparse
import json
import re
from pathlib import Path

CATEGORY_META = {
    'even_app_cloud': ('Even app API', 'Accounts, devices, notification inbox, notes, translation, teleprompter, news, stocks, weather, settings, and more'),
    'even_jarvis_cloud': ('Jarvis / Conversate', 'AI chat, Conversate, knowledge base, messages, sessions, and topics'),
    'evenhub_cloud': ('EvenHub cloud', 'Mini-app store, installation, beta, reviews, developer, rankings, and search'),
    'even_health_cloud': ('Health cloud', 'GoMore license pkey and Even health profile, sync, and report APIs'),
    'even_asr_cloud': ('Even ASR cloud', 'Audio settings, reports, and URLs'),
    'even_public_api': ('Public API', 'Public paths called without a token'),
    'navigation_service': ('Navigation service', 'Autocomplete and nearby search'),
    'v1_services': ('v1 services', 'Separate versioned services such as file, transcription, noise, and GrokBot'),
    'terminal_agent_api': ('Terminal/agent API', 'PC host (ToPcService) and Hark/Muse direct client paths'),
}

PUBLIC_PATHS = {
    '/v2/g/login', '/v2/g/register', '/g/login', '/g/register', '/v2/g/check_reg',
    '/v2/g/send_code', '/v2/g/pre_check_code', '/v2/g/reset_passwd',
    '/v2/g/get_privacy_urls', '/v2/g/i18n_keys', '/g/conf', '/g/device',
    '/g/push_token', '/g/check_reg', '/g/send_code', '/g/reset_passwd',
    '/g/check_update', '/g/sn_info', '/api/pub_version', '/api/pub_acc_del',
}

PROTECTED_CATEGORIES = {'even_app_cloud', 'even_jarvis_cloud', 'evenhub_cloud', 'even_health_cloud', 'even_asr_cloud'}

# Method/location evidence that lives outside the generic path-adjacent scanner.
MANUAL_OPERATIONS = {
    '/v2/g/token/refresh': {
        'method': 'post', 'location': 'body',
        'evidence': 'SignedAuthTransport::_send uses DioMixin::request with Options.method="POST"; refresh body has refreshToken',
    },
    '/v2/g/token/exchange': {
        'method': 'post', 'location': None,
        'evidence': 'SignedAuthTransport::exchange -> _send uses DioMixin::request with Options.method="POST"',
    },
    '/v2/g/jarvis/conversate/background/create': {
        'method': 'post', 'location': 'body', 'media_type': 'multipart/form-data',
        'evidence': 'ApiServiceConversateBackgroundExt._postConverseBackgroundForm (asm api_service.dart)',
    },
    '/v2/g/jarvis/conversate/background/update': {
        'method': 'post', 'location': 'body', 'media_type': 'multipart/form-data',
        'evidence': 'ApiServiceConversateBackgroundExt._postConverseBackgroundForm (asm api_service.dart)',
    },
}

HEALTH_DOCS = {
    '/v2/g/health/get_pkey': ('GET /health/get_pkey', 'Issue a 64-character algorithm license pkey from the R1 ring uuid'),
    '/v2/g/health/get_info': ('GET /health/get_info', 'Get the user health profile and goals (UserHealth)'),
    '/v2/g/health/update_info': ('POST /health/update_info', 'Update the health profile and goals (caloriesTarget, etc.)'),
    '/v2/g/health/sleep_report': ('GET /health/sleep_report', 'List sleep reports (start,end or day)'),
    '/v2/g/health/sleep_stats': ('GET /health/sleep_stats', 'Get sleep statistics for a period'),
    '/v2/g/health/query_window': ('GET /health/query_window', 'Get the chart and aggregates for one metric over a period (metric_type, period)'),
    '/v2/g/health/batch_query_window': ('GET /health/batch_query_window', 'Get HealthWindowResult for multiple modules and periods in one request'),
    '/v2/g/health/get_latest_data': ('GET /health/get_latest_data', 'Get the latest value and timestamp for each metric'),
    '/v2/g/health/export': ('GET /health/export', 'Export health data for a period (query, realtime; ZIP CSV)'),
    '/v2/g/health/push': ('POST /health/push', 'Batch upload daily health data'),
    '/v2/g/health/push_sync': ('POST /health/push_sync', 'Upload sleep segments for synchronization'),
}

KNOWN_QUERY_PARAMS = {
    '/v2/g/health/get_pkey': [
        {'name': 'uuid', 'in': 'query', 'required': True, 'schema': {'type': 'string'},
         'description': 'R1 ring UUID (the uuid entry in the 2.5.0 official app query map)'},
    ],
    '/v2/g/get_nv': [
        {'name': 'sn', 'in': 'query', 'required': False, 'schema': {'type': 'string'},
         'description': 'Serial query observed in the 2.5.0 path literal "/v2/g/get_nv?sn="'},
    ],
}

COMMON_HEADER_PARAMS = [
    ('EvenCommonHeader', 'common', 'Common request metadata header (authv=2, nonce, openUdid, language/units, etc.)'),
    ('EvenTokenHeader', 'token', 'Access token header'),
    ('EvenSignHeader', 'sign', 'Request signature header (SignatureUtil::calculateSignature; algorithm and key not recovered)'),
    ('EvenRequestIdHeader', 'request-id', 'Request ID header'),
    ('EvenRegionHeader', 'region', 'Region header'),
]


def slug(path, method, seen):
    s = re.sub(r'[^A-Za-z0-9]+', '_', path).strip('_') or 'root'
    base = f'{method}_{s}'
    if path.endswith('/'):
        base += '_trailing'
    out = base
    n = 2
    while out in seen:
        out = f'{base}_{n}'
        n += 1
    seen.add(out)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('catalog_json')
    ap.add_argument('methods_json')
    ap.add_argument('out_json')
    args = ap.parse_args()
    catalog = json.loads(Path(args.catalog_json).read_text(encoding='utf-8'))
    methods = json.loads(Path(args.methods_json).read_text(encoding='utf-8'))

    method_map = {p: {m: dict(info) for m, info in v['methods'].items()} for p, v in methods['paths'].items()}
    for path, info in MANUAL_OPERATIONS.items():
        entry = method_map.setdefault(path, {}).setdefault(info['method'], {
            'request_locations': [], 'client_calls': [], 'evidence': [],
        })
        if info['location'] and info['location'] not in entry['request_locations']:
            entry['request_locations'].append(info['location'])
        if info['evidence'] not in entry['evidence']:
            entry['evidence'].append(info['evidence'])

    seen_ids = set()
    paths = {}
    unknown_paths = []
    operations_count = 0
    for ep in catalog['endpoints']:
        path = ep['path']
        category = ep['category']
        entry_methods = method_map.get(path, {})
        item = {
            'x-category': category,
        }
        if ep.get('raw_variants') and ep['raw_variants'] != [path]:
            item['x-raw-variants'] = ep['raw_variants']
        if not entry_methods:
            unknown_paths.append(path)
            item['x-method-status'] = 'unknown'
            item['description'] = (
                f'The path literal was confirmed in the 2.5.0 official app, but the HTTP method was not recovered. '
                f'Category: {CATEGORY_META.get(category, (category, ""))[0]}.'
            )
            if path in KNOWN_QUERY_PARAMS:
                item['x-observed-query-parameters'] = [p['name'] for p in KNOWN_QUERY_PARAMS[path]]
            paths[path] = item
            continue

        item['description'] = f'{CATEGORY_META.get(category, (category, ""))[1]}'
        op_params_refs = []
        if category in PROTECTED_CATEGORIES and path not in PUBLIC_PATHS:
            for ref_name, _, _ in COMMON_HEADER_PARAMS:
                op_params_refs.append({'$ref': f'#/components/parameters/{ref_name}'})
        for method in sorted(entry_methods, key=lambda m: {'get': 0, 'post': 1, 'put': 2, 'patch': 3, 'delete': 4}.get(m, 9)):
            minfo = entry_methods[method]
            op = {
                'operationId': slug(path, method, seen_ids),
                'tags': [category],
                'summary': HEALTH_DOCS.get(path, (None, None))[0] or f'{method.upper()} {path}',
                'description': HEALTH_DOCS.get(path, (None, None))[1] or f'{method.upper()} {path}',
                'responses': {'default': {'$ref': '#/components/responses/UnknownResponse'}},
                'x-method-source': ', '.join(sorted(minfo.get('client_calls') or ['manual'])) or 'manual',
                'x-evidence': sorted(minfo.get('evidence') or []),
            }
            locs = minfo.get('request_locations') or []
            if locs:
                op['x-request-location'] = sorted(locs)
            params = list(op_params_refs)
            if path in KNOWN_QUERY_PARAMS and method == 'get':
                params.extend(KNOWN_QUERY_PARAMS[path])
            if params:
                op['parameters'] = params
            if 'body' in locs or path in HEALTH_DOCS and method == 'post':
                media_type = MANUAL_OPERATIONS.get(path, {}).get('media_type')
                if media_type == 'multipart/form-data' or 'upload' in (minfo.get('client_calls') or []):
                    op['requestBody'] = {'$ref': '#/components/requestBodies/UnknownMultipartForm'}
                else:
                    op['requestBody'] = {'$ref': '#/components/requestBodies/UnknownJsonObject'}
            if category in PROTECTED_CATEGORIES and path not in PUBLIC_PATHS:
                op['security'] = [{'EvenTokenHeader': []}]
            item[method] = op
            operations_count += 1
        paths[path] = item

    doc = {
        'openapi': '3.1.0',
        'info': {
            'title': 'Even Realities official app 2.5.0 cloud/API path catalog',
            'version': '2.5.0',
            'summary': 'HTTP path catalog extracted from the official app com.even.sg 2.5.0',
            'description': (
                'OpenAPI documentation of the 229 HTTP API paths extracted from the blutter pp/asm of the official app 2.5.0. '
                'Path literals were confirmed in pp.txt, and HTTP method and query/body locations were confirmed in '
                'GlassesEvenApiClient/ExternalClient/ApiRequestPreparer calls in the asm. Paths whose method was not recovered '
                'are marked with x-method-status: unknown instead of being guessed, and their list is in x-unknown-method-paths. '
                'The server base URL, request and response JSON schemas, and common header signing algorithm are not yet confirmed, '
                'so servers and detailed schemas are not fixed. For a human-readable explanation, see knowledge/docs/reference/cloud-api.md, '
                'and for the health API, see chapter 3 of knowledge/docs/protocols/gomore.md. '
                'This catalog is observational documentation of endpoints referenced by the official app for interoperability research. '
                'It is not an API contract, does not authorize access to Even services, and must not be used against accounts or data '
                'you do not own. Base URL, signatures, and schemas are not recovered.'
            ),
        },
        'tags': [
            {'name': k, 'description': f'{v[0]}: {v[1]}'}
            for k, v in CATEGORY_META.items()
        ],
        'x-docs': 'knowledge/docs/reference/cloud-api.md',
        'x-method-coverage': {
            'paths_total': len(catalog['endpoints']),
            'paths_with_operations': len(method_map),
            'paths_without_method': len(unknown_paths),
            'operations': operations_count,
        },
        'x-unknown-method-paths': unknown_paths,
        'paths': paths,
        'components': {
            'securitySchemes': {
                'EvenTokenHeader': {
                    'type': 'apiKey', 'in': 'header', 'name': 'token',
                    'description': 'Token header for protected official app APIs. The sign and common headers are required together.',
                },
            },
            'parameters': {
                ref_name: {
                    'name': header, 'in': 'header', 'required': False,
                    'schema': {'type': 'string'}, 'description': desc,
                }
                for ref_name, header, desc in COMMON_HEADER_PARAMS
            },
            'requestBodies': {
                'UnknownJsonObject': {
                    'required': False,
                    'description': 'The body location was confirmed in the official app asm, but the request schema was not fully recovered.',
                    'content': {'application/json': {'schema': {'type': 'object', 'additionalProperties': True}}},
                },
                'UnknownMultipartForm': {
                    'required': False,
                    'description': 'The multipart/form-data upload location was confirmed in the official app asm, but the fields and schema were not fully recovered.',
                    'content': {'multipart/form-data': {'schema': {'type': 'object', 'additionalProperties': True}}},
                },
            },
            'responses': {
                'UnknownResponse': {
                    'description': 'The response schema was not fully recovered from the official app asm/pp. For per-path descriptions, see knowledge/docs/reference/cloud-api.md and knowledge/docs/protocols/gomore.md.',
                },
            },
        },
    }
    Path(args.out_json).write_text(json.dumps(doc, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'wrote {args.out_json}: {len(paths)} paths, {operations_count} operations, '
          f'{len(unknown_paths)} paths with unknown method')


if __name__ == '__main__':
    main()
