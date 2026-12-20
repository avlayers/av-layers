"""Compute four z11 Ridge response tiles from one padded z10 footprint."""

from functools import partial
import math

import numpy as np

import ridge
from ridge import SIZE

ZOOM = 11
METHOD = b"ridge-v3"
ETAG = '"fa356a37f6efbb757fe00d1767bddf01-2650"'
PIN = ETAG[1:9]


def source(tiles):
    return ridge.Mapterhorn(ETAG, tiles, decode=partial(ridge.terrarium, strict=True))


def _excluded(z, x, y):
    # Omit any source tile touching Japan and its outlying islands pending GSI reuse clearance.
    left, top = ridge.tile_of(47, 122, z)
    right, bottom = ridge.tile_of(20, 155, z)
    return left <= x <= right and top <= y <= bottom


def _zero_parent(fetch, x, y):
    """Only a wholly zero parent footprint can stand in for a missing halo tile."""
    for z in range(ZOOM - 1, 4, -1):
        scale = 1 << (ZOOM - z)
        px, py = x // scale, y // scale
        if _excluded(z, px, py):
            return False
        tile = fetch(z, px, py)
        if tile is not None:
            side = SIZE // scale
            i, j = x % scale * side, y % scale * side
            return not tile[j:j + side, i:i + side].any()
    return False


def _window(fetch, x, y, halo):
    """The z11 children of parent x/y and their halo. None leaves the parent at z10."""
    side = 2 * SIZE + 2 * halo
    reach = math.ceil(halo / SIZE)
    h = np.zeros((side, side), np.float32)
    n = 1 << ZOOM
    for dy in range(-reach, 2 + reach):
        for dx in range(-reach, 2 + reach):
            tx, ty = (2 * x + dx) % n, 2 * y + dy
            if not 0 <= ty < n or _excluded(ZOOM, tx, ty):
                return None
            tile = fetch(ZOOM, tx, ty)
            if tile is None:
                if (0 <= dx < 2 and 0 <= dy < 2) or not _zero_parent(fetch, tx, ty):
                    return None
                continue
            if tile.shape != (SIZE, SIZE) or not np.isfinite(tile).all():
                raise ValueError(f"Invalid terrain at {ZOOM}/{tx}/{ty}")
            row, col = halo + dy * SIZE, halo + dx * SIZE
            sy, sx = max(-row, 0), max(-col, 0)
            h[max(row, 0):row + SIZE, max(col, 0):col + SIZE] = tile[sy:side - row, sx:side - col]
    return h


def encode(x, y, planes):
    header = ridge.HEADER.pack(ridge.MAGIC, 3, METHOD, bytes.fromhex(PIN), ZOOM, x, y, 2,
                               round(ridge.W_STEP * 10000), 0, 0, 0, 0, 0).ljust(ridge.HEADER_BYTES, b"\0")
    coded = [np.clip(np.round(p / ridge.W_STEP), -127, 127).astype(np.int8) for p in planes]
    return ridge.compress(header, coded, level=7)


def build_children(src, x, y):
    """Response per east/north m/s at 50 m AGL. The parent still supplies relief and RIX."""
    cell, lat = ridge.cell_m(ZOOM - 1, y)
    if abs(lat) > ridge.MAX_LAT:
        return {}
    cell /= 2
    halo = ridge.halo_px(cell)
    h = _window(src.tile, x, y, halo)
    if h is None:
        return {}
    planes = ridge.response(h, cell, halo, single=True)
    return {(2 * x + i, 2 * y + j): encode(2 * x + i, 2 * y + j,
            [p[j * SIZE:(j + 1) * SIZE, i * SIZE:(i + 1) * SIZE] for p in planes])
            for j in range(2) if abs(ridge.cell_m(ZOOM, 2 * y + j)[1]) <= ridge.MAX_LAT for i in range(2)}
