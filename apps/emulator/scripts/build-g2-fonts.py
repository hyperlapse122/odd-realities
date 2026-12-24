"""Build local LVGL XIP data for the G2 2.5.0.14 Renode target."""
from argparse import ArgumentParser
from gzip import GzipFile
from hashlib import sha256
from io import BytesIO
from zipfile import ZipFile
from pathlib import Path
from struct import pack
from PIL import Image, ImageDraw, ImageFont

RANGES = [(0x3000, 0x30ff),
          (0x3130, 0x318f), (0x4e00, 0x9fff), (0xac00, 0xd7a3), (0xff01, 0xff60)]
SLOT = 6 * 1024 * 1024


def build(font_data, base):
    maps, glyphs, pixels = bytearray(), bytearray(16), bytearray()
    # LVGL large glyph records and dense FORMAT0_TINY maps use absolute XIP addresses.
    for first, last in RANGES:
        maps.extend(pack('<IHHIIHBB', first, last-first+1, len(glyphs)//16, 0, 0, 0, 2, 0))
        # Match the 16-pixel Latin capital height and align the ink, including descenders.
        hangul = first in (0x3130, 0xac00)
        size, baseline, offset_y = (18, 15, -1) if hangul else (12, 10, -2)
        font = ImageFont.truetype(BytesIO(font_data), size)
        for cp in range(first, last+1):
            char = chr(cp)
            # Nema reads one extra A4 byte at the end of each row.
            image = Image.new('L', (size + 2, size))
            ImageDraw.Draw(image).text((0, baseline), char, font=font, fill=255, anchor='ls')
            glyphs.extend(pack('<IIHHhh', len(pixels), size * 16, size, size, 0, offset_y))
            data = image.tobytes()
            pixels.extend((a & 240) | (b >> 4) for a, b in zip(data[::2], data[1::2]))
    header = pack('<I32s16sIHH4x', 0x5a5a5a5a, b'Lens CJK', b'1.1', base+64, 24, 5)
    cmap = base + 84
    desc = pack('<IIIIHH', cmap+len(maps)+len(glyphs), cmap+len(maps), cmap, 0,
                0, 0xc800 | len(RANGES))
    result = header + desc + maps + glyphs + pixels
    if len(result) > SLOT:
        raise ValueError('Font exceeds the XIP slot')
    return result


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    digest = sha256(args.archive.read_bytes()).hexdigest()
    if digest != "2d13900c20b57a01c00eea13b1f050a96a3392d1db7fbf2b1b6b8aee59ca7859":
        parser.error("Expected Fusion Pixel 12px monospaced TTF release 2026.11.10")
    with ZipFile(args.archive) as archive:
        data = archive.read("fusion-pixel-12px-monospaced-ko.ttf")
    root = Path(__file__).resolve().parents[1] / "rust/crates/even-emulator-core/fonts"
    with (root / "lens-cjk.gz").open("wb") as output:
        with GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as stream:
            stream.write(build(data, 0x80100000))
