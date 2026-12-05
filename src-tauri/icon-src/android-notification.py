#!/usr/bin/env python3
"""Android's status bar icon for Elti's notification: the glyph cut out of
ios.png in white on clear, at the five densities (24 dp, with 2 dp around
the glyph), as Android asks of a notification's small icon.

The glyph is never redrawn: each pixel's opacity is how far ios.png is from
its dark background there, so the cut follows the artwork's own edges.

No libraries: PNG is read and written with zlib alone.

    python3 src-tauri/icon-src/android-notification.py \
        src-tauri/icon-src/ios.png src-tauri/gen/android/app/src/main/res
"""

import os
import struct
import sys
import zlib

# The glyph's box in ios.png (1024 px), and the part of the picture that
# fills the 24 dp icon: the glyph spans 20 dp of it.
GLYPH = (232, 232, 795, 792)
DENSITIES = {"mdpi": 24, "hdpi": 36, "xhdpi": 48, "xxhdpi": 72, "xxxhdpi": 96}
NAME = "ic_stat_elti.png"


def read_png(path):
    data = open(path, "rb").read()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
    pos, idat, width, height = 8, b"", 0, 0
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos : pos + 8])
        body = data[pos + 8 : pos + 8 + length]
        if kind == b"IHDR":
            width, height, depth, colour, _, _, interlace = struct.unpack(">IIBBBBB", body)
            assert depth == 8 and colour == 6 and interlace == 0, "8-bit RGBA, not interlaced"
        elif kind == b"IDAT":
            idat += body
        pos += 12 + length
    raw = zlib.decompress(idat)
    stride, bpp = width * 4, 4
    rows, prev, i = [], bytearray(stride), 0
    for _ in range(height):
        kind, line = raw[i], bytearray(raw[i + 1 : i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b = prev[x]
            c = prev[x - bpp] if x >= bpp else 0
            if kind == 1:
                line[x] = (line[x] + a) & 255
            elif kind == 2:
                line[x] = (line[x] + b) & 255
            elif kind == 3:
                line[x] = (line[x] + (a + b) // 2) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(line)
        prev = line
    return width, height, rows


def write_png(path, size, alpha):
    raw = b"".join(
        b"\x00" + b"".join(bytes((255, 255, 255, alpha[y][x])) for x in range(size))
        for y in range(size)
    )

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    open(path, "wb").write(png)


def main(source, res):
    _, _, rows = read_png(source)
    # How far from the background a pixel is: the background is near black,
    # the glyph orange, so red tells them apart.
    def ink(x, y):
        r = rows[y][x * 4]
        return max(0.0, min(1.0, (r - 40) / (230 - 40)))

    left, top, right, bottom = GLYPH
    span = max(right - left, bottom - top) * 24 / 20
    cx, cy = (left + right) / 2, (top + bottom) / 2
    x0, y0 = cx - span / 2, cy - span / 2
    for density, size in DENSITIES.items():
        step = span / size
        alpha = []
        for j in range(size):
            line = []
            for i in range(size):
                # The mean over the source pixels this one covers.
                xs = range(int(x0 + i * step), int(x0 + (i + 1) * step))
                ys = range(int(y0 + j * step), int(y0 + (j + 1) * step))
                total = sum(ink(x, y) for y in ys for x in xs)
                line.append(round(255 * total / (len(xs) * len(ys))))
            alpha.append(line)
        folder = os.path.join(res, f"drawable-{density}")
        os.makedirs(folder, exist_ok=True)
        write_png(os.path.join(folder, NAME), size, alpha)
        print(os.path.join(folder, NAME))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
