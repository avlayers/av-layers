"""Build z11 Ridge shards from the pinned production z10 stored mask. See README.md."""

import argparse
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import resource
import sys
import time
import urllib.request
import zlib

import build
import detail
import ridge

BASE = "ridge-v2-fa356a37-20261219T0000Z"
BASE_SHA256 = "8f6c54fb270778e009d5cb17d24327aa5654175a9d7f30dee5581b7026f1f418"
PREFIX = f"{detail.METHOD.decode()}-{detail.PIN}-"
SIDE = 1 << detail.ZOOM
MAX_BYTES = 1 << 20
SHARDS = {"fixtures": 1, "global": 48}
SITES = build.FIXTURES + ((38.8706, -78.45), (-12.55, -55.72), (35.964, -75.633), (-45.03, 168.66), (69.65, 18.96))


def _check_id(name):
    if not re.fullmatch(PREFIX + r"[0-9]{8}T[0-9]{6}Z", name):
        raise ValueError(f"Invalid detail build id: {name}")
    datetime.strptime(name[len(PREFIX):], "%Y%m%dT%H%M%SZ")


def _fetch(env, name):
    url = f"https://windy-av-api-{env}.jdorrance.workers.dev/v1/terrain/ridge/{name}/manifest"
    request = urllib.request.Request(url, headers={"User-Agent": "ridge-build/1"})
    with urllib.request.urlopen(request, timeout=60) as response:
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError(f"Oversized Ridge manifest: {name}")
    return data


