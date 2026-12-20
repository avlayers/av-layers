"""Ridge response tiles: rising air per 1 m/s wind over terrain, built once per z10 tile.

Linear potential flow in displaced coordinates: w(k, z) = i (k·ê) ĥ(k) e^(−|k| z), z above the ground, for ê = a unit
wind blowing *toward* east and *toward* north. A client gets w = u·E + v·N from the wind's toward-vector (u, v); a met
direction of 270° has u = +speed. Method and format: docs/research/ridge-lift.md.
"""

import argparse
import http.client
import io
import json
import math
import struct
import sys
import time
import urllib.error
import urllib.request
import zlib
from functools import lru_cache

import numpy as np
from PIL import Image
from scipy import fft as sfft
from scipy.ndimage import convolve, gaussian_filter, maximum_filter, minimum_filter, zoom

METHOD = b"ridge-v2"
FORMAT = 2
MAGIC = b"AVRG"
SIZE = 512
ZOOM = 10
HEIGHTS_M = (50.0,)  # Perdigão could not confirm 150 or 300 m, so format 2 drops them
W_STEP = 0.01  # w/U per int8 step
RELIEF_RADIUS_M = 3000.0
RELIEF_MIN_M = 30.0
RELIEF_FINE_M, RELIEF_KNEE_M, RELIEF_COARSE_M = 2, 254, 16
HALO_M, TAPER_M = 40000.0, 4000.0
BACKGROUND_SIGMA_M = 12000.0  # removed Gaussian background: ridges 10 km wide keep 96% of their peak, 16 km 88%
BLOCK = 8  # background grid, aligned to the global pixel grid so every window agrees
# Steepness (area RIX): share of ground within RIX_RADIUS_M steeper than RIX_SLOPE, the wind-energy ruggedness index; the
# client scales lift by it (owner decision 7).
RIX_RADIUS_M, RIX_SLOPE = 3500.0, 0.3
PLANE_SIDES = (SIZE, SIZE, SIZE // 4, SIZE // 16)  # E50 N50 relief RIX
MAX_LAT = 70.0
EARTH_M = 2 * math.pi * 6378137.0
HEADER = struct.Struct("<4sB8s4sBHHBHHHHHH")  # 35 bytes, padded to 64
HEADER_BYTES = 64
PLANES = 4
WORKERS = -1  # FFT threads; report.py sets 1 to time one core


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
    return edge


def spectrum(h, cell, halo, single=False):
    """Spectrum of window h with the regional background removed and the edges tapered, and its wavenumbers."""
    size = h.shape[0]
    coarse = h.reshape(size // BLOCK, BLOCK, size // BLOCK, BLOCK).mean(axis=(1, 3))
    background = zoom(gaussian_filter(coarse, BACKGROUND_SIGMA_M / cell / BLOCK, mode="nearest"), BLOCK, order=1,
                      grid_mode=True, mode="nearest")
    edge = _taper(size, min(math.ceil(TAPER_M / cell), halo))
    if single:
        d = h - background
        d *= edge
        d *= edge[:, None]
    else:
        d = (h - background) * np.outer(edge, edge)
    del background
    m = sfft.next_fast_len(size, real=True)
    spec = sfft.rfft2(d, s=(m, m), workers=WORKERS)
    ky = (2 * np.pi * sfft.fftfreq(m, cell))[:, None]
    kx = (2 * np.pi * sfft.rfftfreq(m, cell))[None, :]
    if single:
        kx, ky = kx.astype(np.float32), ky.astype(np.float32)
    return spec, kx, -ky, m  # wavenumbers toward east and toward north (rows run south)


def response(h, cell, halo, heights=HEIGHTS_M, *, single=False):
    """Float w/U planes (E then N per height) inside the padded window h."""
    spec, ke, kn, m = spectrum(h, cell, halo, single)
    k = np.hypot(ke, kn)
    crop = slice(halo, len(h) - halo)
    planes = []
    for z in heights:
        decay = spec * np.exp(-k * z)
        for kd in (ke, kn):
            planes.append(sfft.irfft2(1j * kd * decay, s=(m, m), workers=WORKERS)[crop, crop].copy())
    return planes


def shrink(a, side):
    f = a.shape[0] // side
    return a.reshape(side, f, side, f).mean(axis=(1, 3))


def relief(h, cell, halo):
    side = 2 * round(RELIEF_RADIUS_M / cell) + 1  # square of side 6 km, separable
    crop = slice(halo, halo + SIZE)
    return (maximum_filter(h, size=side) - minimum_filter(h, size=side))[crop, crop]


def rix(h, cell, halo):
    """Area RIX over the tile: the steep share of ground within RIX_RADIUS_M, from slopes on the global BLOCK grid so
    neighbouring windows agree. Returns the share at SIZE / BLOCK per side."""
    gy, gx = np.gradient(h, cell)
    size = h.shape[0]
    steep = (np.hypot(gx, gy) > RIX_SLOPE).reshape(size // BLOCK, BLOCK, size // BLOCK, BLOCK).mean(axis=(1, 3))
    r = RIX_RADIUS_M / (cell * BLOCK)
    n = int(math.ceil(r))
    yy, xx = np.mgrid[-n:n + 1, -n:n + 1]
    disk = np.clip(r + 0.5 - np.hypot(yy, xx), 0, 1)  # soft edge: adjacent tile rows differ slightly in cell size
    share = convolve(steep, disk / disk.sum(), mode="nearest")
    crop = slice(halo // BLOCK, (halo + SIZE) // BLOCK)
    return share[crop, crop]


def encode_rix(share):
    return np.clip(np.round(np.asarray(share) * 255), 0, 255).astype(np.uint8)


def encode_relief(r):
    r = np.asarray(r, np.float64)
    fine = np.round(r / RELIEF_FINE_M)
    coarse = (RELIEF_KNEE_M // RELIEF_FINE_M) + np.round((r - RELIEF_KNEE_M) / RELIEF_COARSE_M)
    return np.clip(np.where(r < RELIEF_KNEE_M, fine, coarse), 0, 254).astype(np.uint8)


def decode_relief(code):
    c = np.asarray(code, np.float64)
    knee = RELIEF_KNEE_M // RELIEF_FINE_M
    return np.where(c <= knee, c * RELIEF_FINE_M, RELIEF_KNEE_M + (c - knee) * RELIEF_COARSE_M)


def _predict(c):
    """Residual of each int8 code from left + up − upper-left, wrapping mod 256 (`_unpredict` inverts it)."""
    a = np.pad(c.astype(np.int16), ((1, 0), (1, 0)))
    return (a[1:, 1:] - a[1:, :-1] - a[:-1, 1:] + a[:-1, :-1]).astype(np.int8)


def _unpredict(d):
    out = np.zeros((d.shape[0] + 1, d.shape[1] + 1), np.int64)
    for r in range(d.shape[0]):  # rows in order; within a row a prefix sum of residual + up − upper-left
        out[r + 1, 1:] = np.cumsum(d[r].astype(np.int64) + out[r, 1:] - out[r, :-1]) % 256
    return out[1:, 1:].astype(np.uint8).view(np.int8)


def encode_tile(z, x, y, pin, planes, relief_m, rix_share):
    """64-byte header, then one deflate-raw stream: E50 and N50 as int8 w/U steps, relief as its uint8 code and RIX as
    share × 255, each at PLANE_SIDES and gradient-predicted."""
    header = HEADER.pack(MAGIC, FORMAT, METHOD, bytes.fromhex(pin[:8]), z, x, y, PLANES, round(W_STEP * 10000),
                         RELIEF_FINE_M, RELIEF_KNEE_M, RELIEF_COARSE_M, round(RIX_RADIUS_M),
                         round(RIX_SLOPE * 1000)).ljust(HEADER_BYTES, b"\0")
    coded = [np.clip(np.round(shrink(p, side) / W_STEP), -127, 127).astype(np.int8)
             for p, side in zip(planes, PLANE_SIDES[:2])]
    coded.append(encode_relief(shrink(relief_m, PLANE_SIDES[2])).view(np.int8))
    coded.append(encode_rix(shrink(rix_share, PLANE_SIDES[3])).view(np.int8))
    return compress(header, coded)


def compress(header, coded, level=9):
    c = zlib.compressobj(level, zlib.DEFLATED, -15)
    return header + c.compress(b"".join(_predict(p).tobytes() for p in coded)) + c.flush()


def decode_tile(data, full=False):
    """Header fields, w/U planes, relief in metres and RIX share; `full` upsamples each to SIZE² (nearest)."""
    magic, fmt, method, pin, z, x, y, count, step, fine, knee, coarse, radius, slope = HEADER.unpack_from(data)
    if magic != MAGIC or fmt != FORMAT or count != PLANES:
        raise ValueError("Not a ridge tile")
    raw, at, coded = zlib.decompress(data[HEADER_BYTES:], -15), 0, []
    if len(raw) != sum(side * side for side in PLANE_SIDES):
        raise ValueError("Ridge tile planes are truncated")
    for side in PLANE_SIDES:
        coded.append(_unpredict(np.frombuffer(raw, np.int8, side * side, at).reshape(side, side)))
        at += side * side
    w = [c.astype(np.float32) * (step / 10000) for c in coded[:2]]
    relief_m = decode_relief(coded[2].view(np.uint8))
    share = coded[3].view(np.uint8).astype(np.float32) / 255
    if full:
        w, relief_m, share = np.stack([_upsample(p) for p in w]), _upsample(relief_m), _upsample(share)
    return {"method": method.decode(), "pin": pin.hex(), "z": z, "x": x, "y": y, "planes": w, "relief": relief_m,
            "rix": share, "rix_radius_m": radius, "rix_slope": slope / 1000}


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
    steep = rix(h, cell, halo)
    t3 = time.perf_counter()
    data = encode_tile(z, x, y, pin, planes, rel, steep)
    stats["seconds"].update(response=t3 - t2, encode=time.perf_counter() - t3)
    sat = sum(int((np.abs(p) >= 1.27).sum()) for p in planes) / (len(planes) * SIZE * SIZE)
    return data, {**stats, "state": "stored", "bytes": len(data), "saturated_share": sat, "max_rix": float(steep.max())}


def terrarium(data, *, strict=False):
    image = Image.open(io.BytesIO(data))
    if strict and (image.size != (SIZE, SIZE) or image.mode not in ("RGB", "RGBA") or
                   "transparency" in image.info or ("A" in image.getbands() and image.getchannel("A").getextrema()[0] != 255)):
        raise ValueError("Invalid or transparent terrain image")
    rgb = np.asarray(image.convert("RGB")).astype(np.float32)
    return rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768


class Mapterhorn:
    """Range reads of Mapterhorn's planet.pmtiles, pinned to one ETag."""

    URL = "https://download.mapterhorn.com/planet.pmtiles"

    def __init__(self, etag=None, tiles=64, decode=terrarium):
        from pmtiles.reader import Reader
        self.input_bytes = self.ranges = 0
        self.decode = decode
        self.etag = etag or self._head()
        self.pin = self.etag.strip('"').split("-")[0][:8]
        self._get = lru_cache(maxsize=256)(self._range)
        self.tile = lru_cache(maxsize=tiles)(self._tile)  # decoded tiles, about 1 MB each
        self.reader = Reader(self._get)
        self.header = self.reader.header()

    def _head(self):
        req = urllib.request.Request(self.URL, method="HEAD", headers={"User-Agent": "ridge-build/1"})
        with urllib.request.urlopen(req, timeout=60) as r:
            etag = r.headers["ETag"]
        if not etag:
            raise RuntimeError("Terrain archive returned no ETag to pin")
        return etag

    def _range(self, offset, length):
        req = urllib.request.Request(self.URL, headers={"Range": f"bytes={offset}-{offset + length - 1}",
                                                        "If-Match": self.etag, "User-Agent": "ridge-build/1"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    body = r.read(length + 1) if r.status == 206 else None
                if body is None or len(body) != length:
                    raise RuntimeError(f"Terrain range read at {offset} returned no exact 206 body")
                self.input_bytes += len(body)
                self.ranges += 1
                return body
            except urllib.error.HTTPError as e:
                if e.code == 412:
                    raise RuntimeError(f"Terrain changed since pin {self.etag}") from e
                if e.code < 500 or attempt == 3:
                    raise
            except (OSError, http.client.HTTPException):  # resets, timeouts, truncated reads
                if attempt == 3:
                    raise
            time.sleep(2 ** attempt)

    def _tile(self, z, x, y):
        data = self.reader.get(z, x, y)
        return None if data is None else self.decode(data)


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
