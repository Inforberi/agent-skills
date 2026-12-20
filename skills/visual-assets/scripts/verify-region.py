"""Compare aligned 8-bit RGB(A) PNGs under a binary grayscale PNG mask."""
import argparse
import json
import struct
import sys
from contextlib import ExitStack


def check(before_path, after_path, mask_path):
    from PIL import Image, ImageChops

    def open_png(stack, path, color_types, depths):
        handle = stack.enter_context(open(path, "rb"))
        header = handle.read(29)
        if (len(header) != 29 or header[:8] != b"\x89PNG\r\n\x1a\n" or
                header[8:16] != b"\0\0\0\rIHDR"):
            raise ValueError("expected a PNG file")
        width, height, depth, typ = struct.unpack(">IIBB", header[16:26])
        if depth not in depths or typ not in color_types:
            raise ValueError("unsupported PNG bit depth or color type")
        if not (0 < width * height <= 16_000_000):
            raise ValueError("expected between 1 and 16,000,000 pixels inclusive")
        handle.seek(0)
        im = stack.enter_context(Image.open(handle, formats=["PNG"]))
        if im.n_frames != 1 or im.getexif().get(274, 1) != 1:
            raise ValueError("normalize frames and orientation before comparing")
        return im

    with ExitStack() as stack:
        src = open_png(stack, before_path, {2, 6}, {8})
        dst = open_png(stack, after_path, {2, 6}, {8})
        mask = open_png(stack, mask_path, {0}, {1, 8})
        if not (src.size == dst.size == mask.size):
            raise ValueError("image and mask dimensions must match")
        if any(src.info.get(key) != dst.info.get(key)
               for key in ("icc_profile", "srgb", "gamma", "chromaticity")):
            raise ValueError("normalize color profiles before comparing")
        if "transparency" in mask.info:
            raise ValueError("mask must not contain transparency")
        mask = mask.convert("L")
        counts = mask.histogram()
        if not counts[255] or sum(counts[1:255]):
            raise ValueError("mask must be binary, with at least one white pixel")
        rgba1, rgba2 = src.convert("RGBA"), dst.convert("RGBA")
        # Work in stripes: six full-sized intermediate planes are unnecessary.
        changed = 0
        width, height = mask.size
        for y in range(0, height, 128):
            box = (0, y, width, min(y + 128, height))
            diff = ImageChops.difference(rgba1.crop(box), rgba2.crop(box))
            maximum = diff.getchannel("R")
            for band in "GBA":
                maximum = ImageChops.lighter(maximum, diff.getchannel(band))
            selected = ImageChops.multiply(maximum, mask.crop(box))
            changed += sum(selected.histogram()[1:])
        return {"status": "different" if changed else "equal",
                "protected_pixels": counts[255], "changed_pixels": changed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("before", "after", "mask"):
        parser.add_argument(name)
    args = parser.parse_args()
    try:
        result = check(args.before, args.after, args.mask)
    except (ImportError, OSError, ValueError, SyntaxError, EOFError, struct.error) as exc:
        print(json.dumps({"status": "not_checked", "reason": str(exc)}))
        return 2
    print(json.dumps(result))
    return int(bool(result["changed_pixels"]))


if __name__ == "__main__":
    sys.exit(main())
