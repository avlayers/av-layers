# Hosting the saved basemap

Trial a versioned XYZ endpoint on R2 before moving saved areas off the
[public service](https://openfreemap.org/tos/). Keep the current reader.
Approve a switch only after a throttled phone saves a complete area, survives
a failed refresh and restarts offline. [#623](https://github.com/avlayers/av-layers/issues/623)
owns the refresh decision.

## What a pilot downloads

Two 60 km squares, from the pack planner of v1 on 21 Dec 2026. Counts include
z0–13. Estimates use 3,700 stored bytes per vector tile plus 18 glyph ranges and
four sprite files shared across packs (970 kB). Terrain, launches, airspace,
forecasts and response headers are separate.

| Centre, degrees | Vector tiles | At z13 | Estimated vectors | With cold fonts and sprites |
|---|---:|---:|---:|---:|
| Alps 45.95, 7.05 | 506 | 342 | 1.87 MB | 2.84 MB |
| Queenstown −45.03, 168.66 | 481 | 324 | 1.78 MB | 2.75 MB |

The [weekly archive](https://btrfs.openfreemap.com/areas/planet/20261220_080001_pt/tiles.pmtiles)
has 88,134,557,153 bytes, 16 vector layers and zooms 0–14. Two centre tiles
illustrate local variation. Their sizes cannot establish a pack byte limit.

| XYZ | Gzip → decoded bytes | Cold ranges, ms | Same tile with directories held | Local replay cold / warm, ms |
|---|---:|---:|---:|---:|
| 13/4256/2916 | 8,177 → 11,165 | 3, 880 | 1, 222 ms | 2.87 / 0.38 |
| 13/7933/5246 | 21,080 → 29,894 | 3, 614 | 1, 219 ms | 3.71 / 1.00 |

One HTTP trial per state on 21 Dec 2026 hit the archive host. The first read
fetched the root, one leaf and the tile. The repeat fetched only the tile.
Local medians cover 25 in-memory decodes on Node 22.23.4 including directory
work. Measure Worker CPU, edge hit rate and p95 on a canary before budgeting
production. A tile held by the service worker needs zero upstream reads.

## Monthly cost

[Standard R2](https://developers.cloudflare.com/r2/pricing/) at $0.015/GB-month
costs $1.32 for one full planet and $2.64 for two. At $0.0185 the pair costs
$3.26 and one costs $1.63. The new rate starts 1 Jan 2027 for new subscriptions
and 15 March for existing ones. Figures precede allowances and billing rounding.
Retaining the previous version through a third upload adds one daily peak per
update. Four such days in 30 add 11.75 GB-month ($0.18 today, $0.22 later).

- Four full updates transfer 352.54 GB into R2. With 64 MiB parts, 1,314 parts
  plus create and complete per upload cost about $0.024 at $4.50 per million
  Class A operations. R2 egress is free. Budget the update runner and its
  outbound transfer separately once a host is chosen.
- At one million uncached XYZ requests, one to three Class B reads each cost
  $0.36–1.08. [Workers](https://developers.cloudflare.com/workers/platform/pricing/)
  adds $0.30 for the requests and $0.10 at an assumed 5 CPU ms each beyond
  included usage. At the new rate, two copies, four overlap days, writes and
  this traffic total roughly $4.26–4.98 before runner, fonts and sprites.
  Check the existing plan and actual usage before adding spend.
- The [Linux host](https://github.com/hyperknot/openfreemap/blob/main/docs/self_hosting.md)
  needs 400 GB with automatic updates and two versions of about 170 GB.
  Price the machine, disk, backups and delivery before choosing it. It keeps
  tile serving local but adds host patching and failover.

## Publish and recover

1. Keep TileJSON and XYZ on a dedicated origin with CORS. Serve vector PBFs with
   matching content encoding, OpenMapTiles layers, licensed glyphs and both
   sprite densities. Retain OpenStreetMap, OpenMapTiles, OpenFreeMap and font
   credits. Confirm redistribution rights and operating budget with the owner
   before hosting.
2. Stage an immutable version, verify metadata and representative tile, glyph
   and sprite responses, then switch TileJSON. Serve the previous version
   until refresh and rollback tests pass. Repoint TileJSON on failure.
3. Today's key strips the dated planet path. Use a prefix such as `/v/20261220/`
   outside that pattern. The downloader writes tiles ahead of TileJSON. Keep old
   keys reachable until every saved area sharing that pointer has a complete
   replacement. On an upgraded offline install, fall back from the new TileJSON
   key to the stored old-origin document and its original tile URLs. Budget
   space for both versions during migration.
4. Interrupt midway, force a missing tile and restart offline. The worker should
   reopen the old TileJSON, map, labels and prior forecast from storage. Current
   optional vector 404s can mean open sea. Require a proven empty tile or abort
   the refresh. Prune orphaned keys only after the new version opens offline.
   Confirm that a second area still opens when the first is deleted.
