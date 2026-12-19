"""Global ridge tile build: inventory, sharded build, manifest. Format and method: README.md.

    python build.py inventory --scope global --out inventory.json [--etag ETAG]
    python build.py build --inventory inventory.json --shard 0 --shards 16 --out tiles/ [--processes 4]
    python build.py manifest --inventory inventory.json --stats tiles/ --out tiles/manifest.bin

The inventory pins the terrain ETag once; every shard reads with it, so a Mapterhorn republish mid-run stops the shards
(412) and the run restarts from a new inventory. Work is split into z6 blocks (16 × 16 z10 tiles), each built whole by
one process so its terrain cache holds the block's halo rows.
"""

import argparse
import concurrent.futures
import json
import math
import os
import re
import struct
import sys
import time
import zlib
from datetime import datetime, timezone

import ridge

BLOCK_Z = 6
PER_BLOCK = 2 ** (ridge.ZOOM - BLOCK_Z)
N10 = 2 ** ridge.ZOOM
MANIFEST = struct.Struct("<4sB8s4sBHII")  # magic, format, method, pin, zoom, side, built count, stored count
MANIFEST_MAGIC = b"AVRM"
TILE_CACHE = 512  # decoded terrain tiles per process: a block's rows plus halo reach, about 0.5 GB
# Fixture sites for a staging build: the step 1 fixtures and Perdigão, one z6 block each.
FIXTURES = ((38.75, -78.60), (45.81, 6.25), (51.86, -0.54), (32.89, -117.25), (44.59, -1.21), (39.71, -7.74))


def covered(y):
    return abs(ridge.cell_m(ridge.ZOOM, y)[1]) <= ridge.MAX_LAT


