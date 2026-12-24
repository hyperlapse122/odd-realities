#!/usr/bin/env python3
"""Verify firmware metadata/provenance, forbidden tracked binaries, markdown links, and baseline counts.

Run from anywhere: python3 knowledge/tools/update/verify_assets.py [--root PATH]
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

EXPECTED_SCHEMA = {'messages': 362, 'fields': 1320, 'enums': 135, 'enum_values': 891}
EXPECTED_PROTO_SHA = {
    'proto_schema_raw.json': '4cc8a866d1014e35c8405e20fd96992775c395e46afd6dfe7345922a1e4b0406',
    'proto_enums.json': '28135dd830d8673051fbfa98bb16efd07607dab82ca7cf598dfaee5c2e841995',
}
EXPECTED_CLOUD_ENDPOINTS = {
    'sha256': '31b0bc1896aff4b1e92cbe671ef60b3d7146e721de98381eb7463ff2a2b6cdcc',
    'total': 229,
    'categories': {
        'even_app_cloud': 92, 'even_asr_cloud': 3, 'even_health_cloud': 11, 'even_public_api': 13,
        'even_jarvis_cloud': 50, 'evenhub_cloud': 34, 'navigation_service': 2,
        'terminal_agent_api': 17, 'v1_services': 7,
    },
}
EXPECTED_CLOUD_METHODS = {
    'sha256': '2c1064c3801de5e194a3fdf04e7164b1c45cc91a5a53662a4a1165cd208c541d',
    'total_paths': 229,
    'paths_with_methods': 195,
}
EXPECTED_OPENAPI = {
    'sha256': '2d45be16c39d5a6f46b511f6c0411f42e6fee531075edc2906e32b33a1a9a1e7',
    'paths': 229,
    'paths_with_operations': 199,
    'paths_without_method': 30,
    'operations': 200,
}
EXPECTED_HEY_EVEN = {
    'sha256': '28e06be628af8f72ed1011e4dde280544a4a76ad4ddd169f937a0a65c2c4fa32',
    'bundle_sha256': 'f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e',
    'codec_sha256': 'e5991247f9119b3f18d79af71f38c7ec744b323adea8ae01853fe3debaa0d4eb',
    'main_sha256': '9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9',
    'board_model': 'grus_gx8002b_dev_1v',
    'build_date': '2026-11-16, 16:47:44',
    'keywords': {
        'hey_even': (54, 54, 2, 567, 100, 1),
        'hi_even': (54, 54, 2, 460, 101, 1),
    },
    'main_markers': [
        'can not wake evenai', 'ignore wakeup source', 'ignore EvenAI wakeup',
        'evenai wake up debounced', 'Even AI wake up, showing listening text',
        'codec wakeup: count', 'wake count unchanged', 'wake query timeout',
        'SwitchWakeupMode success', 'wake: interrupted', 'input event check failed',
        'SVC_EvenAIWakeup', 'gx8002_wake_start', 'GX8002_SwitchWakeupMode',
        'recv vad status', 'launch evenai via manual wake up', 'ignore synchronized wake',
        'wake timer start failed', 'wake: drop unexpected',
    ],
    'codec_markers': [
        '[LVP]Low-Power Voice Preprocess', '[LVP_KWS ]Kws Use', '[LVP_MAX_DECODE]',
        '[ST]bunkws threshold_offset', 'wake up hey even', 'wake up hi even',
        'hey_even', 'hi_even', 'voice event query', 'open vad reporting',
        'close vad reporting', 'switch wakeup cmd', 'dmic init master',
    ],
}
EXPECTED_FIRMWARE_HASHES = {
    'f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e': 'G2 2.5.0.14 bundle.bin',
    '2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c': 'R1 2.5.0.0005 application.bin',
    '266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1': 'R1 2.5.0.0005 application.dat',
}
NEW_R1_HASHES = {
    '488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6': 'R1 2.5.1.0007 archive',
    'd3363ee5573ccd69204643229b06c0b6ecf7a0fd55f5dc8f4b2b5e0fc029d43c': 'R1 2.5.1.0007 application.bin',
    '9dc8c79fdfb6ecd3d1dbad937b72a35f9b13cf60ae527440efe269a264e7eeae': 'R1 2.5.1.0007 application.dat',
}
FORBIDDEN_FIRMWARE_SIZES = {4591169, 619252, 141, 625483, 624852}
FORBIDDEN_FIRMWARE_DIR = 'examples/android/app/src/main/assets/firmware'
REQUIRED = [
    'README.md', 'knowledge/docs/README.md', 'knowledge/docs/protocols/communication.md', 'knowledge/docs/protocols/r1-health.md',
    'knowledge/docs/protocols/gomore.md',
    'knowledge/docs/protocols/firmware-ota.md', 'knowledge/docs/protocols/adb-ble-bridge.md',
    'knowledge/docs/firmware/README.md', 'knowledge/docs/firmware/g2-runtime.md',
    'knowledge/docs/firmware/g2-protocol-services.md', 'knowledge/docs/firmware/g2-ota-security.md',
    'knowledge/docs/firmware/r1-runtime.md', 'knowledge/docs/firmware/r1-protocol-handlers.md',
    'knowledge/docs/firmware/verification-checkpoints.md',
    'knowledge/docs/implementation/rebuild-guide.md', 'knowledge/docs/analysis/methodology.md',
    'knowledge/docs/analysis/proto-schema-extraction.md', 'knowledge/docs/analysis/r1-firmware.md',
    'knowledge/docs/analysis/evidence-and-confidence.md',
    'knowledge/docs/analysis/hey-even-wake-word.md', 'knowledge/docs/operations/next-version-playbook.md',
    'knowledge/docs/operations/testing-and-verification.md', 'knowledge/docs/reference/open-questions.md',
    'knowledge/docs/reference/external-repos.md', 'knowledge/docs/reference/field-notes.md',
    'knowledge/docs/reference/cloud-api.md',
    'knowledge/docs/history/protocol-notes-2026-12-15.md', 'knowledge/docs/history/legacy-g1.md',
    'knowledge/specs/README.md', 'knowledge/specs/proto/README.md', 'knowledge/specs/firmware/README.md',
    'knowledge/specs/app/README.md',
    'knowledge/tools/analysis/extract_cloud_endpoints.py',
    'knowledge/tools/analysis/extract_cloud_methods.py',
    'knowledge/tools/analysis/build_cloud_openapi.py',
    'knowledge/tools/analysis/inspect_g2_hey_even.py',
    'knowledge/specs/firmware/g2-2.5.0.14.metadata.json', 'knowledge/specs/firmware/r1-2.5.0.0005.metadata.json',
    'knowledge/tools/analysis/parse_proto.py', 'knowledge/tools/analysis/extract_enums.py',
    'knowledge/tools/update/schema_diff.py', 'knowledge/tools/update/verify_assets.py',
    'knowledge/tools/r1/raw_to_elf.py', 'knowledge/tools/adb_ble_bridge.py',
    'examples/android/README.md', 'examples/android/app/build.gradle.kts',
]
LINK_RE = re.compile(r'\[[^\]]*\]\(([^)]+)\)')
HANGUL_RE = re.compile(
    r'[\u1100-\u11ff\u302e-\u302f\u3130-\u318f\u3200-\u321e\u3260-\u327e'
    r'\ua960-\ua97f\uac00-\ud7a3\ud7b0-\ud7ff\uffa0-\uffdc]'
)
PUBLIC_DOC_FORBIDDEN = {
    'APKPure': re.compile(r'(?i)apkpure'),
    'private repository': re.compile(r'(?i)private repository'),
    'h82 path': re.compile(r'h82-ghidra'),
    'personal path': re.compile(r'(?<![A-Za-z0-9_.:/-])/(?:Users|home|var/tmp)/'),
}
REQUIRED_PUBLIC_NOTICES = {
    'README.md': ('not affiliated with', 'interoperability research', 'No license to third-party materials is granted'),
    'examples/android/README.md': ('not the official app', 'not affiliated with'),
    'examples/android/THIRD_PARTY_NOTICES.md': ('no license granted',),
    'knowledge/specs/firmware/README.md': ('No license is granted',),
    'knowledge/docs/reference/cloud-api.md': ('not an API contract',),
    'knowledge/specs/app/README.md': ('not an API contract',),
    'knowledge/docs/protocols/gomore.md': ('not an authentication bypass',),
    'knowledge/docs/protocols/firmware-ota.md': ('interoperability and security research',),
    'knowledge/docs/firmware/g2-ota-security.md': ('interoperability and security research',),
    'knowledge/analysis/README.md': ('must stay outside the repository',),
}


def tracked_paths(root, pattern):
    try:
        out = subprocess.run(
            ['git', '-C', str(root), 'ls-files', '--', pattern],
            capture_output=True, text=True, check=True,
        )
        return [root / rel for rel in out.stdout.splitlines() if (root / rel).exists()]
    except Exception:
        skip = {'node_modules', 'build', 'xapk', 'apk', 'jadx_out', 'blutter_out', 'ref', 'venv', 'blutter', 'jadx'}
        paths = []
        for path in root.rglob(pattern):
            if not path.is_file():
                continue
            rel_parts = path.relative_to(root).parts
            if any(part.startswith('.') or part in skip for part in rel_parts):
                continue
            paths.append(path)
        return paths


def project_doc_paths(root):
    return tracked_paths(root, '*.md')


def project_text_paths(root):
    paths = []
    for p in tracked_paths(root, '*'):
        try:
            if b'\x00' in p.read_bytes()[:4096]:
                continue
        except Exception:
            continue
        paths.append(p)
    return paths


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def tracked_files(root):
    try:
        out = subprocess.run(
            ['git', '-C', str(root), 'ls-files', '-z'],
            capture_output=True, check=True,
        )
        return [rel for rel in out.stdout.decode('utf-8', errors='replace').split('\0') if rel]
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=str(Path(__file__).resolve().parents[3]))
    ap.add_argument('--research-dir', type=Path, help='external directory containing research snapshots under knowledge/specs')
    args = ap.parse_args()
    root = Path(args.root).resolve()
    errors = []

    for rel in REQUIRED:
        if not (root / rel).exists():
            errors.append(f'missing required file: {rel}')

    if args.research_dir:
        research_root = args.research_dir.resolve()
        if research_root == root or research_root.is_relative_to(root):
            ap.error('--research-dir must be outside the repository')
        for name in ('knowledge/specs/app/cloud-endpoints.json', 'knowledge/specs/app/cloud-methods.json', 'knowledge/specs/app/cloud-api.openapi.json', 'knowledge/specs/firmware/g2-hey-even.json'):
            if not (research_root / name).is_file():
                errors.append(f'missing research input: {name}')
        # Schema / enums
        schema_path = research_root / 'knowledge/specs/proto/proto_schema_raw.json'
        enums_path = research_root / 'knowledge/specs/proto/proto_enums.json'
        try:
            schema = json.loads(schema_path.read_text(encoding='utf-8'))
            enums = json.loads(enums_path.read_text(encoding='utf-8'))
            fields = sum(len(m.get('fields', [])) for m in schema)
            if len(schema) != EXPECTED_SCHEMA['messages']:
                errors.append(f"schema messages {len(schema)} != {EXPECTED_SCHEMA['messages']}")
            if fields != EXPECTED_SCHEMA['fields']:
                errors.append(f"schema fields {fields} != {EXPECTED_SCHEMA['fields']}")
            if len(enums) != EXPECTED_SCHEMA['enums']:
                errors.append(f"enums {len(enums)} != {EXPECTED_SCHEMA['enums']}")
            enum_values = sum(len(v) for v in enums.values())
            if enum_values != EXPECTED_SCHEMA['enum_values']:
                errors.append(f"enum values {enum_values} != {EXPECTED_SCHEMA['enum_values']}")
            by_field = {(m['class'], f['name']): f.get('tag') for m in schema for f in m.get('fields', [])}
            tag_expectations = {
                ('DashboardDisplaySetting', 'statusDisplayOrder'): 3,
                ('DashboardDisplaySetting', 'widgetDisplayOrder'): 5,
                ('DashboardExtLayoutConfigureFile', 'widgetSeq'): 6,
                ('EvenAIConfig', 'disableVoiceWakeupDuringFeatures'): 7,
                ('HealthSleepDetail', 'utcOffsetMinutes'): 6,
                ('WatchfaceLayout2Cfg', 'list'): 4,
                ('QuicklistItem', 'timestamp'): 4,
                ('List_ItemContainerProperty', 'ItemName'): 4,
                ('LocationList_msg', 'locationName'): 2,
                ('WatchfaceLayout4Cfg', 'worldClockName'): 3,
                ('request_filelist_msg', 'fileName'): 1,
                ('tracepoint_filelist_msg', 'fileName'): 1,
            }
            for key, want_tag in tag_expectations.items():
                if by_field.get(key) != want_tag:
                    errors.append(f'tag regression {key}: got {by_field.get(key)} want {want_tag}')
            if any(f.get('tag') == 518 for m in schema for f in m.get('fields', [])):
                errors.append('schema contains protobuf pc kind 518 as a tag')
            if any(f.get('tag') is None for m in schema for f in m.get('fields', [])):
                errors.append('schema contains a field without a tag')
        except Exception as e:
            errors.append(f'schema/enums load failed: {e}')
        for name, want in EXPECTED_PROTO_SHA.items():
            p = research_root / 'knowledge/specs/proto' / name
            if p.exists() and sha256(p) != want:
                errors.append(f'{name} sha256 mismatch (got {sha256(p)})')

        # Cloud endpoint catalog
        cloud_path = research_root / 'knowledge/specs/app/cloud-endpoints.json'
        if cloud_path.exists():
            try:
                cloud = json.loads(cloud_path.read_text(encoding='utf-8'))
                if cloud.get('total') != EXPECTED_CLOUD_ENDPOINTS['total']:
                    errors.append(f"cloud endpoints total {cloud.get('total')} != {EXPECTED_CLOUD_ENDPOINTS['total']}")
                if cloud.get('counts') != EXPECTED_CLOUD_ENDPOINTS['categories']:
                    errors.append(f"cloud endpoint category counts changed: {cloud.get('counts')}")
                if len({e.get('path') for e in cloud.get('endpoints', [])}) != cloud.get('total'):
                    errors.append('cloud endpoint paths are not unique')
            except Exception as e:
                errors.append(f'cloud endpoints load failed: {e}')
            if sha256(cloud_path) != EXPECTED_CLOUD_ENDPOINTS['sha256']:
                errors.append(f'cloud-endpoints.json sha256 mismatch (got {sha256(cloud_path)})')

        methods_path = research_root / 'knowledge/specs/app/cloud-methods.json'
        openapi_path = research_root / 'knowledge/specs/app/cloud-api.openapi.json'
        if methods_path.exists():
            try:
                methods = json.loads(methods_path.read_text(encoding='utf-8'))
                if methods.get('total_paths') != EXPECTED_CLOUD_METHODS['total_paths']:
                    errors.append('cloud-methods total_paths mismatch')
                if methods.get('paths_with_methods') != EXPECTED_CLOUD_METHODS['paths_with_methods']:
                    errors.append('cloud-methods paths_with_methods mismatch')
                if len(methods.get('paths', {})) != methods.get('paths_with_methods'):
                    errors.append('cloud-methods paths map count mismatch')
                if cloud_path.exists():
                    known_paths = {e['path'] for e in json.loads(cloud_path.read_text(encoding='utf-8')).get('endpoints', [])}
                    extra = sorted(set(methods.get('paths', {})) - known_paths)
                    if extra:
                        errors.append(f'cloud-methods paths not in catalog: {extra[:5]}')
            except Exception as e:
                errors.append(f'cloud-methods load failed: {e}')
            if sha256(methods_path) != EXPECTED_CLOUD_METHODS['sha256']:
                errors.append(f'cloud-methods.json sha256 mismatch (got {sha256(methods_path)})')

        if openapi_path.exists():
            try:
                api = json.loads(openapi_path.read_text(encoding='utf-8'))
                paths = api.get('paths', {})
                if api.get('openapi') != '3.1.0':
                    errors.append(f"openapi version {api.get('openapi')} != 3.1.0")
                if len(paths) != EXPECTED_OPENAPI['paths']:
                    errors.append(f'openapi paths {len(paths)} != {EXPECTED_OPENAPI["paths"]}')
                if api.get('x-method-coverage') != {
                    'paths_total': EXPECTED_OPENAPI['paths'],
                    'paths_with_operations': EXPECTED_OPENAPI['paths_with_operations'],
                    'paths_without_method': EXPECTED_OPENAPI['paths_without_method'],
                    'operations': EXPECTED_OPENAPI['operations'],
                }:
                    errors.append(f"openapi coverage changed: {api.get('x-method-coverage')}")
                if len(api.get('x-unknown-method-paths', [])) != EXPECTED_OPENAPI['paths_without_method']:
                    errors.append('openapi unknown method path list length mismatch')
                if cloud_path.exists():
                    catalog_paths = {e['path'] for e in json.loads(cloud_path.read_text(encoding='utf-8')).get('endpoints', [])}
                    if set(paths) != catalog_paths:
                        errors.append('openapi paths do not match cloud catalog')
                seen_ids = set()
                op_count = 0
                for path, item in paths.items():
                    ops = [m for m in ('get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace') if m in item]
                    if not ops:
                        if item.get('x-method-status') != 'unknown':
                            errors.append(f'openapi path without operation/method-status: {path}')
                        continue
                    for m in ops:
                        op = item[m]
                        op_count += 1
                        if not op.get('responses'):
                            errors.append(f'openapi operation missing responses: {m} {path}')
                        oid = op.get('operationId')
                        if not oid or oid in seen_ids:
                            errors.append(f'openapi operationId missing/duplicate: {m} {path}')
                        seen_ids.add(oid)
                if op_count != EXPECTED_OPENAPI['operations']:
                    errors.append(f'openapi operations {op_count} != {EXPECTED_OPENAPI["operations"]}')
            except Exception as e:
                errors.append(f'openapi load failed: {e}')
            if sha256(openapi_path) != EXPECTED_OPENAPI['sha256']:
                errors.append(f'cloud-api.openapi.json sha256 mismatch (got {sha256(openapi_path)})')

    # Firmware metadata and provenance without requiring binary presence or network
    fw_doc_path = root / 'knowledge/specs/firmware/README.md'
    fw_doc = fw_doc_path.read_text(encoding='utf-8') if fw_doc_path.exists() else ''
    for digest, label in EXPECTED_FIRMWARE_HASHES.items():
        if digest not in fw_doc:
            errors.append(f'firmware README missing hash {digest} for {label}')

    try:
        g2 = json.loads((root / 'knowledge/specs/firmware/g2-2.5.0.14.metadata.json').read_text())
        if g2.get('version') != '2.5.0.14':
            errors.append(f"G2 metadata version changed: {g2.get('version')}")
        if g2.get('sourceUrl') != 'https://cdn.evenreal.co/firmware/c012331bc3a6f6842c0a999cf7df27c5.bin':
            errors.append('G2 metadata sourceUrl changed')
        if g2.get('sourceSize') != 4591169:
            errors.append(f"G2 metadata sourceSize changed: {g2.get('sourceSize')}")
        if g2.get('sourceSha256') != 'f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e':
            errors.append('G2 metadata sourceSha256 changed')
        comps = g2.get('components')
        if not isinstance(comps, list) or len(comps) != 6:
            errors.append('G2 metadata component list changed')
        else:
            for comp in comps:
                if comp.get('sha256') not in fw_doc:
                    errors.append(f"firmware README missing G2 component hash {comp.get('sha256')}")
        r1 = json.loads((root / 'knowledge/specs/firmware/r1-2.5.0.0005.metadata.json').read_text())
        if r1.get('version') != '2.5.0.0005':
            errors.append(f"R1 metadata version changed: {r1.get('version')}")
        if r1.get('sourceUrl') != 'https://cdn.evenreal.co/firmware/7da23f235eed6782dc4ecb3fc0fbce11.zip':
            errors.append('R1 metadata sourceUrl changed')
        if r1.get('sourceSize') != 619883:
            errors.append(f"R1 metadata sourceSize changed: {r1.get('sourceSize')}")
        if r1.get('sourceSha256') != '8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8':
            errors.append('R1 metadata sourceSha256 changed')
        app = r1.get('application', {})
        for key, want in (
            ('binSize', 619252),
            ('binSha256', '2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c'),
            ('datSize', 141),
            ('datSha256', '266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1'),
        ):
            if app.get(key) != want:
                errors.append(f'R1 metadata application.{key} changed: {app.get(key)}')
        for key in ('binSha256', 'datSha256'):
            if app.get(key) not in fw_doc:
                errors.append(f"firmware README missing R1 {key} {app.get(key)}")
        if r1.get('sourceSha256') not in fw_doc:
            errors.append('firmware README missing R1 zip hash')
        r1_new = json.loads((root / 'knowledge/specs/firmware/versions/r1-2.5.1.0007.metadata.json').read_text())
        for key, expected in (
            ('version', '2.5.1.0007'),
            ('sourceUrl', 'https://cdn.evenreal.co/firmware/2101b3849ddc3569e1bc5e23b0d18b77.zip'),
            ('sourceSize', 625483),
            ('sourceSha256', '488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6'),
        ):
            if r1_new.get(key) != expected:
                errors.append(f'R1 2.5.1.0007 metadata {key} changed: {r1_new.get(key)}')
        for key, expected in (
            ('binSize', 624852),
            ('binSha256', 'd3363ee5573ccd69204643229b06c0b6ecf7a0fd55f5dc8f4b2b5e0fc029d43c'),
            ('datSize', 141),
            ('datSha256', '9dc8c79fdfb6ecd3d1dbad937b72a35f9b13cf60ae527440efe269a264e7eeae'),
        ):
            if r1_new.get('application', {}).get(key) != expected:
                errors.append(f'R1 2.5.1.0007 application.{key} changed')
    except Exception as e:
        errors.append(f'metadata check failed: {e}')

    tracked = tracked_files(root)
    if tracked is not None:
        for rel in tracked:
            if rel == FORBIDDEN_FIRMWARE_DIR or rel.startswith(FORBIDDEN_FIRMWARE_DIR + '/'):
                errors.append(f'forbidden firmware asset tracked: {rel}')
                continue
            p = root / rel
            try:
                if p.stat().st_size not in FORBIDDEN_FIRMWARE_SIZES:
                    continue
                digest = sha256(p)
            except OSError:
                continue
            if digest in (EXPECTED_FIRMWARE_HASHES | NEW_R1_HASHES):
                label = (EXPECTED_FIRMWARE_HASHES | NEW_R1_HASHES)[digest]
                errors.append(f'forbidden firmware binary tracked: {rel} ({label})')
    else:
        legacy = root / FORBIDDEN_FIRMWARE_DIR
        if legacy.exists():
            for p in legacy.rglob('*'):
                if p.is_file():
                    errors.append(f'forbidden firmware asset present: {p.relative_to(root)}')

    if args.research_dir:
        hey_even_path = research_root / 'knowledge/specs/firmware/g2-hey-even.json'
        if hey_even_path.exists():
            try:
                hey = json.loads(hey_even_path.read_text(encoding='utf-8'))
                if sha256(hey_even_path) != EXPECTED_HEY_EVEN['sha256']:
                    errors.append(f"g2-hey-even.json sha256 mismatch (got {sha256(hey_even_path)})")
                if hey.get('bundle', {}).get('sha256') != EXPECTED_HEY_EVEN['bundle_sha256']:
                    errors.append('g2-hey-even bundle sha256 mismatch')
                comps = hey.get('components', {})
                if comps.get('firmware/codec.bin', {}).get('sha256') != EXPECTED_HEY_EVEN['codec_sha256']:
                    errors.append('g2-hey-even codec sha256 mismatch')
                if comps.get('ota/s200_firmware_ota.bin', {}).get('sha256') != EXPECTED_HEY_EVEN['main_sha256']:
                    errors.append('g2-hey-even main sha256 mismatch')
                lvp = hey.get('codec', {}).get('lvp', {})
                if lvp.get('boardModel') != EXPECTED_HEY_EVEN['board_model']:
                    errors.append('g2-hey-even boardModel mismatch')
                if lvp.get('buildDate') != EXPECTED_HEY_EVEN['build_date']:
                    errors.append('g2-hey-even buildDate mismatch')
                kws = {k.get('name'): k for k in lvp.get('keywords', [])}
                for name, want in EXPECTED_HEY_EVEN['keywords'].items():
                    k = kws.get(name)
                    if not k:
                        errors.append(f'g2-hey-even missing keyword {name}')
                        continue
                    got = tuple(k.get('labelWordsU16', [])) + (
                        k.get('labelLength'), k.get('threshold'), k.get('eventId'), k.get('major'))
                    if got != want:
                        errors.append(f'g2-hey-even keyword {name} changed: {got} != {want}')
                for section, marker_key in (('main', 'main_markers'), ('codec', 'codec_markers')):
                    markers = hey.get(section, {}).get('markers')
                    if not isinstance(markers, dict):
                        errors.append(f'g2-hey-even {section} markers missing')
                        continue
                    for name in EXPECTED_HEY_EVEN[marker_key]:
                        if markers.get(name) is None:
                            errors.append(f'g2-hey-even {section} marker missing: {name}')
            except Exception as e:
                errors.append(f'g2-hey-even load failed: {e}')

    doc_paths = project_doc_paths(root)
    for extra in ('knowledge/specs/app/cloud-api.openapi.json',
                  'knowledge/tools/analysis/build_cloud_openapi.py'):
        p = root / extra
        if p.exists():
            doc_paths.append(p)
    for p in doc_paths:
        text = p.read_text(encoding='utf-8', errors='ignore')
        rel = p.relative_to(root)
        hangul = len(HANGUL_RE.findall(text))
        if hangul:
            errors.append(f'non-English text ({hangul} Hangul characters) in {rel}')
        for label, pat in PUBLIC_DOC_FORBIDDEN.items():
            if pat.search(text):
                errors.append(f'public-release blocked term "{label}" in {rel}')
    for rel, phrases in REQUIRED_PUBLIC_NOTICES.items():
        p = root / rel
        if not p.exists():
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        for phrase in phrases:
            if phrase not in text:
                errors.append(f'missing public notice phrase "{phrase}" in {rel}')
    doc_set = {p.resolve() for p in doc_paths}
    gate_path = (root / 'knowledge/tools/update/verify_assets.py').resolve()
    for p in project_text_paths(root):
        if p.resolve() in doc_set:
            continue
        text = p.read_text(encoding='utf-8', errors='ignore')
        hangul = len(HANGUL_RE.findall(text))
        if hangul:
            errors.append(f'non-English text ({hangul} Hangul characters) in {p.relative_to(root)}')
        if p.resolve() == gate_path:
            continue
        for label, pat in PUBLIC_DOC_FORBIDDEN.items():
            if pat.search(text):
                errors.append(f'public-release blocked term "{label}" in {p.relative_to(root)}')

    # Relative markdown links
    for md in root.rglob('*.md'):
        rel_parts = md.relative_to(root).parts
        if any(part.startswith('.') or part in ('node_modules', 'build') for part in rel_parts):
            continue
        text = md.read_text(encoding='utf-8', errors='ignore')
        for target in LINK_RE.findall(text):
            target = target.strip().strip('<>')
            if not target or target.startswith(('#', 'http://', 'https://', 'mailto:', 'tel:')):
                continue
            target = target.split('#', 1)[0]
            if not target:
                continue
            resolved = (md.parent / target).resolve()
            if not resolved.exists():
                errors.append(f'broken link in {md.relative_to(root)} -> {target}')

    if errors:
        for e in errors:
            print('ERROR:', e)
        sys.exit(1)
    print('OK firmware metadata/provenance, links and required files verified'
          + ('; external research snapshots verified' if args.research_dir else '; research snapshots not checked'))


if __name__ == '__main__':
    main()
