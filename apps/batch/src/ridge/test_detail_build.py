"""Exercise the detail release through inventory, shard files, upload receipts and manifest."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zlib

import build
import detail
import detail_build as publisher
import ridge


def parent_manifest():
    plane = bytearray(build.N10 ** 2 // 8)
    for x, y in [(288, 392), (565, 232), (0, 500)]:
        plane[(y * build.N10 + x) >> 3] |= 1 << (x & 7)
    header = build.MANIFEST.pack(b"AVRM", 1, ridge.METHOD, bytes.fromhex(detail.PIN), 10, build.N10, 3, 3)
    return header.ljust(32, b"\0") + zlib.compress(plane * 2, 9, -15)


class PublisherTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("builtins.print"))
        self.path = Path(self.enterContext(TemporaryDirectory()))
        self.inventory = self.path / "inventory.json"
        self.out = self.path / "manifest.bin"
        data = parent_manifest()
        self.enterContext(patch.object(publisher, "BASE_SHA256", sha256(data).hexdigest()))
        self.fetch = self.enterContext(patch.object(publisher, "_fetch", return_value=data))
        source = SimpleNamespace(input_bytes=30, ranges=1)
        self.source = self.enterContext(patch.object(detail, "source", return_value=source))
        self.enterContext(patch.dict(publisher.SHARDS, fixtures=2))
        publisher.main(["inventory", "--scope", "fixtures", "--out", str(self.inventory)])
        self.inv = json.loads(self.inventory.read_bytes())

    def _build(self):
        tile = Path(__file__).with_name("detail.ridge").read_bytes()

        def children(src, x, y):
            return {(576, 784): tile} if (x, y) == (288, 392) else {}

        self.enterContext(patch.object(publisher, "ProcessPoolExecutor", ThreadPoolExecutor))
        with patch.object(detail, "build_children", children):
            for i in range(2):
                directory = self.path / str(i)
                publisher.main(["build", "--inventory", str(self.inventory), "--out", str(directory),
                                "--shard", str(i), "--shards", "2", "--processes", "1"])
                raw = (directory / f"shard-{i}.json").read_bytes()
                files = json.loads(raw)["stored"]
                for x, y, size, digest in files:
                    body = (directory / "11" / str(x) / f"{y}.ridge").read_bytes()
                    self.assertEqual((len(body), sha256(body).hexdigest()), (size, digest))
                (self.path / f"shard-{i}.json").write_bytes(raw)
                receipt = {"build": self.inv["build"], "shard": i, "shards": 2, "bucket": "staging",
                           "objects": len(files), "bytes": sum(row[2] for row in files),
                           "sha256": sha256(raw).hexdigest()}
                (self.path / f"receipt-{i}.json").write_text(json.dumps(receipt))

    def _publish(self):
        publisher.main(["manifest", "--inventory", str(self.inventory), "--stats", str(self.path),
                        "--out", str(self.out)])

    def test_high_latitude_memory_per_worker(self):
        for gib, slots in ((4, 1), (8, 2), (16, 4), (32, 4)):
            self.assertEqual(publisher._processes(4, gib << 30), slots)
        self.assertEqual(publisher._processes(1, 16 << 30), 1)
        with self.assertRaises(RuntimeError):
            publisher._processes(4, 3 << 30)

    def test_exact_pins_and_scope(self):
        self.fetch.assert_called_once_with("production", publisher.BASE)
        self.source.assert_called_once_with(1)
        self.assertEqual(publisher._plan(self.inv), [[(565, 232)], [(288, 392)]])
        global_inv = {**self.inv, "scope": "global", "shards": publisher.SHARDS["global"]}
        self.assertEqual(sum(publisher._plan(global_inv), []), [(565, 232), (288, 392), (0, 500)])
        for change in ({"manifest": "00"}, {"base": "v2"}, {"etag": detail.ETAG[:-2] + '1"'},
                       {"build": publisher.BASE}, {"build": publisher.PREFIX + "20261220T250000Z"}, {"shards": 1}):
            with self.subTest(change), self.assertRaises(ValueError):
                publisher._plan(self.inv | change)

    def test_omissions_and_uploaded_children(self):
        self._build()
        self._publish()
        data = self.out.read_bytes()
        manifest = build.read_manifest(data)
        self.assertEqual((manifest["method"], manifest["pin"], manifest["zoom"], manifest["side"], manifest["counts"]),
                         ("ridge-v3", detail.PIN, 11, 2048, (8, 1)))
        for plane, expected in [("built", 3), ("stored", 1)]:
            self.assertEqual(manifest[plane][(784 * 2048 + 576) >> 3], expected)
        meta = json.loads(self.out.with_suffix(".json").read_text())
        self.assertEqual((meta["build"], meta["bucket"], meta["sha256"], meta["objects"], meta["input_bytes"]),
                         (self.inv["build"], "staging", sha256(data).hexdigest(), 1, 60))

    def test_global_inventory_requires_a_staged_fixture(self):
        self._build()
        self._publish()
        data = self.out.read_bytes()
        target = self.path / "global.json"
        args = ["inventory", "--scope", "global", "--out", str(target)]
        with self.assertRaises(ValueError):
            publisher.main(args)
        self.assertFalse(target.exists())
        self.fetch.side_effect = [parent_manifest(), data]
        publisher.main([*args, "--approved-fixture", self.inv["build"]])
        self.assertEqual(json.loads(target.read_bytes())["shards"], publisher.SHARDS["global"])
        self.fetch.assert_called_with("staging", self.inv["build"])
        mask = build.read_manifest(parent_manifest())["stored"]
        self.fetch.side_effect = None
        for wrong in (data + b"x", data[:-1], parent_manifest(), data.replace(b"ridge-v3", b"ridge-v2")):
            self.fetch.return_value = wrong
            with self.assertRaises(ValueError):
                publisher._check_fixture(self.inv["build"], mask)

    def test_interrupted_mixed_or_modified_uploads_fail_closed(self):
        self._build()
        target = self.path / "receipt-1.json"
        receipt = json.loads(target.read_bytes())
        target.unlink()
        with self.assertRaises(ValueError):
            self._publish()
        for change in ({"bytes": 0}, {"objects": 0}, {"sha256": "0" * 64}, {"build": publisher.BASE},
                       {"bucket": "production"}, {"shards": 1}, {"shard": 0}):
            target.write_text(json.dumps(receipt | change))
            with self.subTest(change), self.assertRaises(ValueError):
                self._publish()
        target.write_text(json.dumps(receipt))
        (self.path / "shard-2.json").write_text("{}")
        with self.assertRaises(ValueError):
            self._publish()
        self.assertFalse(self.out.exists())

    def test_even_matching_receipts_need_every_expected_child_exactly_once(self):
        self._build()
        path = self.path / "shard-1.json"
        result = json.loads(path.read_bytes())
        receipt = self.path / "receipt-1.json"
        for omitted in ([], [[577, 784]] * 3, [[576, 784]], [[0, 0]], [[1130, 464]]):
            path.write_text(json.dumps(result | {"omitted": omitted}))
            updated = json.loads(receipt.read_bytes()) | {"sha256": sha256(path.read_bytes()).hexdigest()}
            receipt.write_text(json.dumps(updated))
            with self.subTest(omitted), self.assertRaises(ValueError):
                self._publish()


if __name__ == "__main__":
    unittest.main()
