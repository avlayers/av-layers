"""Spike report for ridge.py: fixtures, real-terrain seam checks, encodings, and a stratified global estimate.

uv run --with numpy==2.2.6 --with scipy==1.18.1 --with pillow==13.0.0 --with pmtiles==3.4.1 python report.py --out DIR
"""

import argparse
import io
import json
import math
import random
import time
import zlib
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

import ridge
from ridge import SIZE, ZOOM

FIXTURES = {  # name: lat, lon, met wind direction onto the face
    "massanutten": (38.75, -78.60, 290),
    "forclaz": (45.81, 6.25, 270),
    "dunstable": (51.86, -0.54, 300),
    "forest-edge-sorriso": (-12.55, -55.72, 90),
    "torrey-pines": (32.89, -117.25, 270),
    "dune-du-pilat": (44.59, -1.21, 270),
    "jockeys-ridge": (35.964, -75.633, 45),
}
COASTAL = ("torrey-pines", "dune-du-pilat", "jockeys-ridge")
WIND_MPS, SINK_MPS = 30 / 3.6, 1.2
PHONE_VIEW_TILES = 15  # z10 tiles touched by a 390×844 px view at zoom 9 (2.5 × 4.3 tile widths, worst alignment)


def shifted(fetch, by):
    """The same ground on a tiling offset by `by` px in x and y."""
    def get(z, x, y):
        parts = [[fetch(z, x + dx, y + dy) for dx in (0, 1)] for dy in (0, 1)]
        if all(p is None for row in parts for p in row):
            return None
        big = np.block([[p if p is not None else np.zeros((SIZE, SIZE), np.float32) for p in row] for row in parts])
        return big[by:by + SIZE, by:by + SIZE]
    return get


def seam_check(src, x, y):
    half = SIZE // 2
    base = ridge.decode_tile(ridge.build_tile(src.tile, ZOOM, x, y, src.pin)[0], full=True)
    other = ridge.decode_tile(ridge.build_tile(shifted(src.tile, half), ZOOM, x - 1, y - 1, src.pin)[0], full=True)
    diff = np.rint(np.abs(base["planes"][:, :half, :half] - other["planes"][:, half:, half:]) / ridge.W_STEP)
    rel = np.abs(base["relief"][:half, :half] - other["relief"][half:, half:])
    return {"steps_p999": float(np.quantile(diff, 0.999)), "steps_max": float(diff.max()),
            "relief_max_diff_m": float(rel.max())}


def wind(direction):
    d = math.radians(direction)
    return -math.sin(d) * WIND_MPS, -math.cos(d) * WIND_MPS


