"""Ridge z11 child grid, input coverage and cross-language fixture."""

import io
from pathlib import Path
from types import SimpleNamespace
import unittest
import zlib

import numpy as np
from PIL import Image

import detail
import ridge
from test_ridge import golden_field, source


def codes(data):
    raw = zlib.decompress(data[ridge.HEADER_BYTES:], -15)
    return np.stack([ridge._unpredict(p) for p in np.frombuffer(raw, np.int8).reshape(2, 512, 512)])


class DetailTest(unittest.TestCase):
    def test_children_share_a_halo_and_match_independent_responses_at_the_seam(self):
        cell = ridge.cell_m(10, 392)[0] / 2
        # Place one hill in the NW child and a second on its eastern edge.
        hill = golden_field(cell, 576, 784)
        for shift in (0, 212):
            fetch = source(lambda x, y: hill(x - shift, y))
            children = detail.build_children(SimpleNamespace(tile=fetch), 288, 392)
            self.assertEqual(set(children), {(576, 784), (576, 785), (577, 784), (577, 785)})
            if shift == 0:
                golden = Path(__file__).with_name("detail.ridge").read_bytes()
                self.assertEqual(children[576, 784][:64], golden[:64])
                np.testing.assert_allclose(codes(children[576, 784]), codes(golden), atol=1)
            else:
                for x in (576, 577):
                    spacing, _ = ridge.cell_m(11, 784)
                    halo = ridge.halo_px(spacing)
                    h, _ = ridge.window(fetch, 11, x, 784, halo)
                    expected = np.round(np.array(ridge.response(h, spacing, halo)) / ridge.W_STEP)
                    np.testing.assert_allclose(codes(children[x, 784]), expected, atol=1)

    def test_missing_child_is_never_a_sea_tile_and_a_missing_halo_needs_zero_evidence(self):
        water = np.zeros((512, 512), np.float32)
        ancestor = water.copy()
        def fetch(z, x, y):
            if z == 11:
                return None if (x, y) == missing else water
            return ancestor if z == 10 else None
        missing = 576, 784
        self.assertIsNone(detail._window(fetch, 288, 392, 8))
        missing = 575, 783
        self.assertIsNotNone(detail._window(fetch, 288, 392, 8))
        for value in (1, -1, np.nan):
            ancestor[400, 400] = value
            self.assertIsNone(detail._window(fetch, 288, 392, 8))
        self.assertFalse(detail._zero_parent(lambda *_: None, *missing))

    def test_excluded_source_never_read_and_longitude_wraps(self):
        self.assertIsNone(detail._window(lambda *_: self.fail(), *ridge.tile_of(35, 138), 8))
        self.assertTrue(detail._excluded(11, *ridge.tile_of(20.4, 136.1, 11)))
        self.assertTrue(detail._excluded(11, *ridge.tile_of(24.3, 153.98, 11)))
        water = np.zeros((512, 512), np.float32)
        h = detail._window(lambda z, x, y: water + (x == 2047), 0, 392, 8)
        self.assertTrue(h[:, :8].all())
        self.assertFalse(h[:, 8:].any())
        self.assertFalse(detail.build_children(None, 0, 0))

    def test_malformed_terrain_never_broadcasts_or_becomes_a_depression(self):
        for image in (Image.new("RGBA", (512, 512), (1, 2, 3, 0)), Image.new("RGB", (1, 512))):
            data = io.BytesIO()
            image.save(data, "WEBP", lossless=True)
            with self.assertRaises(ValueError):
                ridge.terrarium(data.getvalue(), strict=True)
        data = io.BytesIO()
        Image.new("RGB", (512, 512)).save(data, "PNG", transparency=(0, 0, 0))
        with self.assertRaises(ValueError):
            ridge.terrarium(data.getvalue(), strict=True)
        with self.assertRaises(ValueError):
            detail._window(lambda *_: np.full((512, 512), np.nan), 288, 392, 8)
