from pathlib import Path
from runpy import run_path
import unittest

from PIL import Image


build_mosaic = run_path(str(Path(__file__).resolve().parents[1] / "character-swap-mosaic.py"))["build_mosaic"]


class CharacterMosaicTest(unittest.TestCase):
    def test_smaller_photos_grow_to_fill_the_row(self):
        sizes = [(120, 240), (150, 150), (168, 240), (120, 240), (72, 144), (84, 144)]
        colors = [(20, 45, 80), (75, 120, 170), (140, 50, 20), (10, 170, 35), (70, 30, 230), (240, 150, 70)]
        mosaic = build_mosaic([Image.new("RGBA", size, (*color, 255)) for size, color in zip(sizes, colors)])
        self.assertEqual(mosaic.size, (438, 480))

        # The last two photos reach the row height without cropping or overlap.
        bounds = [(0, 0, 120, 240), (120, 45, 270, 195), (270, 0, 438, 240),
                  (29, 240, 149, 480), (149, 240, 269, 480), (269, 240, 409, 480)]
        for box, color in zip(bounds, colors):
            self.assertEqual(mosaic.crop(box).getextrema(), tuple((value, value) for value in color))


if __name__ == "__main__":
    unittest.main()
