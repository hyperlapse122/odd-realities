"""Inspect local Nordic DFU archives without extracting or trusting filenames."""
import argparse
import io
import hashlib
import json
from pathlib import Path
import re
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[3]
MAX_SIZE = 4 * 1024 * 1024
DECODER = """
import {parseR1InitPacket, validateR1InitPacket} from './packages/protocol/dist/index.js';
import {readFileSync} from 'node:fs';
const bytes = readFileSync(0);
const n = bytes.readUInt32BE();
const packet = parseR1InitPacket(bytes.subarray(4, 4+n));
const errors = validateR1InitPacket(packet, {firmware: bytes.subarray(4+n), requireSigned:true});
if (errors.length) throw new Error(errors.join(', '));
const {signature,fwHash,...metadata} = packet;
console.log(JSON.stringify(metadata));
"""


def fingerprint(data):
    return {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}


def inspect(path):
    if path.stat().st_size > MAX_SIZE:
        raise ValueError('archive exceeds inspection limit')
    with path.open('rb') as source:
        raw = source.read(MAX_SIZE + 1)
    if len(raw) > MAX_SIZE:
        raise ValueError('archive exceeds inspection limit')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or sum(i.file_size for i in archive.infolist()) > MAX_SIZE:
            raise ValueError('duplicate names or oversized payload')
        manifest = json.loads(archive.read('manifest.json'))['manifest']
        if not isinstance(manifest, dict) or not manifest:
            raise ValueError('missing DFU components')
        files = ['manifest.json']
        for entry in manifest.values():
            files.extend([entry['bin_file'], entry['dat_file']])
        if sorted(names) != sorted(files):
            raise ValueError('unexpected, reused or missing archive member')
        components = {}
        for kind, entry in manifest.items():
            binary = archive.read(entry['bin_file'])
            dat = archive.read(entry['dat_file'])
            info = {'bin': fingerprint(binary), 'dat': fingerprint(dat)}
            if kind == 'application':
                info.update(inspect_application(binary, dat))
            else:
                info['init'] = None
            components[kind] = info
    return {'archive': fingerprint(raw), 'components': components,
            'signatureVerified': False, 'deviceIdentityVerified': False}


def inspect_application(binary, dat):
    if len(dat) > 65536:
        raise ValueError('application init packet exceeds inspection limit')
    versions = sorted({v.decode() for v in re.findall(rb'(?<![0-9.])2\.\d+\.\d+\.\d{4}(?![0-9])', binary)})
    result = subprocess.run(['node', '--input-type=module', '-e', DECODER], cwd=ROOT,
                            input=len(dat).to_bytes(4, 'big') + dat + binary, capture_output=True)
    if result.returncode:
        raise ValueError('protocol decoder or DAT/BIN validation failed; build the protocol package first')
    return {'embeddedVersionCandidates': versions, 'init': json.loads(result.stdout)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archives', type=Path, nargs='+')
    for source in parser.parse_args().archives:
        print(json.dumps(inspect(source)))
