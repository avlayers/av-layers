"""Ridge response tiles: rising air per 1 m/s wind over terrain, built once per z10 tile.

Linear potential flow in displaced coordinates: w(k, z) = i (k·ê) ĥ(k) e^(−|k| z), z above the ground, for ê = a unit
wind blowing *toward* east and *toward* north. A client gets w = u·E + v·N from the wind's toward-vector (u, v); a met
direction of 270° has u = +speed. Method and format: docs/research/ridge-lift.md.
"""

import argparse
import io
import json
import math
import struct
import sys
import time
import urllib.error
import urllib.request
from functools import lru_cache

import numpy as np
from PIL import Image
from scipy import fft as sfft
from scipy.ndimage import gaussian_filter, maximum_filter, minimum_filter, zoom

METHOD = b"ridge-v1"
FORMAT = 1
MAGIC = b"AVRG"
SIZE = 512
ZOOM = 10
HEIGHTS_M = (50.0, 150.0, 300.0)
W_STEP = 0.01  # w/U per int8 step
RELIEF_RADIUS_M = 3000.0
RELIEF_MIN_M = 30.0
RELIEF_FINE_M, RELIEF_KNEE_M, RELIEF_COARSE_M = 2, 254, 16
HALO_M, TAPER_M = 22000.0, 4000.0
BACKGROUND_SIGMA_M = 6000.0  # removed Gaussian background: 90% response at 17 km wavelength, 50% at 32 km
BLOCK = 8  # background grid, aligned to the global pixel grid so every window agrees
PLANE_SIDES = (SIZE, SIZE, SIZE // 2, SIZE // 2, SIZE // 4, SIZE // 4, SIZE // 4)  # E50 N50 E150 N150 E300 N300 relief
MAX_LAT = 70.0
EARTH_M = 2 * math.pi * 6378137.0
HEADER = struct.Struct("<4sB8s4sBHHBHHHH")  # 31 bytes, then three u32 image lengths, padded to 64
HEADER_BYTES = 64
PLANES = 7


def cell_m(z, y):
    """Ground size of one pixel at the centre latitude of tile row y."""
    n = 2 ** z
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 0.5) / n))))
    return EARTH_M / (n * SIZE) * math.cos(math.radians(lat)), lat


def halo_px(cell):
    return BLOCK * math.ceil(max(256, HALO_M / cell) / BLOCK)


def window(fetch, z, x, y, halo):
    """Elevation around tile (x, y) with `halo` px on each side; missing tiles read 0 m. Returns (h, gaps)."""
    n, size, reach = 2 ** z, SIZE + 2 * halo, math.ceil(halo / SIZE)
    out, gaps = np.zeros((size, size), np.float32), {"missing": 0, "missing_by_land": 0}
    span = range(-reach, reach + 1)
    tiles = {(dx, dy): fetch(z, (x + dx) % n, y + dy) if 0 <= y + dy < n else None for dx in span for dy in span}
    for (dx, dy), tile in tiles.items():
        r0, c0 = halo + dy * SIZE, halo + dx * SIZE
        rs, cs = slice(max(r0, 0), min(r0 + SIZE, size)), slice(max(c0, 0), min(c0 + SIZE, size))
        if rs.start >= rs.stop or cs.start >= cs.stop:
            continue
        if tile is None:
            gaps["missing"] += 1
            for (ex, ey), other in tiles.items():  # a present neighbour with land on the shared edge
                if other is not None and abs(ex - dx) + abs(ey - dy) == 1:
                    edge = other[0 if ey > dy else -1] if ex == dx else other[:, 0 if ex > dx else -1]
                    if (edge > 1).any():
                        gaps["missing_by_land"] += 1
                        break
            continue
        out[rs, cs] = tile[rs.start - r0:rs.stop - r0, cs.start - c0:cs.stop - c0]
    return np.nan_to_num(out, nan=0.0), gaps


def _taper(size, ramp):
    edge = np.ones(size)
    t = 0.5 - 0.5 * np.cos(np.pi * np.arange(ramp) / ramp)
    edge[:ramp], edge[size - ramp:] = t, t[::-1]
    return np.outer(edge, edge)


