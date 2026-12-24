#!/usr/bin/env python3
"""Extract G2 EVENOTA wake-word facts from the cached firmware image.

Usage:
  python3 knowledge/tools/analysis/inspect_g2_hey_even.py \
      $HOME/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin \
      /path/to/external/g2-hey-even.json
"""
import argparse
import hashlib
import json
import re
import struct
from pathlib import Path

MAIN_WAKE_MARKERS = [
    'can not wake evenai',
    'ignore wakeup source',
    'ignore EvenAI wakeup',
    'evenai wake up debounced',
    'Even AI wake up, showing listening text',
    'codec wakeup: count',
    'wake count unchanged',
    'wake query timeout',
    'SwitchWakeupMode success',
    'wake: interrupted',
    'input event check failed',
    'SVC_EvenAIWakeup',
    'gx8002_wake_start',
    'GX8002_SwitchWakeupMode',
    'recv vad status',
    'launch evenai via manual wake up',
    'ignore synchronized wake',
    'wake timer start failed',
    'wake: drop unexpected',
]
CODEC_MARKERS = [
    '[LVP]Low-Power Voice Preprocess',
    '[LVP_KWS ]Kws Use',
    '[LVP_MAX_DECODE]',
    '[ST]bunkws threshold_offset',
    'wake up hey even',
    'wake up hi even',
    'hey_even',
    'hi_even',
    'voice event query',
    'open vad reporting',
    'close vad reporting',
    'switch wakeup cmd',
    'dmic init master',
]
KNOWN_KEYWORDS = ('hey_even', 'hi_even')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def parse_bundle(data):
    if data[:8] != b'EVENOTA\x00':
        raise ValueError('not an EVENOTA bundle')
    count = struct.unpack_from('<I', data, 8)[0]
    toc_end = 0x40 + count * 16
    if data[toc_end:toc_end + 16] != b'evenota\x00' + b'\x00' * 8:
        raise ValueError('missing EVENOTA TOC trailer')
    components = {}
    for i in range(count):
        off = 0x40 + i * 16
        entry_id, absolute, stored_size, crc = struct.unpack_from('<IIII', data, off)
        comp = data[absolute:absolute + stored_size]
        if len(comp) != stored_size or comp[0x14:0x18] != b'EVEN':
            raise ValueError(f'bad component {i}')
        payload_size = struct.unpack_from('<I', comp, 8)[0]
        payload = comp[128:128 + payload_size]
        if len(payload) != payload_size:
            raise ValueError(f'truncated component {i}')
        name = comp[0x30:0x80].split(b'\x00', 1)[0].decode('ascii')
        components[name] = {
            'entryId': entry_id,
            'typeId': struct.unpack_from('<I', comp, 0x24)[0],
            'offset': absolute,
            'storedSize': stored_size,
            'payloadSize': payload_size,
            'sha256': sha256(payload),
            'payload': payload,
        }
    return components


def find_offset(data, marker):
    off = data.find(marker.encode('ascii'))
    return f'0x{off:x}' if off >= 0 else None


def extract_lvp_metadata(codec):
    board_match = re.search(rb'([A-Za-z0-9_]{4,})\x00\[LVP\]Board Model: \[%s\]', codec)
    date_match = re.search(rb'20\d{2}-\d{2}-\d{2}, \d{2}:\d{2}:\d{2}', codec)
    return {
        'boardModel': board_match.group(1).decode('ascii') if board_match else None,
        'boardModelOffset': f'0x{board_match.start(1):x}' if board_match else None,
        'buildDate': date_match.group(0).decode('ascii') if date_match else None,
        'buildDateOffset': f'0x{date_match.start():x}' if date_match else None,
        'keywords': parse_keywords(codec),
    }


def parse_keywords(codec):
    found = []
    for name in KNOWN_KEYWORDS:
        off = codec.find(name.encode('ascii'))
        if off >= 0:
            found.append((name, off))
    found.sort(key=lambda item: item[1])
    entry_stride = found[1][1] - found[0][1] if len(found) >= 2 else None
    out = []
    for name, name_off in found:
        raw_name = codec[name_off:name_off + 40].split(b'\x00', 1)[0].decode('ascii')
        labels = list(struct.unpack_from('<4H', codec, name_off + 0x28))
        entry = {
            'name': raw_name,
            'nameOffset': f'0x{name_off:x}',
            'labelOffset': f'0x{name_off + 0x28:x}',
            'labelWordsU16': labels[:2],
            'labelLength': struct.unpack_from('<I', codec, name_off + 0x48)[0],
            'threshold': struct.unpack_from('<I', codec, name_off + 0x4c)[0],
            'eventId': struct.unpack_from('<I', codec, name_off + 0x50)[0],
            'major': struct.unpack_from('<I', codec, name_off + 0x54)[0],
        }
        if entry_stride is not None:
            entry['entryStride'] = entry_stride
        out.append(entry)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('bundle')
    ap.add_argument('out')
    args = ap.parse_args()
    bundle_data = Path(args.bundle).read_bytes()
    comps = parse_bundle(bundle_data)
    by_type = {c['typeId']: c for c in comps.values()}
    if 4 not in by_type or 0 not in by_type:
        raise SystemExit('bundle is missing codec typeId 4 or main typeId 0')
    codec = by_type[4]['payload']
    main_fw = by_type[0]['payload']
    sections = []
    for i in range(struct.unpack_from('<I', codec, 8)[0]):
        base = 0x10 + i * 16
        sec_id, size, offset, crc = struct.unpack_from('<IIII', codec, base)
        sections.append({
            'id': sec_id, 'size': size, 'offset': f'0x{offset:x}',
            'crc32cField': f'0x{crc:08x}',
        })
    doc = {
        'device': 'Even Realities G2',
        'offsetBasis': 'component payload offsets',
        'bundle': {
            'sha256': sha256(bundle_data),
            'size': len(bundle_data),
            'imageName': bundle_data[0x30:0x40].split(b'\x00', 1)[0].decode('ascii'),
            'count': struct.unpack_from('<I', bundle_data, 8)[0],
        },
        'components': {
            name: {k: v for k, v in c.items() if k != 'payload'}
            for name, c in sorted(comps.items())
        },
        'codec': {
            'format': 'FWPK',
            'fwpkVersion': f'0x{struct.unpack_from("<I", codec, 4)[0]:04x}',
            'sections': sections,
            'lvp': extract_lvp_metadata(codec),
            'markers': {m: find_offset(codec, m) for m in CODEC_MARKERS},
        },
        'main': {
            'sp': f'0x{struct.unpack_from("<I", main_fw, 0x20)[0]:08x}',
            'resetHandler': f'0x{struct.unpack_from("<I", main_fw, 0x24)[0]:08x}',
            'markers': {m: find_offset(main_fw, m) for m in MAIN_WAKE_MARKERS},
        },
    }
    Path(args.out).write_text(json.dumps(doc, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'wrote {args.out}')


if __name__ == '__main__':
    main()