def render(src, x, y, tile, direction, path):
    h = src.tile(ZOOM, x, y)
    cell, _ = ridge.cell_m(ZOOM, y)
    gy, gx = np.gradient(h, cell)
    shade = np.clip(0.6 + 0.4 * (-gx * 0.7 + gy * 0.7) / np.hypot(1, np.hypot(gx, gy)), 0, 1)
    img = np.stack([shade] * 3, -1) * 200
    u, v = wind(direction)
    p = tile["planes"]
    net = u * p[0] + v * p[1] - SINK_MPS
    lee = (u * p[2] + v * p[3]) <= -0.15 * WIND_MPS
    a = np.clip(net / 3, 0, 1)[..., None]
    img = np.where((net > 0)[..., None] & (tile["relief"] >= ridge.RELIEF_MIN_M)[..., None],
                   img * (1 - 0.8 * a) + np.array([230, 60, 20]) * 0.8 * a, img)
    stripes = ((np.add.outer(np.arange(SIZE), np.arange(SIZE)) // 4) % 2 == 0)
    img = np.where((lee & stripes)[..., None], img * 0.5 + np.array([40, 70, 200]) * 0.5, img)
    Image.fromarray(img.astype(np.uint8)).save(path)
    return {"net_climb_max_mps": float(net.max()), "net_climb_area_share": float((net > 0).mean()),
            "lee_share": float(lee.mean())}


def deflate_bytes(data):
    """The same coded planes as one deflate-raw stream with row deltas: the encoding WebP was measured against."""
    t = ridge.decode_tile(data)
    rows = [np.round(p / ridge.W_STEP).astype(np.int16) + 128 for p in t["planes"]] + [ridge.encode_relief(t["relief"])]
    raw = b"".join(np.diff(r.astype(np.int16), axis=1, prepend=0).astype(np.int8).tobytes() for r in rows)
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return len(c.compress(raw) + c.flush())


def coastal_check(src, lat, lon, tile10):
    """Peak 50 m |w/U| over the z12 tile holding the site, at z10 and at z12."""
    x12, y12 = ridge.tile_of(lat, lon, 12)
    data, stats = ridge.build_tile(src.tile, 12, x12, y12, src.pin)
    peak12 = 0.0 if data is None else float(np.abs(ridge.decode_tile(data, full=True)["planes"][:2]).max())
    q = SIZE // 4
    sub = tile10["planes"][:2, (y12 % 4) * q:(y12 % 4 + 1) * q, (x12 % 4) * q:(x12 % 4 + 1) * q]
    peak10 = float(np.abs(sub).max())
    return {"peak_z10": peak10, "peak_z12": peak12, "ratio": peak10 / peak12 if peak12 else None,
            "z12_bytes": None if data is None else len(data), "z12_cell_m": stats["cell_m"]}


def fixtures(src, out):
    rows = {}
    for name, (lat, lon, direction) in FIXTURES.items():
        x, y = ridge.tile_of(lat, lon)
        data, stats = ridge.build_tile(src.tile, ZOOM, x, y, src.pin)
        row = {**stats}
        if data:
            tile = ridge.decode_tile(data, full=True)
            area = (SIZE * stats["cell_m"] / 1000) ** 2
            row.update(kb_per_km2=len(data) / 1024 / area, deflate_bytes=deflate_bytes(data),
                       phone_view_mb=PHONE_VIEW_TILES * len(data) / 1e6,
                       **render(src, x, y, tile, direction, f"{out}/{name}.png"))
            if name in ("massanutten", "forclaz"):
                row["seam"] = seam_check(src, x, y)
            if name in COASTAL:
                row["coastal"] = coastal_check(src, lat, lon, tile)
            if name.startswith("forest"):
                row["peak_w50"] = float(np.abs(tile["planes"][:2]).max())
        if name in ("torrey-pines", "dune-du-pilat"):
            h, _ = ridge.window(src.tile, ZOOM, x, y, ridge.halo_px(stats["cell_m"]))
            row["window_min_m"] = float(h.min())
        rows[name] = row
        print(name, json.dumps(row), flush=True)
    return rows


def strata(src):
    """Land z10 tiles with |lat| <= 70°, classed by latitude band and z5 relief."""
    cells = {}
    for x5 in range(32):
        for y5 in range(32):
            tile = src.tile(5, x5, y5)
            if tile is None:
                continue
            blocks = tile.reshape(32, 16, 32, 16)  # 32 × 32 z10 tiles per z5 tile, 16 px each
            hi, lo = blocks.max(axis=(1, 3)), blocks.min(axis=(1, 3))
            for by in range(32):
                y = y5 * 32 + by
                lat = ridge.cell_m(ZOOM, y)[1]
                if abs(lat) > ridge.MAX_LAT:
                    continue
                band = "0-30" if abs(lat) < 30 else "30-50" if abs(lat) < 50 else "50-70"
                for bx in range(32):
                    if hi[by, bx] <= 0.5 and lo[by, bx] >= -0.5:
                        continue  # sea at z5
                    r = hi[by, bx] - lo[by, bx]
                    cls = "<30" if r < 30 else "30-300" if r < 300 else "300-1000" if r < 1000 else ">1000"
                    cells.setdefault((band, cls), []).append((x5 * 32 + bx, y))
    return cells


def estimate(src, out, per_stratum=25, seed=17):
    cells = strata(src)
    rng = random.Random(seed)
    jobs = [(k, t) for k, v in sorted(cells.items()) for t in rng.sample(v, min(per_stratum, len(v)))]

    def run(job):
        (k, (x, y)) = job
        data, stats = ridge.build_tile(src.tile, ZOOM, x, y, src.pin)
        cpu = sum(v for s, v in stats.get("seconds", {}).items() if s != "read")
        return k, stats["state"] == "stored", len(data) if data else 0, cpu, stats.get("missing_by_land", 0) > 0

    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(run, jobs))
    by = {}
    for k, stored, b, cpu, flag in results:
        by.setdefault(k, []).append((stored, b, cpu, flag))
    boot = np.random.default_rng(seed)

    def totals(pick):
        gb = share = cpu = 0.0
        for k, rows in by.items():
            r = np.array([rows[i] for i in pick(len(rows))], float)
            n = len(cells[k])
            gb += n * r[:, 1].mean() / 1e9
            cpu += n * r[:, 2].mean() / 3600
            share += n * r[:, 0].mean()
        return gb, share, cpu

    point = totals(lambda n: range(n))
    sims = np.array([totals(lambda n: boot.integers(0, n, n)) for _ in range(2000)])
    lo, hi = np.percentile(sims, [2.5, 97.5], axis=0)
    report = {
        "land_tiles": sum(len(v) for v in cells.values()),
        "strata": {f"{k[0]} {k[1]}": {"tiles": len(cells[k]), "sampled": len(by[k]),
                                       "stored_share": float(np.mean([r[0] for r in by[k]])),
                                       "mean_kb": float(np.mean([r[1] for r in by[k]]) / 1024),
                                       "missing_by_land_share": float(np.mean([r[3] for r in by[k]]))} for k in sorted(by)},
        "total_gb": [point[0], lo[0], hi[0]], "stored_tiles": [point[1], lo[1], hi[1]],
        "cpu_hours_one_core": [point[2], lo[2], hi[2]],
    }
    json.dump(report, open(f"{out}/estimate.json", "w"), indent=1)
    print(json.dumps(report, indent=1))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--etag")
    p.add_argument("--skip-estimate", action="store_true")
    args = p.parse_args()
    src = ridge.Mapterhorn(args.etag)
    t = time.time()
    rows = fixtures(src, args.out)
    json.dump({"etag": src.etag, "fixtures": rows}, open(f"{args.out}/fixtures.json", "w"), indent=1)
    print("fixtures s", time.time() - t)
    if not args.skip_estimate:
        estimate(src, args.out)


if __name__ == "__main__":
    main()