def response(h, cell, halo, heights=HEIGHTS_M):
    """Float w/U planes (E then N per height) for the centre SIZE² of window h."""
    size = h.shape[0]
    coarse = h.reshape(size // BLOCK, BLOCK, size // BLOCK, BLOCK).mean(axis=(1, 3))
    background = zoom(gaussian_filter(coarse, BACKGROUND_SIGMA_M / cell / BLOCK, mode="nearest"), BLOCK, order=1,
                      grid_mode=True, mode="nearest")
    d = (h - background) * _taper(size, min(math.ceil(TAPER_M / cell), halo))
    m = sfft.next_fast_len(size, real=True)
    spec = sfft.rfft2(d, s=(m, m), workers=-1)
    ky = (2 * np.pi * sfft.fftfreq(m, cell))[:, None]
    kx = (2 * np.pi * sfft.rfftfreq(m, cell))[None, :]
    k = np.hypot(kx, ky)
    crop = slice(halo, halo + SIZE)
    planes = []
    for z in heights:
        decay = spec * np.exp(-k * z)
        for kd in (kx, -ky):  # toward east; toward north (rows run south)
            planes.append(sfft.irfft2(1j * kd * decay, s=(m, m), workers=-1)[crop, crop])
    return planes


def shrink(a, side):
    f = a.shape[0] // side
    return a.reshape(side, f, side, f).mean(axis=(1, 3))


def relief(h, cell, halo):
    side = 2 * round(RELIEF_RADIUS_M / cell) + 1  # square of side 6 km, separable
    crop = slice(halo, halo + SIZE)
    return (maximum_filter(h, size=side) - minimum_filter(h, size=side))[crop, crop]


def encode_relief(r):
    r = np.asarray(r, np.float64)
    fine = np.round(r / RELIEF_FINE_M)
    coarse = (RELIEF_KNEE_M // RELIEF_FINE_M) + np.round((r - RELIEF_KNEE_M) / RELIEF_COARSE_M)
    return np.clip(np.where(r < RELIEF_KNEE_M, fine, coarse), 0, 254).astype(np.uint8)


def decode_relief(code):
    c = np.asarray(code, np.float64)
    knee = RELIEF_KNEE_M // RELIEF_FINE_M
    return np.where(c <= knee, c * RELIEF_FINE_M, RELIEF_KNEE_M + (c - knee) * RELIEF_COARSE_M)


IMAGES = ((0, 1), (2, 3), (4, 5, 6))  # plane indices per lossless WebP RGB image; a missing channel is 128


def encode_tile(z, x, y, pin, planes, relief_m):
    """64-byte header, then three lossless WebP RGB images (planes at PLANE_SIDES, stored as value + 128)."""
    coded = [np.clip(np.round(shrink(p, side) / W_STEP), -127, 127).astype(np.int16) + 128
             for p, side in zip(planes, PLANE_SIDES)]
    coded.append(encode_relief(shrink(relief_m, PLANE_SIDES[-1])))
    images = []
    for group in IMAGES:
        channels = [coded[i].astype(np.uint8) for i in group]
        channels += [np.full_like(channels[0], 128)] * (3 - len(channels))
        buf = io.BytesIO()
        Image.fromarray(np.stack(channels, -1), "RGB").save(buf, "WEBP", lossless=True, quality=50, method=4, exact=True)
        images.append(buf.getvalue())
    header = HEADER.pack(MAGIC, FORMAT, METHOD, bytes.fromhex(pin[:8]), z, x, y, PLANES, round(W_STEP * 10000),
                         RELIEF_FINE_M, RELIEF_KNEE_M, RELIEF_COARSE_M) + struct.pack("<3I", *map(len, images))
    return header.ljust(HEADER_BYTES, b"\0") + b"".join(images)


def decode_tile(data, full=False):
    """Header fields, planes and relief in metres; `full` upsamples every plane to SIZE² (nearest) as one array."""
    magic, fmt, method, pin, z, x, y, count, step, fine, knee, coarse = HEADER.unpack_from(data)
    if magic != MAGIC or fmt != FORMAT or count != PLANES:
        raise ValueError("Not a ridge tile")
    lengths, at, coded = struct.unpack_from("<3I", data, HEADER.size), HEADER_BYTES, [None] * PLANES
    for group, length in zip(IMAGES, lengths):
        rgb = np.asarray(Image.open(io.BytesIO(data[at:at + length])).convert("RGB"))
        for channel, i in enumerate(group):
            coded[i] = rgb[..., channel]
        at += length
    w = [(c.astype(np.float32) - 128) * (step / 10000) for c in coded[:-1]]
    relief_m = decode_relief(coded[-1])
    if full:
        w, relief_m = np.stack([_upsample(p) for p in w]), _upsample(relief_m)
    return {"method": method.decode(), "pin": pin.hex(), "z": z, "x": x, "y": y, "planes": w, "relief": relief_m}


def _upsample(plane):
    f = SIZE // plane.shape[0]
    return np.repeat(np.repeat(plane, f, 0), f, 1)


def build_tile(fetch, z, x, y, pin):
    """One tile's bytes, or None when flat or outside the covered latitudes. Stats carry stage seconds."""
    cell, lat = cell_m(z, y)
    stats = {"z": z, "x": x, "y": y, "lat": round(lat, 3), "cell_m": round(cell, 2)}
    if abs(lat) > MAX_LAT:
        return None, {**stats, "state": "uncovered"}
    t0 = time.perf_counter()
    halo = halo_px(cell)
    h, gaps = window(fetch, z, x, y, halo)
    t1 = time.perf_counter()
    rel = relief(h, cell, halo)
    t2 = time.perf_counter()
    stats.update(gaps, halo_px=halo, max_relief_m=float(rel.max()), seconds={"read": t1 - t0, "relief": t2 - t1})
    if rel.max() < RELIEF_MIN_M:
        return None, {**stats, "state": "flat"}
    planes = response(h, cell, halo)
    t3 = time.perf_counter()
    data = encode_tile(z, x, y, pin, planes, rel)
    stats["seconds"].update(response=t3 - t2, encode=time.perf_counter() - t3)
    sat = sum(int((np.abs(p) >= 1.27).sum()) for p in planes) / (len(planes) * SIZE * SIZE)
    return data, {**stats, "state": "stored", "bytes": len(data), "saturated_share": sat}


def terrarium(data):
    rgb = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(np.float32)
    return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768


class Mapterhorn:
    """Range reads of Mapterhorn's planet.pmtiles, pinned to one ETag."""

    URL = "https://download.mapterhorn.com/planet.pmtiles"

    def __init__(self, etag=None):
        from pmtiles.reader import Reader
        self.etag = etag or self._head()
        self.pin = self.etag.strip('"').split("-")[0][:8]
        self.reader = Reader(self._get)
        self.header = self.reader.header()

    def _head(self):
        req = urllib.request.Request(self.URL, method="HEAD", headers={"User-Agent": "ridge-build/1"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.headers["ETag"]

    @lru_cache(maxsize=256)
    def _get(self, offset, length):
        req = urllib.request.Request(self.URL, headers={"Range": f"bytes={offset}-{offset + length - 1}",
                                                        "If-Match": self.etag, "User-Agent": "ridge-build/1"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code == 412:
                    raise RuntimeError(f"Terrain changed since pin {self.etag}") from e
                if attempt == 3:
                    raise
            except OSError:
                if attempt == 3:
                    raise
            time.sleep(2 ** attempt)

    @lru_cache(maxsize=64)
    def tile(self, z, x, y):
        data = self.reader.get(z, x, y)
        return None if data is None else terrarium(data)


def tile_of(lat, lon, z=ZOOM):
    n = 2 ** z
    return int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("command", choices=["tile"])
    p.add_argument("--lat", type=float, required=True)
    p.add_argument("--lon", type=float, required=True)
    p.add_argument("--etag")
    p.add_argument("--out", required=True)
    args = p.parse_args(argv)
    src = Mapterhorn(args.etag)
    x, y = tile_of(args.lat, args.lon)
    data, stats = build_tile(src.tile, ZOOM, x, y, src.pin)
    if data:
        with open(args.out, "wb") as f:
            f.write(data)
    json.dump({**stats, "etag": src.etag}, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
