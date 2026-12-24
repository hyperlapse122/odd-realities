#!/usr/bin/env python3
"""Wrap a raw ARM Cortex-M firmware image in a minimal ELF32 executable for llvm-objdump.

The payload is placed at file offset 0x1000 and mapped at --base (default 0x27000),
so objdump virtual addresses match Ghidra/analysis addresses. Usage:

    raw_to_elf.py application.bin out.elf --base 0x27000 --entry 0x488
    llvm-objdump -d --triple=thumbv7-none-eabi out.elf
"""
import argparse
import struct

PT_LOAD = 1
PF_X, PF_R = 1, 4
EM_ARM = 40
ET_EXEC = 2
PAYLOAD_OFFSET = 0x1000


def build(payload: bytes, base: int, entry_off: int) -> bytes:
    if not payload:
        raise ValueError('empty payload')
    if base <= 0 or base % 0x1000 != 0:
        raise ValueError('base must be page-aligned and non-zero')
    entry = base + entry_off
    e_ident = b'\x7fELF\x01\x01\x01' + b'\x00' * 9  # ELF32, little-endian, version 1, SysV
    ehdr = struct.pack(
        '<16sHHIIIIIHHHHHH',
        e_ident, ET_EXEC, EM_ARM, 1, entry, 52, 0, 0x05000200,
        52, 32, 1, 40, 0, 0,
    )
    phdr = struct.pack(
        '<IIIIIIII',
        PT_LOAD, PAYLOAD_OFFSET, base, base, len(payload), len(payload),
        PF_R | PF_X, 0x1000,
    )
    out = bytearray(PAYLOAD_OFFSET)
    out[:len(ehdr)] = ehdr
    out[52:52 + len(phdr)] = phdr
    out.extend(payload)
    return bytes(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('input')
    ap.add_argument('output')
    ap.add_argument('--base', default='0x27000', help='load base (default 0x27000)')
    ap.add_argument('--entry', default='0x488', help='entry file offset relative to base (default 0x488)')
    args = ap.parse_args()
    payload = open(args.input, 'rb').read()
    out = build(payload, int(args.base, 0), int(args.entry, 0))
    with open(args.output, 'wb') as f:
        f.write(out)
    print(f'wrote {args.output} ({len(out)} bytes, payload {len(payload)} B @ {args.base})')


if __name__ == '__main__':
    main()
