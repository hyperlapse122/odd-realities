# /// script
# dependencies = ["littlefs-python==0.19.2"]
# ///
"""Check a G2 Renode NOR/MRAM capture against a pinned G2 update."""

import argparse
import hashlib
import struct
from pathlib import Path

from littlefs import LittleFS, UserContext

BUNDLE_SHA256 = {
    "f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e",
    "1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce",
}


def check(name: str, actual: bytes, expected: bytes) -> None:
    if actual != expected:
        raise ValueError(f"{name} differs from the expected {len(expected)} bytes")
    print(name, len(actual), hashlib.sha256(actual).hexdigest())


def verify(bundle: bytes, capture: Path, installed: bool) -> None:
    if hashlib.sha256(bundle).hexdigest() not in BUNDLE_SHA256:
        raise ValueError("expected a pinned G2 bundle")
    nor = (capture / "ota-nor.bin").read_bytes()
    mram = (capture / "ota-mram.bin").read_bytes()
    if len(nor) != 0x2000000 or len(mram) != 0x400000:
        raise ValueError("expected 32 MiB NOR and 4 MiB MRAM")
    partition = bytearray(nor[0x1400000:0x1FC0000])
    fs = LittleFS(context=UserContext(buffer=partition), mount=False,
                  block_size=4096, block_count=len(partition) // 4096)
    fs.mount()
    try:
        for i in range(6):
            offset, size = struct.unpack_from("<II", bundle, 0x44 + 16 * i)
            name = bundle[offset + 48:offset + 128].split(b"\0")[0].decode()
            payload = bundle[offset + 128:offset + size]
            with fs.open("/" + name, "rb") as file:
                check(name, file.read(), payload)
            if name == "ota/s200_bootloader.bin":
                check("MRAM bootloader", mram[0x10000:0x10000 + len(payload)], payload)
            if installed and name == "ota/s200_firmware_ota.bin":
                image = payload[32:]
                check("MRAM application", mram[0x38000:0x38000 + len(image)], image)
    finally:
        fs.unmount()
    check("MRAM flag", mram[0x3FE000:0x3FE004], (b"\xff" if installed else b"\x55") * 4)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("capture", type=Path)
    parser.add_argument("--installed", action="store_true")
    args = parser.parse_args()
    verify(args.bundle.read_bytes(), args.capture, args.installed)
