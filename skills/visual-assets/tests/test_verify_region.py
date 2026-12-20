"""Optional regression suite. Run this file directly; input stays in a temp dir."""
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

try:
    from PIL import Image, PngImagePlugin
except ImportError:
    Image = None


TOOL = Path(__file__).resolve().parents[1] / "scripts" / "verify-region.py"


@unittest.skipIf(Image is None, "optional image verifier needs Pillow")
class ProtectedRegion(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.paths = [Path(temp.name) / (n + ".png") for n in ("before", "after", "mask")]
        self.size = (3, 130)
        self.point = (1, 129)  # exercise a second comparison stripe
        self.image = Image.new("RGBA", self.size, (200, 10, 40, 255))
        self.mask = Image.new("L", self.size, 0)
        self.mask.putpixel(self.point, 255)
        self.image.save(self.paths[0]); self.image.save(self.paths[1])
        self.mask.save(self.paths[2])

    def check(self, code, changed=None, protected=1):
        proc = subprocess.run([sys.executable, str(TOOL), *map(str, self.paths)],
                              capture_output=True, text=True, timeout=20)
        self.assertEqual(proc.returncode, code, proc.stderr or proc.stdout)
        data = json.loads(proc.stdout)
        if code == 2:
            self.assertEqual(data["status"], "not_checked")
            self.assertTrue(data["reason"])
            self.assertNotIn("changed_pixels", data)
        else:
            self.assertEqual(data, {"status": "different" if code else "equal",
                                    "changed_pixels": changed, "protected_pixels": protected})

    def test_equal(self):
        self.check(0, 0)

    def test_changed_outside(self):
        self.image.putpixel((0, 0), (0, 0, 0, 0))
        self.image.save(self.paths[1])
        self.check(0, 0)

    def test_each_channel_inside(self):
        for i in range(4):
            with self.subTest(channel=i):
                v = [200, 10, 40, 255]; v[i] -= 1
                self.image.putpixel(self.point, tuple(v))
                self.image.save(self.paths[1])
                self.check(1, 1)

    def test_rgb_under_zero_alpha(self):
        blank = Image.new("RGBA", self.size, (0, 0, 0, 0))
        blank.save(self.paths[0])
        blank.putpixel(self.point, (1, 0, 0, 0))
        blank.save(self.paths[1])
        self.check(1, 1)

    def test_1bit_mask(self):
        self.mask.convert("1").save(self.paths[2])
        self.check(0, 0)

    def test_invalid_mask(self):
        for mode, value, size, opts in (
            ("L", 0, self.size, {}), ("L", 128, self.size, {}),
            ("L", 255, (3, 3), {}), ("RGB", "white", self.size, {}),
            ("I;16", 255, self.size, {}), ("L", 255, self.size, {"transparency": 0})):
            with self.subTest(mode=mode, value=value, size=size, options=opts):
                Image.new(mode, size, value).save(self.paths[2], **opts)
                self.check(2)

    def test_differing_color_profile(self):
        metadata = PngImagePlugin.PngInfo()
        metadata.add(b"gAMA", struct.pack(">I", 45455))
        self.image.save(self.paths[1], pnginfo=metadata)
        self.check(2)

    def test_orientation(self):
        exif = Image.Exif()
        exif[274] = 6
        self.image.save(self.paths[1], exif=exif)
        self.check(2)

    def test_missing_image(self):
        self.paths[1].unlink()
        self.check(2)

    def test_invalid_image(self):
        self.paths[1].write_bytes(b"not an image")
        self.check(2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