def land_blocks(src):
    """z6 blocks holding any land z10 tile within the covered latitudes, from the z5 overview (sea reads 0 m)."""
    blocks = set()
    for x5 in range(32):
        for y5 in range(32):
            tile = src.tile(5, x5, y5)
            if tile is None:
                continue
            cells = tile.reshape(32, 16, 32, 16)
            land = (cells.max(axis=(1, 3)) > 0.5) | (cells.min(axis=(1, 3)) < -0.5)
            for by, bx in zip(*land.nonzero()):
                x, y = x5 * 32 + int(bx), y5 * 32 + int(by)
                if covered(y):
                    blocks.add((x // PER_BLOCK, y // PER_BLOCK))
    return sorted(blocks)


def inventory(args):
    src = ridge.Mapterhorn(args.etag)
    if args.scope == "global":
        blocks = land_blocks(src)
    else:
        blocks = sorted({tuple(v // PER_BLOCK for v in ridge.tile_of(lat, lon)) for lat, lon in FIXTURES})
    if not re.fullmatch(r"[0-9a-f]{8}", src.pin):
        raise SystemExit(f"Terrain ETag {src.etag!r} gives pin {src.pin!r}, not 8 hex digits")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%MZ")
    out = {"etag": src.etag, "pin": src.pin, "build": f"{ridge.METHOD.decode()}-{src.pin}-{stamp}",
           "scope": args.scope, "block_zoom": BLOCK_Z, "blocks": [list(b) for b in blocks]}
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(out, f)
    tiles = sum(1 for b in blocks for _ in tiles_of(b))
    print(json.dumps({k: v for k, v in out.items() if k != "blocks"} | {"blocks": len(blocks), "tiles": tiles}))


def tiles_of(block):
    bx, by = block
    for y in range(by * PER_BLOCK, (by + 1) * PER_BLOCK):
        if covered(y):
            for x in range(bx * PER_BLOCK, (bx + 1) * PER_BLOCK):
                yield x, y


_src = None


def _start(etag):
    global _src
    ridge.WORKERS = 1  # one FFT thread per process
    _src = ridge.Mapterhorn(etag, tiles=TILE_CACHE)


def _build_block(block, out):
    stored, flat, seconds = [], 0, time.perf_counter()
    for x, y in tiles_of(block):
        data, stats = ridge.build_tile(_src.tile, ridge.ZOOM, x, y, _src.pin)
        if data is None:
            flat += stats["state"] == "flat"
            continue
        path = os.path.join(out, str(ridge.ZOOM), str(x))
        os.makedirs(path, exist_ok=True)
        with open(os.path.join(path, f"{y}.ridge"), "wb") as f:
            f.write(data)
        stored.append([x, y, len(data)])
    return {"block": list(block), "stored": stored, "flat": flat, "seconds": time.perf_counter() - seconds}


def build(args):
    with open(args.inventory) as f:
        inv = json.load(f)
    blocks = [tuple(b) for i, b in enumerate(inv["blocks"]) if i % args.shards == args.shard]
    os.makedirs(args.out, exist_ok=True)
    results = []
    pool = concurrent.futures.ProcessPoolExecutor(args.processes, initializer=_start, initargs=(inv["etag"],))
    try:
        for result in pool.map(_build_block, blocks, [args.out] * len(blocks)):
            results.append(result)
            print(json.dumps({"block": result["block"], "stored": len(result["stored"]),
                              "seconds": round(result["seconds"])}), flush=True)
    finally:
        pool.shutdown(cancel_futures=True)  # a failed block stops the shard without running the queue
    with open(os.path.join(args.out, f"shard-{args.shard}.json"), "w") as f:
        json.dump({"build": inv["build"], "shard": args.shard, "shards": args.shards, "blocks": results}, f)


def manifest(args):
    """Writes the manifest (README.md, "Manifest") after checking every inventory block appears in a shard summary."""
    with open(args.inventory) as f:
        inv = json.load(f)
    built, stored = bytearray(N10 * N10 // 8), bytearray(N10 * N10 // 8)
    n_built = n_stored = 0
    for block in inv["blocks"]:
        for x, y in tiles_of(tuple(block)):
            built[(y * N10 + x) >> 3] |= 1 << (x & 7)
            n_built += 1
    shards = sorted(f for f in os.listdir(args.stats) if f.startswith("shard-") and f.endswith(".json"))
    seen = set()
    for name in shards:
        with open(os.path.join(args.stats, name)) as f:
            shard = json.load(f)
        if shard["build"] != inv["build"]:
            raise SystemExit(f"{name} belongs to build {shard['build']}, not {inv['build']}")
        for result in shard["blocks"]:
            seen.add(tuple(result["block"]))
            for x, y, _ in result["stored"]:
                stored[(y * N10 + x) >> 3] |= 1 << (x & 7)
                n_stored += 1
    missing = {tuple(b) for b in inv["blocks"]} - seen
    if missing:
        raise SystemExit(f"{len(missing)} blocks were not built, e.g. {sorted(missing)[:3]}")
    header = MANIFEST.pack(MANIFEST_MAGIC, 1, ridge.METHOD, bytes.fromhex(inv["pin"]), ridge.ZOOM, N10, n_built,
                           n_stored).ljust(32, b"\0")
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "wb") as f:
        f.write(header + c.compress(bytes(built) + bytes(stored)) + c.flush())
    print(json.dumps({"build": inv["build"], "built": n_built, "stored": n_stored, "bytes": os.path.getsize(args.out)}))


def read_manifest(data):
    magic, fmt, method, pin, zoom, side, n_built, n_stored = MANIFEST.unpack_from(data)
    if magic != MANIFEST_MAGIC or fmt != 1:
        raise ValueError("Not a ridge manifest")
    raw = zlib.decompress(data[32:], -15)
    half = side * side // 8
    return {"method": method.decode(), "pin": pin.hex(), "zoom": zoom, "side": side, "built": raw[:half],
            "stored": raw[half:], "counts": (n_built, n_stored)}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = p.add_subparsers(dest="command", required=True)
    i = sub.add_parser("inventory")
    i.add_argument("--scope", choices=["global", "fixtures"], required=True)
    i.add_argument("--etag")
    i.add_argument("--out", required=True)
    b = sub.add_parser("build")
    b.add_argument("--inventory", required=True)
    b.add_argument("--shard", type=int, required=True)
    b.add_argument("--shards", type=int, required=True)
    b.add_argument("--processes", type=int, default=os.cpu_count())
    b.add_argument("--out", required=True)
    m = sub.add_parser("manifest")
    m.add_argument("--inventory", required=True)
    m.add_argument("--stats", required=True)
    m.add_argument("--out", required=True)
    args = p.parse_args(argv)
    {"inventory": inventory, "build": build, "manifest": manifest}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