def _blocks(mask, scope):
    """Keep a strip's halo rows in the worker's cache, narrowing the strip as the halo grows."""
    def stored(x, y):
        return mask[(y * build.N10 + x) >> 3] & (1 << (x & 7))

    if scope == "fixtures":
        seen = set()
        for lat, lon in SITES:
            x, y = ridge.tile_of(lat, lon)
            block = [(i, j) for j in range(y - 1, y + 2) for i in range(x - 1, x + 2)
                     if stored(i, j) and (i, j) not in seen]
            if block:
                seen.update(block)
                yield block
        return

    strips = {}
    for y in range(build.N10):
        width = 6 if abs(ridge.cell_m(ridge.ZOOM, y)[1]) > 55 else 12
        for x in range(build.N10):
            if stored(x, y):
                strips.setdefault((width, x // width, y // 16), []).append((x, y))
    yield from strips.values()


def _cost(block):
    cell, _ = ridge.cell_m(ridge.ZOOM, block[len(block) // 2][1])
    return len(block) * (ridge.SIZE + ridge.halo_px(cell / 2)) ** 2


def _plan(inv):
    _check_id(inv["build"])
    data = bytes.fromhex(inv["manifest"])
    if (inv["etag"] != detail.ETAG or inv["base"] != BASE or sha256(data).hexdigest() != BASE_SHA256
            or inv["shards"] != SHARDS[inv["scope"]]):
        raise ValueError("Wrong Ridge inventory")
    mask = build.read_manifest(data)["stored"]
    return sorted(_blocks(mask, inv["scope"]), key=_cost, reverse=True)


def _children(x, y):
    return {(2 * x + i, 2 * y + j) for j in range(2) for i in range(2)}


def _set(mask, x, y):
    mask[(y * SIDE + x) >> 3] |= 1 << (x & 7)


def _header(built, stored):
    return build.MANIFEST.pack(build.MANIFEST_MAGIC, 1, detail.METHOD, bytes.fromhex(detail.PIN),
                               detail.ZOOM, SIDE, built, stored).ljust(32, b"\0")


def _check_fixture(name, mask):
    _check_id(name)
    data = _fetch("staging", name)
    expected = bytearray(SIDE * SIDE // 8)
    for block in _blocks(mask, "fixtures"):
        for parent in block:
            for child in _children(*parent):
                _set(expected, *child)
    stream = zlib.decompressobj(-15)
    raw = stream.decompress(data[32:], 2 * len(expected) + 1)
    if not stream.eof or stream.unused_data or len(raw) != 2 * len(expected) or raw[:len(expected)] != expected:
        raise ValueError("Wrong staged Ridge fixture coverage")
    built, stored = int.from_bytes(expected), int.from_bytes(raw[len(expected):])
    if not stored or stored & ~built or data[:32] != _header(built.bit_count(), stored.bit_count()):
        raise ValueError("Wrong staged Ridge fixture manifest")


def inventory(args):
    parent = _fetch("production", BASE)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    inv = {"build": PREFIX + stamp, "scope": args.scope, "shards": SHARDS[args.scope], "etag": detail.ETAG,
           "base": BASE, "manifest": parent.hex()}
    blocks = _plan(inv)
    if args.scope == "global":
        _check_fixture(args.approved_fixture, build.read_manifest(parent)["stored"])
    detail.source(1)  # verify the archive still accepts If-Match before provisioning the workers
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(inv))
    print(json.dumps({"build": inv["build"], "parents": sum(map(len, blocks)), "shards": inv["shards"]}))


def _start():
    global _src
    ridge.WORKERS = 1
    _src = detail.source(384)


def _rss():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (1 if sys.platform == "darwin" else 1024)


def _build_block(block, out):
    start = time.perf_counter()
    stored, omitted = [], []
    for parent in block:
        children = detail.build_children(_src, *parent)
        expected = _children(*parent)
        if not children.keys() <= expected:
            raise ValueError(f"Unexpected children at {parent}")
        omitted.extend(sorted(expected - children.keys()))
        for (x, y), data in children.items():
            path = out / str(detail.ZOOM) / str(x) / f"{y}.ridge"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            stored.append((x, y, len(data), sha256(data).hexdigest()))
    metrics = {"max_rss_bytes": _rss(), "input_bytes": _src.input_bytes, "ranges": _src.ranges,
               "cpu_seconds": round(time.process_time(), 2)}
    print(json.dumps({"first": block[0], "parents": len(block), "stored": len(stored), "pid": os.getpid(),
                      "seconds": round(time.perf_counter() - start, 2), **metrics}), flush=True)
    return stored, omitted, os.getpid(), metrics


def _processes(limit, memory):
    # A full-cache 70° window peaked at 2.33 GB. Leave 1 GiB for the host and coordinator.
    slots = (memory - (1 << 30)) // (3 << 30)
    if slots < 1:
        raise RuntimeError("Insufficient memory for Ridge detail")
    return min(limit, slots)


def shard(args):
    inv = json.loads(args.inventory.read_bytes())
    if args.shards != inv["shards"] or not 0 <= args.shard < args.shards:
        raise ValueError("Unexpected Ridge shard")
    blocks = _plan(inv)[args.shard::args.shards]
    start = time.perf_counter()
    args.out.mkdir(parents=True)
    stored, omitted, workers = [], [], {}
    memory = os.sysconf("SC_PHYS_PAGES") * os.sysconf("SC_PAGE_SIZE")
    processes = _processes(args.processes, memory)
    pool = ProcessPoolExecutor(processes, initializer=_start)
    try:
        for files, missing, pid, metrics in pool.map(_build_block, blocks, [args.out] * len(blocks)):
            stored.extend(files)
            omitted.extend(missing)
            workers[pid] = metrics
    finally:
        pool.shutdown(cancel_futures=True)
    stats = {"build": inv["build"], "shard": args.shard, "shards": args.shards, "workers": workers,
             "seconds": round(time.perf_counter() - start, 2),
             "processes": processes, "host_bytes": memory,
             "rss_bound_bytes": _rss() + processes * max(w["max_rss_bytes"] for w in workers.values())}
    print(json.dumps(stats))
    (args.out / f"shard-{args.shard}.json").write_text(json.dumps({**stats, "stored": stored, "omitted": omitted}))


def _verified_shard(stats, inv, index, blocks):
    raw = (stats / f"shard-{index}.json").read_bytes()
    result = json.loads(raw)
    receipt = json.loads((stats / f"receipt-{index}.json").read_bytes())
    for record in (result, receipt):
        if (record["build"], record["shard"], record["shards"]) != (inv["build"], index, inv["shards"]):
            raise ValueError(f"Wrong build or shard {index}")
    expected = {xy for block in blocks for parent in block for xy in _children(*parent)}

    def account(x, y):
        if type(x) is not int or type(y) is not int or (x, y) not in expected:
            raise ValueError(f"Duplicate or unexpected tile at {x}/{y}")
        expected.remove((x, y))

    files = result["stored"]
    for x, y, size, digest in files:
        if type(size) is not int or not ridge.HEADER_BYTES < size <= MAX_BYTES or not re.fullmatch("[a-f0-9]{64}", digest):
            raise ValueError(f"Bad tile metadata at {x}/{y}")
        account(x, y)
    for x, y in result["omitted"]:
        account(x, y)
    if expected:
        raise ValueError(f"Incomplete Ridge shard {index}")
    if (not receipt["bucket"] or receipt["sha256"] != sha256(raw).hexdigest() or receipt["objects"] != len(files)
            or receipt["bytes"] != sum(row[2] for row in files)):
        raise ValueError(f"Invalid upload receipt for shard {index}")
    return result, receipt


def manifest(args):
    inv = json.loads(args.inventory.read_bytes())
    blocks = _plan(inv)
    count = inv["shards"]
    for name in ("shard", "receipt"):
        if {p.name for p in args.stats.glob(f"{name}-*.json")} != {f"{name}-{i}.json" for i in range(count)}:
            raise ValueError(f"Unexpected {name} files")
    built, stored = bytearray(SIDE * SIDE // 8), bytearray(SIDE * SIDE // 8)
    buckets = set()
    total = {"objects": 0, "bytes": 0, "input_bytes": 0, "ranges": 0, "cpu_seconds": 0}
    slowest = rss = 0
    for i in range(count):
        result, receipt = _verified_shard(args.stats, inv, i, blocks[i::count])
        buckets.add(receipt["bucket"])
        for key in ("objects", "bytes"):
            total[key] += receipt[key]
        for key in ("input_bytes", "ranges", "cpu_seconds"):
            total[key] += sum(w[key] for w in result["workers"].values())
        slowest = max(slowest, result["seconds"])
        rss = max(rss, result["rss_bound_bytes"])
        for x, y, *_ in result["stored"]:
            _set(stored, x, y)
            _set(built, x, y)
        for x, y in result["omitted"]:
            _set(built, x, y)
    if len(buckets) != 1 or not total["objects"]:
        raise ValueError("Mixed buckets or empty release")
    candidates = 4 * sum(map(len, blocks))
    data = _header(candidates, total["objects"]) + zlib.compress(built + stored, 9, -15)
    summary = {"build": inv["build"], "bucket": buckets.pop(), "sha256": sha256(data).hexdigest(), **total,
               "omitted": candidates - total["objects"], "slowest_shard_seconds": slowest, "rss_bound_bytes": rss}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(data)
    args.out.with_suffix(".json").write_text(json.dumps(summary))
    print(json.dumps(summary))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    i = sub.add_parser("inventory")
    i.add_argument("--scope", choices=SHARDS, required=True)
    i.add_argument("--approved-fixture", default="")
    b = sub.add_parser("build")
    b.add_argument("--shard", type=int, required=True)
    b.add_argument("--shards", type=int, required=True)
    b.add_argument("--processes", type=int, choices=range(1, 5), default=4)
    m = sub.add_parser("manifest")
    m.add_argument("--stats", type=Path, required=True)
    for command in (b, m):
        command.add_argument("--inventory", type=Path, required=True)
    for command in (i, b, m):
        command.add_argument("--out", type=Path, required=True)
    args = p.parse_args(argv)
    {"inventory": inventory, "build": shard, "manifest": manifest}[args.command](args)


if __name__ == "__main__":
    main()
