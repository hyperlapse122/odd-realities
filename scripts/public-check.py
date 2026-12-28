#!/usr/bin/env python3
"""Find selected publication hazards. A clean result is not a legal clearance."""
import argparse
import hashlib
import io
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASELINE = json.loads(Path(__file__).with_name('binary-inventory.json').read_text())
BLOCKED = set(Path(__file__).with_name('blocked-sha256.txt').read_text().splitlines())
SECRET = re.compile(
    rb'(?:A(?:KI|SI)A[0-9A-Z]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'
    rb'|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}'
    rb'|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}'
    rb'|AIza[0-9A-Za-z_-]{35})'
)

DENIED = re.compile(r'\.(?:apk|xapk|ipa|aab|elf|hex|bin|so|dylib|dll|exe)$', re.I)
DECOMPILED = re.compile(r'(?:^|/)(?:[^/]*(?:decompiled|disassembled)[^/]*\.(?:log|txt)|(?:ghidra|jadx)[^/]*/[^/]*\.(?:log|txt))$', re.I)


# The Gradle 8.13 and 9.9.4 wrappers of the removed Lynx and Kotlin examples remain in Git history.
REMOVED_WRAPPERS = {
    '81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f',
    '621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8',
}
HISTORICAL = {
    'apps/example-lynx/android/gradle/wrapper/gradle-wrapper.jar': REMOVED_WRAPPERS,
    'examples/android/gradle/wrapper/gradle-wrapper.jar': REMOVED_WRAPPERS,
}


def inspect(path, data, *, historical=False):
    """Return findings without printing credentials or file content."""
    reasons = []
    digest = hashlib.sha256(data).hexdigest()
    if b'\0' in data[:8192] and BASELINE.get(path) != digest and not (
        historical and digest in HISTORICAL.get(path, ())
    ):
        reasons.append('unreviewed binary content')
    if Path(path).name in {'wire.json', 'proto_schema_raw.json', 'proto_enums.json'}:
        reasons.append('external schema input')
    if b'"messages"' in data and b'"enums"' in data and len(data) > 50000:
        try:
            table = json.loads(data)
        except (ValueError, UnicodeError):
            table = None
        if isinstance(table, dict) and isinstance(table.get('messages'), dict) and len(table['messages']) >= 300 and isinstance(table.get('enums'), dict):
            reasons.append('large schema catalog requiring provenance review')
    if digest in BLOCKED:
        reasons.append('known excluded material')
    if DENIED.search(path):
        reasons.append('binary requiring provenance review')
    if re.search(r'(?:^|/)firmware/.*\.(?:dat|zip)$', path, re.I):
        reasons.append('firmware payload requiring review')
    if DECOMPILED.search(path):
        reasons.append('decompiled or analysis output requiring review')
    if data.startswith((b'\x7fELF', b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xce\xfa\xed\xfe', b'\xfe\xed\xfa\xce', b'\xca\xfe\xba\xbe', b'MZ')):
        reasons.append('executable binary signature')
    if re.match(rb'dex\n[0-9]{3}\0', data):
        reasons.append('Android bytecode signature')
    if data.startswith(b'PK\x03\x04'):
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                names = set(archive.namelist())
                if 'AndroidManifest.xml' in names and any(n.startswith('classes') and n.endswith('.dex') for n in names):
                    reasons.append('Android application archive signature')
                if any(n.startswith('Payload/') and '.app/' in n for n in names):
                    reasons.append('iOS application archive signature')
                if any(DENIED.search(n) or re.search(r'(?:^|/)firmware/.*\.(?:dat|zip)$', n, re.I) for n in names):
                    reasons.append('archive contains a binary requiring review')
        except (zipfile.BadZipFile, OSError):
            reasons.append('unreadable archive')
    if SECRET.search(data):
        reasons.append('possible credential')
    return reasons


def paths():
    data = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT)
    return [p.decode('utf-8', 'surrogateescape') for p in data.split(b'\0') if p]


def history():
    """Inspect blobs and commit metadata reachable from local refs, once per object."""
    output = subprocess.check_output(['git', 'rev-list', '--objects', '--all'], cwd=ROOT)
    objects = []
    for line in output.splitlines():
        oid, _, path = line.partition(b' ')
        objects.append((oid, path.decode('utf-8', 'surrogateescape')))
    proc = subprocess.Popen(['git', 'cat-file', '--batch'], cwd=ROOT,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    findings = 0
    try:
        for oid, path in objects:
            proc.stdin.write(oid + b'\n')
            proc.stdin.flush()
            header = proc.stdout.readline().split()
            if len(header) != 3:
                raise RuntimeError('git cat-file returned an invalid object header')
            size = int(header[2])
            data = proc.stdout.read(size)
            if len(data) != size or proc.stdout.read(1) != b'\n':
                raise RuntimeError('git cat-file returned an incomplete object')
            if header[1] not in (b'blob', b'commit', b'tag'):
                continue
            for reason in inspect(path, data, historical=True):
                print(f'{oid.decode()} {path or "(commit)"}: {reason}')
                findings += 1
    finally:
        proc.stdin.close()
        proc.stdout.close()
        if proc.wait() != 0:
            raise RuntimeError('git cat-file failed')
    return findings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--history', action='store_true', help='scan reachable Git objects from all local refs')
    parser.add_argument('files', nargs='*', help='files to inspect, defaults to tracked files')
    args = parser.parse_args()
    if args.history:
        if args.files:
            parser.error('--history cannot be combined with files')
        findings = history()
        print(f'{findings} finding(s). This targeted scan does not establish provenance or detect all secrets.')
        return int(bool(findings))
    findings = 0
    for name in args.files or paths():
        path = ROOT / name
        if not path.is_file() or path.is_symlink():
            continue
        try:
            reasons = inspect(name, path.read_bytes())
        except OSError as exc:
            print(f'{name}: cannot read: {exc}', file=sys.stderr)
            findings += 1
            continue
        for reason in reasons:
            print(f'{name}: {reason}')
            findings += 1
    print(f'{findings} finding(s). This targeted scan does not establish provenance or detect all secrets.')
    return int(bool(findings))


if __name__ == '__main__':
    sys.exit(main())
