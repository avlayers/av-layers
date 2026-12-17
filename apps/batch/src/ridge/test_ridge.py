"""Synthetic checks of ridge.py; run with the pinned dependencies in ci.yml."""

import math
import unittest
from pathlib import Path

import numpy as np

import ridge
from ridge import SIZE, W_STEP

PIN = "fa356a37"


def source(height_of):
    """A fetch over a synthetic field: height_of(X, Y) in metres from global pixel coordinates and cell size."""
    def fetch(z, x, y, cell=None):
        yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(np.float64)
        return height_of(x * SIZE + xx, y * SIZE + yy).astype(np.float32)
    return fetch


def tile_row(lat):
    return ridge.tile_of(lat, 0.0)[1]


def agnesi(h0, a, center_px, cell):
    return lambda X, Y: h0 * a * a / (((X - center_px) * cell) ** 2 + a * a)


def build(fetch, z, x, y):
    data, stats = ridge.build_tile(fetch, z, x, y, PIN)
    return ridge.decode_tile(data, full=True), stats


class RidgeTest(unittest.TestCase):
    def test_agnesi_ridge_matches_closed_form_at_every_height(self):
        y = tile_row(45.0)
        cell, _ = ridge.cell_m(ridge.ZOOM, y)
        x, h0, a = 100, 300.0, 500.0
        center = x * SIZE + SIZE / 2
        fetch = source(agnesi(h0, a, center, cell))
        halo = ridge.halo_px(cell)
        h, _ = ridge.window(fetch, ridge.ZOOM, x, y, halo)
        planes = ridge.response(h, cell, halo)
        xm = (np.arange(SIZE) - SIZE / 2) * cell
        for i, z in enumerate(ridge.HEIGHTS_M):
            b = a + z  # w/U = d/dx [h0 a b / (x² + b²)]
            exact = -2 * h0 * a * b * xm / (xm ** 2 + b ** 2) ** 2
            got = planes[2 * i][SIZE // 2]
            self.assertLessEqual(abs(int(np.argmax(got)) - int(np.argmax(exact))), 1)
            self.assertAlmostEqual(got.max() / exact.max(), 1, delta=0.03)
            self.assertLess(np.abs(planes[2 * i + 1]).max(), 0.01)  # no north response to a north-south ridge

    def test_wind_from_west_lifts_west_face(self):
        y = tile_row(45.0)
        cell, _ = ridge.cell_m(ridge.ZOOM, y)
        x = 100
        tile, _ = build(source(agnesi(300.0, 800.0, x * SIZE + SIZE / 2, cell)), ridge.ZOOM, x, y)
        direction = math.radians(270)  # met: blowing from the west
        u, v = -math.sin(direction), -math.cos(direction)
        w = u * tile["planes"][0] + v * tile["planes"][1]
        self.assertGreater(w[SIZE // 2, SIZE // 2 - 20], 0.1)
        self.assertLess(w[SIZE // 2, SIZE // 2 + 20], -0.1)

    def test_north_plane_follows_the_map_rows(self):
        y = tile_row(45.0)
        cell, _ = ridge.cell_m(ridge.ZOOM, y)
        x, halo = 100, ridge.halo_px(cell)
        h0, a = 300.0, 500.0
        along_x = source(agnesi(h0, a, x * SIZE + SIZE / 2, cell))
        along_y = source(lambda X, Y: agnesi(h0, a, y * SIZE + SIZE / 2, cell)(Y, X))  # the same ridge turned 90°
        e = ridge.response(ridge.window(along_x, ridge.ZOOM, x, y, halo)[0], cell, halo, heights=(50.0,))[0]
        n = ridge.response(ridge.window(along_y, ridge.ZOOM, x, y, halo)[0], cell, halo, heights=(50.0,))[1]
        # a wind toward north lifts the south face, which sits at larger rows
        i = np.arange(1, SIZE)  # row SIZE - i lies as far south of the crest as column i lies west of it
        np.testing.assert_allclose(n[SIZE - i, SIZE // 2], e[SIZE // 2, i], atol=W_STEP)

    def test_view_independence_across_a_seam(self):
        for lat in (38.0, 69.75):  # 69.75: both rows sit just under the 70° bound
            y = tile_row(lat)
            cell, _ = ridge.cell_m(ridge.ZOOM, y)
            # ridges of several sizes running diagonally, a steep lee face crossing tile seams
            def field(X, Y):
                s = (X + 0.6 * Y) * cell
                return 350 * np.clip(np.sin(s / 2500), 0, None) ** 3 + 120 * np.sin(s / 700 + Y * cell / 3000) ** 2
            x = 200
            base, _ = build(source(field), ridge.ZOOM, x, y)
            half = SIZE // 2
            shifted_field = lambda X, Y: field(X + half, Y + half)  # the same ground on a tiling offset by half a tile
            shifted, _ = build(source(shifted_field), ridge.ZOOM, x, y)
            nxt, _ = build(source(shifted_field), ridge.ZOOM, x - 1, y - 1)
            # base pixel (r, c) == shifted tile (x-1, y-1) pixel (r + half, c + half) for r, c < half
            a = base["planes"][:, :half, :half]
            b = nxt["planes"][:, half:, half:]
            diff = np.rint(np.abs(a - b) / W_STEP)
            self.assertLessEqual(np.quantile(diff, 0.999), 1.0, lat)
            self.assertLessEqual(diff.max(), 2.0, lat)
            ra, rb = base["relief"][:half, :half], nxt["relief"][half:, half:]
            slope = 350 * 3 / 2500 + 120 / 700  # steepest slope of the field, m per m
            self.assertLessEqual(np.abs(ra - rb).max(), max(16, 2 * slope * cell), lat)  # 16 m: one relief step above 254 m

    def test_flat_and_high_latitude_tiles_are_not_stored(self):
        flat = source(lambda X, Y: 5 * np.sin(X / 50))
        self.assertEqual(ridge.build_tile(flat, ridge.ZOOM, 10, tile_row(45.0), PIN)[1]["state"], "flat")
        self.assertEqual(ridge.build_tile(flat, ridge.ZOOM, 10, tile_row(75.0), PIN)[1]["state"], "uncovered")

    def test_missing_tile_beside_land_is_flagged(self):
        y = tile_row(45.0)
        land = source(lambda X, Y: 200 + 0 * X)
        fetch = lambda z, x, yy: None if x == 11 else land(z, x, yy)
        _, gaps = ridge.window(fetch, ridge.ZOOM, 10, y, 256)
        self.assertEqual(gaps["missing"], 3)
        self.assertGreaterEqual(gaps["missing_by_land"], 1)

    def test_codec_round_trip_and_relief_codes(self):
        r = np.array([0, 1, 29, 30, 253, 254, 255, 1000, 2286, 5000])
        back = ridge.decode_relief(ridge.encode_relief(r))
        self.assertTrue(np.all(np.abs(back - np.minimum(r, 2286)) <= 8))
        self.assertTrue(np.all(np.abs(back[:5] - r[:5]) <= 1))
        planes = [np.full((SIZE, SIZE), v, np.float32) for v in (0.5, -0.5, 1.5, -2, 0.004, 0.006)]
        tile = ridge.decode_tile(full=True, data=ridge.encode_tile(10, 5, 6, PIN, planes, np.full((SIZE, SIZE), 100.0)))
        self.assertEqual((tile["method"], tile["pin"], tile["z"], tile["x"], tile["y"]), ("ridge-v1", PIN, 10, 5, 6))
        np.testing.assert_allclose(tile["planes"][:, 0, 0], [0.5, -0.5, 1.27, -1.27, 0.0, 0.01], atol=1e-6)
        self.assertEqual(tile["relief"][0, 0], 100)

    def test_golden_tile(self):
        golden = Path(__file__).with_name("golden.ridge")
        tile = ridge.decode_tile(golden.read_bytes(), full=True)
        expect = __import__("json").loads(golden.with_suffix(".json").read_text())
        self.assertEqual(tile["pin"], expect["pin"])
        for name, (r, c, values) in expect["samples"].items():
            np.testing.assert_allclose(tile["planes"][:, r, c], values[:6], atol=1e-6, err_msg=name)
            self.assertEqual(tile["relief"][r, c], values[6])


def write_golden():
    """Regenerate golden.ridge and golden.json (run only when the format number changes)."""
    import json
    y = tile_row(45.0)
    cell, _ = ridge.cell_m(ridge.ZOOM, y)
    x = 100
    data, _ = ridge.build_tile(source(agnesi(300.0, 800.0, x * SIZE + SIZE / 2, cell)), ridge.ZOOM, x, y, PIN)
    golden = Path(__file__).with_name("golden.ridge")
    golden.write_bytes(data)
    tile = ridge.decode_tile(data, full=True)
    samples = {name: (r, c, [round(float(v), 4) for v in tile["planes"][:, r, c]] + [int(tile["relief"][r, c])])
               for name, (r, c) in {"windward": (256, 236), "crest": (256, 256), "lee": (256, 276), "corner": (0, 511)}.items()}
    golden.with_suffix(".json").write_text(json.dumps({"pin": PIN, "samples": samples}, indent=1) + "\n")


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["--write-golden"]:
        write_golden()
    else:
        unittest.main()
