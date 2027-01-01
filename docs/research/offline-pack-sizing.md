# Offline pack sizing and model selection

Live production measurements of offline pack wire bytes, `deflate-raw` IndexedDB
bytes, Cache Storage route-pack bytes, point forecast JSON bytes, XC Reach
tiles, and z8 launch tiles across four regions, backing
[#1663](https://github.com/avlayers/av-layers/issues/1663),
[#1692](https://github.com/avlayers/av-layers/issues/1692),
[#1693](https://github.com/avlayers/av-layers/issues/1693), and
[#1694](https://github.com/avlayers/av-layers/issues/1694).

Reproduce any scenario with `pnpm pack:size`:

```sh
pnpm pack:size --center 46.65,8.0 --side-km 60 --launch-detail --pack-models --concurrency 2
```

The [pack planner](../../packages/client/src/client-pack-plan.ts) selects models
and batches map requests for both the measurement and the app. The route
report counts every day. Its capped and omitted columns reproduce the former
240-pack limit. The [live planner](../../packages/packs/src/route.ts)
limits both pack count and compressed bytes. It skips past days and can drop
a short overnight interval to fit the next flying day. Compare the
ordered block and day pairs for an uncapped run at its first hour, including
an area across the antimeridian.

## Production builds · 28 December 2026 UTC

Measured against `https://windy-av-api-production.jdorrance.workers.dev` with
`pnpm pack:size` (`--frames 5 --route-samples 4 --point-frames 6 --concurrency 2`).
60 km packs include a ±0.06° native wind detail box (`--launch-detail`); 150 km
corridor packs exclude native wind detail. All totals reflect full-run horizons
(`renderedFrames` for map tiles and route packs, all `manifest.frames` for
`/profile`).

| Model | Build ID | Cycle (UTC) | Nominal dx | Map / all frames | Vertical levels |
| --- | --- | --- | ---: | ---: | ---: |
| `icon-ch1` | `20261228T140157Z-894891f0-82f9-45be-9558-34573ffec3e0` | `2026-12-28T12Z` | 1.1 km | 33 / 33 | 37 |
| `icon-ch2` | `20261228T145730Z-4ce57c12-0f49-4837-9995-4afcb8173b13` | `2026-12-28T12Z` | 2.2 km | 72 / 88 | 37 |
| `icon-eu` | `20261228T154204Z-fce10958-158a-4f19-bc86-dd1dafbd7b52` | `2026-12-28T12Z` | 7.0 km | 72 / 72 | 30 |
| `gfs` | `20261228T163150Z-b86f912a-6919-4532-8bc7-ab39b15d6a76` | `2026-12-28T12Z` | 27.8 km | 72 / 104 | 21 |
| `wrf-va-1km` | `20261228T121754Z-c1657826-d545-4a73-a9ec-a2ddedf4ad30` | `2026-12-28T12Z` | 1.0 km | 72 / 72 | 40 |
| `hrdps` | `20261228T153711Z-814a2887-fa51-4199-b9a7-3268c6264937` | `2026-12-28T12Z` | 2.5 km | 48 / 48 | 18 |
| `rrfs` | `20261228T155142Z-7ba47bf4-f97e-4786-906e-a2827883cba2` | `2026-12-28T12Z` | 3.0 km | 84 / 84 | 25 |
| `wrf-nz-alps-1p5km` | `20261228T140002Z-6cc42f9b-ab92-492a-8f61-7043e26d9803` | `2026-12-28T12Z` | 1.5 km | 72 / 72 | 40 |
| `icon` | `20261228T151900Z-606c26c1-8a07-4252-9e03-5e16720255e5` | `2026-12-28T12Z` | 13.9 km | 72 / 72 | 30 |
| `av-wrf` | `20261227T224239Z-c8c6d738-6efd-4ab0-a93f-9326be35c92f` | `2026-12-28T00Z` | 3.0 km | 72 / 72 | 40 |

Test centres: Alps (Interlaken `46.65, 8.00`), Northern Virginia (Woodstock
`38.88, -78.48`), Southern Alps NZ (Wanaka `-44.63, 168.90`), and Caucasus
(Gudauri `42.48, 44.48`).

## Regional pack totals

Actual stored bytes sum per-chunk `deflate-raw` map tiles (IndexedDB), uncapped
uncompressed route packs (Cache Storage), and one centre point forecast
(uncompressed JSON in IndexedDB). Estimates are those before
[#1717](https://github.com/avlayers/av-layers/pull/1717) (`STORED_RATIO = 0.3`,
`POINT_FRAME_BYTES = 5_600`, `MAX_ROUTE_PACKS = 240`). XC and z8 launch tiles
are listed separately as prospective additions.

| Pack | Models | Tile wire MB | Tile IDB MB | Route raw MB | Route `deflate` MB | Point MB | Actual MB | Est. MB | Est. delta | XC MB | Launch MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Alps 60 km | `icon-ch1, icon-ch2, icon-eu, gfs` | 154.0 | 153.7 | 52.9 | 13.8 | 2.26 | 208.9 | 201.2 | −3.7% | 0.44 | 1.67 |
| Alps 150 km | `icon-ch1, icon-ch2, icon-eu, gfs` | 203.4 | 203.4 | 213.1 | 56.4 | 2.26 | 418.7 | 339.2 | −19.0% | 0.44 | 6.61 |
| NOVA 60 km | `wrf-va-1km, hrdps, rrfs, gfs` | 140.8 | 140.4 | 45.4 | 12.5 | 2.20 | 188.0 | 176.9 | −5.9% | 2.02 | 0.07 |
| NOVA 150 km | `wrf-va-1km, hrdps, rrfs, gfs` | 154.4 | 153.3 | 193.6 | 52.7 | 2.20 | 349.1 | 326.0 | −6.6% | 2.02 | 0.07 |
| NZ 60 km | `wrf-nz-alps-1p5km, icon, gfs` | 96.8 | 97.1 | 29.6 | 10.4 | 1.88 | 128.5 | 126.3 | −1.7% | 0.45 | 0.26 |
| NZ 150 km | `wrf-nz-alps-1p5km, icon, gfs` | 87.5 | 87.6 | 126.4 | 41.2 | 1.88 | 215.9 | 202.7 | −6.1% | 0.45 | 0.30 |
| Caucasus 60 km | `av-wrf, icon-eu, gfs` | 85.6 | 86.0 | 16.4 | 5.0 | 1.81 | 104.2 | 135.8 | +30.3% | 0.38 | 0.02 |
| Caucasus 150 km | `av-wrf, icon-eu, gfs` | 68.2 | 68.7 | 77.0 | 22.2 | 1.81 | 147.5 | 186.9 | +26.7% | 0.40 | 0.10 |

During a refresh, old and new builds coexist (`headroom = weather`), so Alps
150 km peaks at **837 MB** raw (or **524 MB** with compressed route packs)
before static basemap/terrain (~10–35 MB) and IndexedDB/WebKit SQLite WAL
overhead (unmeasured here; typically 1.3–2× on Safari/iOS).

## Map-data tiles and compression ratios

Per-chunk `zlib.deflateRawSync` matches `writeFrame`. Frame-pack
wire gzip bytes track `deflate-raw` IDB bytes within 1%.

### Per-model map-data breakdown

| Pack | Model | Raw MB | Wire MB | IDB `deflate` MB | Ratio | Est. (`0.3`) MB | Delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Alps 60 km | `icon-ch1` | 80.80 | 28.74 | 28.71 | 0.355 | 24.24 | −15.6% |
| Alps 60 km | `icon-ch2` | 110.37 | 42.13 | 41.98 | 0.380 | 33.11 | −21.1% |
| Alps 60 km | `icon-eu` | 205.26 | 60.49 | 60.37 | 0.294 | 61.58 | +2.0% |
| Alps 60 km | `gfs` | 93.75 | 22.63 | 22.66 | 0.242 | 28.12 | +24.1% |
| Alps 150 km | `icon-ch1` | 182.07 | 50.27 | 50.43 | 0.277 | 54.62 | +8.3% |
| Alps 150 km | `icon-ch2` | 253.92 | 78.18 | 78.08 | 0.308 | 76.18 | −2.4% |
| Alps 150 km | `icon-eu` | 207.91 | 55.88 | 55.78 | 0.268 | 62.37 | +11.8% |
| Alps 150 km | `gfs` | 96.88 | 19.06 | 19.11 | 0.197 | 29.06 | +52.1% |
| NOVA 60 km | `wrf-va-1km` | 148.20 | 58.44 | 58.35 | 0.394 | 44.46 | −23.8% |
| NOVA 60 km | `hrdps` | 73.53 | 24.55 | 24.49 | 0.333 | 22.06 | −9.9% |
| NOVA 60 km | `rrfs` | 118.49 | 39.56 | 39.26 | 0.331 | 35.55 | −9.5% |
| NOVA 60 km | `gfs` | 93.62 | 18.24 | 18.33 | 0.196 | 28.09 | +53.3% |
| NOVA 150 km | `wrf-va-1km` | 162.35 | 36.10 | 35.85 | 0.221 | 48.70 | +35.9% |
| NOVA 150 km | `hrdps` | 137.04 | 41.65 | 41.36 | 0.302 | 41.11 | −0.6% |
| NOVA 150 km | `rrfs` | 193.54 | 58.73 | 58.13 | 0.300 | 58.06 | −0.1% |
| NOVA 150 km | `gfs` | 103.51 | 17.88 | 17.94 | 0.173 | 31.05 | +73.1% |
| NZ 60 km | `wrf-nz-alps-1p5km` | 168.55 | 71.40 | 71.43 | 0.424 | 50.56 | −29.2% |
| NZ 60 km | `icon` | 52.57 | 14.42 | 14.53 | 0.276 | 15.77 | +8.6% |
| NZ 60 km | `gfs` | 97.30 | 10.95 | 11.09 | 0.114 | 29.19 | +163.3% |
| NZ 150 km | `wrf-nz-alps-1p5km` | 220.74 | 65.37 | 65.17 | 0.295 | 66.22 | +1.6% |
| NZ 150 km | `icon` | 62.82 | 14.62 | 14.74 | 0.235 | 18.84 | +27.9% |
| NZ 150 km | `gfs` | 91.87 | 7.50 | 7.69 | 0.084 | 27.56 | +258.5% |
| Caucasus 60 km | `av-wrf` | 52.31 | 14.38 | 14.25 | 0.272 | 15.69 | +10.2% |
| Caucasus 60 km | `icon-eu` | 170.02 | 34.31 | 34.43 | 0.203 | 51.01 | +48.1% |
| Caucasus 60 km | `gfs` | 171.13 | 36.94 | 37.32 | 0.218 | 51.34 | +37.6% |
| Caucasus 150 km | `av-wrf` | 74.47 | 10.93 | 10.94 | 0.147 | 22.34 | +104.2% |
| Caucasus 150 km | `icon-eu` | 155.42 | 24.80 | 24.96 | 0.161 | 46.63 | +86.8% |
| Caucasus 150 km | `gfs` | 160.87 | 32.43 | 32.82 | 0.204 | 48.26 | +47.0% |

### Compression ratio by chunk class

Aggregated across all eight scenarios, compression varies fourfold across chunk
classes. Launch packs with `--launch-detail` underestimate by up to 29.2% on
high-resolution models because native 3D `wind` chunks (18–40 levels) compress
far less than scalar fields.

| Chunk class | Raw MB | `deflate-raw` MB | Weighted ratio | Observed range |
| --- | ---: | ---: | ---: | ---: |
| `wind` (native detail) | 268.2 | 168.7 | 0.629 | 0.351–0.794 |
| `overview-*` (wind) | 765.3 | 343.0 | 0.448 | 0.113–0.589 |
| `fine` | 418.3 | 109.4 | 0.262 | 0.156–0.370 |
| `lift-*` | 175.8 | 39.7 | 0.226 | 0.070–0.409 |
| `field-*` | 2,111.5 | 329.4 | 0.156 | 0.003–0.551 |

Native wind detail alone adds 29.3 MB (`wrf-va-1km`, ratio 0.733), 29.3 MB
(`wrf-nz-alps-1p5km`, 0.732), 24.2 MB (`icon-ch2`, 0.653), and 11.3 MB
(`icon-ch1`, 0.665) to a 60 km launch pack. Coastal and border boxes (NZ GFS
over ocean, Caucasus north of the Russia mask) compress below 0.20 due to zeroed
uncovered cells.

### Series wire compression (`#1643` coordination)

Window-0 `fine` series pack probe (`6` frames × `1–2` tiles per model) comparing
default `order=frame` against `order=plane`:

| Model | Raw KB | `order=frame` wire KB | `order=plane` wire KB | Wire savings |
| --- | ---: | ---: | ---: | ---: |
| `icon-ch1` | 491.52 | 129.87 | 29.63 | 77.2% |
| `icon-ch2` | 491.52 | 142.09 | 35.10 | 75.3% |
| `icon-eu` | 491.52 | 134.90 | 28.37 | 79.0% |
| `gfs` | 245.76 | 64.93 | 12.91 | 80.1% |
| `wrf-va-1km` | 491.52 | 121.63 | 24.97 | 79.5% |
| `hrdps` | 491.52 | 129.47 | 36.81 | 71.6% |
| `rrfs` | 491.52 | 130.08 | 31.48 | 75.8% |
| `wrf-nz-alps-1p5km` | 491.52 | 137.33 | 26.14 | 81.0% |
| `icon` | 491.52 | 116.17 | 21.49 | 81.5% |
| `av-wrf` | 245.76 | 53.37 | 10.33 | 80.6% |

`order=plane` cuts wire transfer bytes by **71.6–81.5%** across all ten models.
On-device IndexedDB size remains unchanged while `writeFrame` stores individual
per-frame chunks.

## Route packs (`#1692`)

Before #1717, Cache Storage held uncompressed `route-pack?version=2` responses.
Eight of fourteen model×150 km combinations exceeded the 240-pack cap. The
estimator counted zero bytes for omitted days, which kept the pack incomplete.
The app now stores compressed responses and records planned coverage separately
from missing downloads.

| Pack | Model | Blk/day × days | Total (omitted) | Est. capped MB | Actual raw MB | `deflate` MB | Ratio | 250 km packs | 250 km raw MB | 250 km `deflate` MB |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Alps 60 km | `icon-ch1` | 30 × 2 | 60 (0) | 11.40 | 11.55 | 2.78 | 0.240 | 660 | 127.05 | 30.53 |
| Alps 60 km | `icon-ch2` | 30 × 4 | 120 (0) | 21.48 | 21.63 | 5.49 | 0.254 | 1,260 | 227.07 | 57.65 |
| Alps 60 km | `icon-eu` | 20 × 4 | 80 (0) | 13.57 | 13.63 | 3.62 | 0.266 | 816 | 139.05 | 36.98 |
| Alps 60 km | `gfs` | 9 × 4 | 36 (0) | 6.04 | 6.06 | 1.87 | 0.308 | 280 | 47.18 | 14.53 |
| Alps 150 km | `icon-ch1` | 126 × 2 | 252 (**126**) | 20.32 | 48.51 | 11.39 | 0.235 | 660 | 127.05 | 29.84 |
| Alps 150 km | `icon-ch2` | 117 × 4 | 468 (**234**) | 44.22 | 84.34 | 21.41 | 0.254 | 1,260 | 227.07 | 57.65 |
| Alps 150 km | `icon-eu` | 88 × 4 | 352 (**176**) | 30.68 | 59.99 | 17.35 | 0.289 | 816 | 139.08 | 40.22 |
| Alps 150 km | `gfs` | 30 × 4 | 120 (0) | 20.13 | 20.21 | 6.22 | 0.308 | 280 | 47.18 | 14.53 |
| NOVA 60 km | `wrf-va-1km` | 20 × 4 | 80 (0) | 16.59 | 16.76 | 4.29 | 0.256 | 320 | 58.32 | 14.92 |
| NOVA 60 km | `hrdps` | 25 × 3 | 75 (0) | 11.01 | 11.10 | 3.34 | 0.301 | 972 | 143.87 | 43.30 |
| NOVA 60 km | `rrfs` | 16 × 4 | 64 (0) | 13.37 | 13.45 | 3.76 | 0.280 | 728 | 152.99 | 42.79 |
| NOVA 60 km | `gfs` | 6 × 4 | 24 (0) | 4.03 | 4.04 | 1.11 | 0.274 | 224 | 37.72 | 10.35 |
| NOVA 150 km | `wrf-va-1km` | 80 × 4 | 320 (**80**) | 54.42 | 58.31 | 14.22 | 0.244 | 320 | 58.31 | 14.22 |
| NOVA 150 km | `hrdps` | 132 × 3 | 396 (**264**) | 25.44 | 58.61 | 17.93 | 0.306 | 972 | 143.87 | 44.01 |
| NOVA 150 km | `rrfs` | 72 × 4 | 288 (**72**) | 49.41 | 60.52 | 15.81 | 0.261 | 728 | 152.99 | 39.97 |
| NOVA 150 km | `gfs` | 24 × 4 | 96 (0) | 16.12 | 16.19 | 4.73 | 0.292 | 224 | 37.73 | 11.02 |
| NZ 60 km | `wrf-nz-alps-1p5km` | 12 × 4 | 48 (0) | 9.95 | 10.06 | 2.94 | 0.293 | 484 | 101.41 | 29.67 |
| NZ 60 km | `icon` | 20 × 4 | 80 (0) | 13.43 | 13.48 | 5.16 | 0.383 | 816 | 137.48 | 52.61 |
| NZ 60 km | `gfs` | 9 × 4 | 36 (0) | 6.04 | 6.07 | 2.28 | 0.376 | 252 | 42.47 | 15.96 |
| NZ 150 km | `wrf-nz-alps-1p5km` | 56 × 4 | 224 (0) | 46.45 | 46.94 | 13.81 | 0.294 | 484 | 101.41 | 29.83 |
| NZ 150 km | `icon` | 88 × 4 | 352 (**176**) | 22.14 | 59.29 | 19.81 | 0.334 | 816 | 137.48 | 45.93 |
| NZ 150 km | `gfs` | 30 × 4 | 120 (0) | 20.13 | 20.21 | 7.60 | 0.376 | 252 | 42.47 | 15.96 |
| Caucasus 60 km | `av-wrf` | 2 × 3 | 6 (0) | 1.45 | 1.46 | 0.38 | 0.258 | 63 | 16.82 | 4.35 |
| Caucasus 60 km | `icon-eu` | 16 × 4 | 64 (0) | 10.85 | 10.90 | 3.51 | 0.322 | 768 | 130.85 | 42.08 |
| Caucasus 60 km | `gfs` | 6 × 4 | 24 (0) | 4.03 | 4.04 | 1.09 | 0.269 | 252 | 42.45 | 11.40 |
| Caucasus 150 km | `av-wrf` | 8 × 3 | 24 (0) | 6.22 | 6.27 | 1.64 | 0.262 | 63 | 16.83 | 4.41 |
| Caucasus 150 km | `icon-eu` | 80 × 4 | 320 (**80**) | 46.00 | 54.54 | 16.06 | 0.294 | 768 | 130.82 | 38.51 |
| Caucasus 150 km | `gfs` | 24 × 4 | 96 (0) | 16.10 | 16.17 | 4.51 | 0.279 | 252 | 42.45 | 11.85 |

Summed across all models per region at 250 km (`MAX_SIDE_KM`), applying each
model's 150 km sampled `deflate-raw` ratio:

| Region (250 km) | Total packs | Raw Cache MB | `deflate-raw` MB | Compression savings |
| --- | ---: | ---: | ---: | ---: |
| Alps (4 models) | 3,016 | 540.4 | 142.2 | 73.7% |
| NOVA (4 models) | 2,244 | 392.9 | 109.2 | 72.2% |
| NZ (3 models) | 1,552 | 281.4 | 91.7 | 67.4% |
| Caucasus (3 models) | 1,083 | 190.1 | 54.8 | 71.2% |

## Point forecasts (`/profile` + `/sample`)

Measured at each region's centre coordinate with `pointSelection(build, true)`
(including `visibility` where supported). The pack store keeps per-frame JSON
strings uncompressed in IndexedDB. `combined B/f` divides total stored JSON
bytes by `manifest.frames.length` for direct comparison against
`POINT_FRAME_BYTES = 5_600`.

| Region | Model | Levels | Frames (prof/samp) | `/profile` B/f | `/sample` B/f | Combined B/f | Delta vs `5_600` | Stored KB/pt | Wire KB/pt | `deflate` KB/pt |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Alps | `icon-ch1` | 37 | 33 / 33 | 7,952 | 928 | 9,000 | −37.8% | 297.0 | 50.9 | 67.9 |
| Alps | `icon-ch2` | 37 | 88 / 72 | 7,960 | 923 | 8,760 | −36.1% | 770.9 | 135.7 | 177.7 |
| Alps | `icon-eu` | 30 | 72 / 72 | 7,043 | 922 | 8,020 | −30.2% | 577.5 | 101.3 | 135.5 |
| Alps | `gfs` | 21 | 104 / 72 | 5,252 | 923 | 5,927 | −5.5% | 616.4 | 114.1 | 155.8 |
| NOVA | `wrf-va-1km` | 40 | 72 / 72 | 8,134 | 929 | 9,120 | −38.6% | 656.6 | 126.8 | 156.8 |
| NOVA | `hrdps` | 18 | 48 / 48 | 4,538 | 926 | 5,539 | +1.1% | 265.9 | 52.7 | 71.0 |
| NOVA | `rrfs` | 25 | 84 / 84 | 6,201 | 925 | 7,170 | −21.9% | 602.3 | 112.1 | 147.5 |
| NOVA | `gfs` | 21 | 104 / 72 | 5,819 | 932 | 6,501 | −13.9% | 676.1 | 121.7 | 166.0 |
| NZ | `wrf-nz-alps-1p5km` | 40 | 72 / 72 | 8,115 | 933 | 9,105 | −38.5% | 655.5 | 127.3 | 157.8 |
| NZ | `icon` | 30 | 72 / 72 | 7,092 | 935 | 8,082 | −30.7% | 581.9 | 109.9 | 140.8 |
| NZ | `gfs` | 21 | 104 / 72 | 5,517 | 941 | 6,204 | −9.7% | 645.3 | 117.1 | 160.7 |
| Caucasus | `av-wrf` | 40 | 72 / 72 | 8,110 | 930 | 9,096 | −38.4% | 654.9 | 120.6 | 154.5 |
| Caucasus | `icon-eu` | 30 | 72 / 72 | 7,070 | 928 | 8,053 | −30.5% | 579.8 | 101.1 | 135.3 |
| Caucasus | `gfs` | 21 | 104 / 72 | 4,844 | 931 | 5,525 | +1.4% | 574.6 | 104.9 | 147.8 |

`POINT_FRAME_BYTES = 5_600` underestimates 37–40 level models by 36–39% and
30-level ICON models by 30%. On a 12-turnpoint route pack (`MAX_ROUTE_POINTS = 12`),
actual point storage reaches 27.1 MB in the Alps (estimate: 20.0 MB) before
Safari/iOS UTF-16 string storage overhead.

## XC Reach tiles (`#1693`)

XC tiles (`xc/0/0/0` and `xc/5/{x}/{y}`) are stored `deflate-raw` in R2 and
transferred verbatim. Small regional domains (`wrf-va-1km`, `wrf-nz-alps-1p5km`,
`icon` NZ, `av-wrf`) carry zero `xc/5` tiles (`xc/0/0/0` covers the full
domain).

| Region / probe | Model | Active frames | `xc/0/0/0` KB | z5 hits / box | z5 total KB | z5 max KB | Total KB |
| --- | --- | ---: | ---: | --- | ---: | ---: | ---: |
| Alps (60 & 150 km) | `icon-ch1` | 14 | 22.1 | 1 / 1 | 14.9 | 14.9 | 37.1 |
| Alps (60 & 150 km) | `icon-ch2` | 30 | 21.7 | 1 / 1 | 17.1 | 17.1 | 38.8 |
| Alps (60 & 150 km) | `icon-eu` | 48 | 100.3 | 1 / 1 | 26.3 | 26.3 | 126.6 |
| Alps (60 & 150 km) | `gfs` | 72 | 237.0 | 1 / 1 | 3.5 | 3.5 | 240.5 |
| Alps corner (`45.0, 11.25`) | 4 models sum | — | 381.2 | 2 / 2 each | 99.3 | 26.3 | **480.5** |
| NOVA (60 & 150 km) | `wrf-va-1km` | 30 | 7.6 | 0 / 2 | 0.0 | 0.0 | 7.6 |
| NOVA (60 & 150 km) | `hrdps` | 26 | 24.2 | 2 / 2 | 215.9 | 146.6 | 240.1 |
| NOVA (60 & 150 km) | `rrfs` | 54 | 346.6 | 2 / 2 | 1,062.5 | 924.8 | 1,409.1 |
| NOVA (60 & 150 km) | `gfs` | 72 | 237.0 | 2 / 2 | 125.8 | 104.5 | 362.8 |
| CONUS 4-tile corner (`40.98, -78.75`) | `hrdps, rrfs, gfs` | — | 607.8 | 4 / 4 each | 1,841.7 | 924.8 | **2,449.5** |
| NZ (60 & 150 km) | `wrf-nz-alps-1p5km` | 48 | 78.7 | 0 / 2 | 0.0 | 0.0 | 78.7 |
| NZ (60 & 150 km) | `icon` | 48 | 104.1 | 0 / 2 | 0.0 | 0.0 | 104.1 |
| NZ (60 & 150 km) | `gfs` | 72 | 237.0 | 2 / 2 | 29.3 | 21.2 | 266.3 |
| Caucasus (60 / 150 km) | `av-wrf` | 30 | 22.8 | 0 / 1–2 | 0.0 | 0.0 | 22.8 |
| Caucasus (60 / 150 km) | `icon-eu` | 48 | 100.3 | 1–2 / 1–2 | 15.6–30.9 | 15.6 | 115.9–131.3 |
| Caucasus (60 / 150 km) | `gfs` | 72 | 237.0 | 1–2 / 1–2 | 4.0–7.2 | 4.0 | 240.9–244.2 |

Northern-hemisphere winter reduces European convective XC distances and daylight
hours (`icon-ch1` 14 active frames, `icon-ch2` 30 active frames). Summer alpine
convection will push `icon-ch2` and `icon-eu` z5 tiles toward RRFS density
(0.4–1.0 MB per z5 tile), still well below the 2 MiB per-tile format cap.

## Launch tiles (`#1694`)

`launches/8/{x}/{y}` tiles are stored `deflate-raw`. Size scales linearly with
`launches × allFrames` at 12–23 B/launch/frame.

| Pack | Model | z8 hits / box | Launches | Total KB | Max tile KB | B / launch / frame |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Alps 60 km | `icon-ch1` | 1 / 1 | 329 | 249.2 | 249.2 | 23.0 |
| Alps 60 km | `icon-ch2` | 1 / 1 | 329 | 595.8 | 595.8 | 20.6 |
| Alps 60 km | `icon-eu` | 1 / 1 | 329 | 422.6 | 422.6 | 17.8 |
| Alps 60 km | `gfs` | 1 / 1 | 329 | 403.7 | 403.7 | 11.8 |
| Alps 150 km | `icon-ch1` | 9 / 9 | 1,206 | 960.9 | 249.2 | 24.1 |
| Alps 150 km | `icon-ch2` | 9 / 9 | 1,206 | 2,325.7 | 595.8 | 21.9 |
| Alps 150 km | `icon-eu` | 9 / 9 | 1,206 | 1,670.3 | 422.6 | 19.2 |
| Alps 150 km | `gfs` | 9 / 9 | 1,206 | 1,657.3 | 403.7 | 13.2 |
| NOVA 60 & 150 km | `wrf-va-1km` | 2 / 4 | 4 | 9.0 | 4.6 | — |
| NOVA 60 & 150 km | `hrdps, rrfs, gfs` | 4 / 4 each | 8 each | 12.9 / 23.4 / 27.9 | 10.1 | — |
| NZ 60 km | `wrf-nz, icon, gfs` | 2 / 2 each | 36 each | 85.2 / 76.7 / 96.3 | 51.6 | 25.8–32.9 |
| NZ 150 km | `wrf-nz, icon, gfs` | 3–4 / 6 | 40–41 | 95.5 / 89.6 / 114.1 | 51.6 | 26.8–33.2 |
| Caucasus 60 km | `av-wrf, icon-eu, gfs` | 1 / 1 each | 3–4 | 6.3 / 7.9 / 8.8 | 8.8 | — |
| Caucasus 150 km | `av-wrf, icon-eu, gfs` | 5 / 9 each | 13–15 | 28.7 / 31.9 / 40.3 | 11.0 | — |

The densest Interlaken z8 tile (329 launches) adds 1.67 MB across four Alps
models; a 9-tile 150 km Alps corridor (1,206 launches) adds 6.61 MB.

## Recommendations

[#1717](https://github.com/avlayers/av-layers/pull/1717) has since compressed
route packs, estimated them at `0.32`, and capped a run at 512 packs and 32 MiB.
[#2005](https://github.com/avlayers/av-layers/issues/2005) adopted (a) 1 and 2 in
`packages/packs/src/sizing.ts`, which `pnpm pack:size` also reads, with
`overview-*` at `0.55` and `wind` at `0.75`: the runs of 31 December 2026 UTC,
measured as above, stored `overview-*` at up to `0.543` (Alps) and `wind` at up
to `0.721` (NOVA). `fine` and `lift` ran up to `0.319` and `0.258` (NZ) and
kept their ratios, since every area stays above its size. On those runs, tiles
plus route packs at `0.32` plus one point were estimated from +4.4% (Alps 150
km, tiles alone +2.7%) to +64% (Caucasus 60 km) above their stored size,
without XC or launch tiles. Five sampled frames leave a percent or two of
noise, and single models still fall up to 6% short (`rrfs`).

### (a) Constants of the estimator

1. **Per-class tile compression ratios** (replacing single `STORED_RATIO = 0.3`):
   - `wind`: `0.70` (measured weighted `0.629`, peak `0.794`)
   - `overview-*`: `0.50` (measured weighted `0.448`, peak `0.589`)
   - `fine`: `0.30` (measured weighted `0.262`, peak `0.370`)
   - `lift-*`: `0.25` (measured weighted `0.226`, peak `0.409`)
   - `field-*`: `0.20` (measured weighted `0.156`)
   Across all eight scenarios, this eliminates every pack-level underestimate
   (`+3.8%` to `+13.8%` on Alps/NOVA/NZ; worst single-model underestimate drops
   from `−29.2%` to `−8.6%`).
2. **Level-aware point estimate** (replacing flat `POINT_FRAME_BYTES = 5_600`):
   - Use `2_600 + 170 * levelCount` B/frame from `native.profiles.levelCount`
     (lands within `−5.1%` to `+4.1%` on 13 of 14 region×model pairs, `+11.7%`
     on Caucasus GFS). Keep a static fallback constant of `9_200` B/frame for
     callers without manifest level metadata (`pointSize`).
3. **Route estimate and Safari/WebKit quota overhead**
   - #1717 applied the measured storage ratio to planned reads in both the
     route planner and the estimator. See [offline budgets](../preview-performance.md).
   - Measure `navigator.storage.estimate().usage` against summed `pack-size`
     payload bytes in Safari/WebKit (where SQLite WAL and UTF-16 IDB strings
     typically add 1.3–2× overhead) before setting any container multiplier in
     `hasRoom()`.

### (b) `packModels()` policy options

Current `PACK_MODELS = 3` plus global fallback downloads four models in both
the Alps and NOVA. Measured totals (1 centre point, wire includes tiles + route
packs + point):

| Region & size | Model set | Wire MB | Stored (raw route) MB | Stored (`deflate` route) MB | Savings vs current |
| --- | --- | ---: | ---: | ---: | --- |
| Alps 60 km | `ch1 + ch2 + eu + gfs` (current) | 168.2 | 208.9 | 169.7 | — |
| Alps 60 km | `ch2 + eu + gfs` (drop `icon-ch1`) | 136.6 | 168.3 | 138.0 | −19.4% stored / −18.8% wire |
| Alps 60 km | `ch1 + ch2 + gfs` (drop `icon-eu`) | 103.9 | 134.3 | 105.2 | −35.7% stored / −38.2% wire |
| Alps 150 km | `ch1 + ch2 + eu + gfs` (current) | 260.2 | 418.7 | 262.0 | — |
| Alps 150 km | `ch2 + eu + gfs` (drop `icon-ch1`) | 198.5 | 319.5 | 199.9 | −23.7% stored / −23.7% wire |
| Alps 150 km | `ch1 + ch2 + gfs` (drop `icon-eu`) | 186.9 | 302.4 | 188.3 | −27.8% stored / −28.2% wire |
| NOVA 60 km | `wrf-va + hrdps + rrfs + gfs` (current) | 153.7 | 188.0 | 155.1 | — |
| NOVA 60 km | `wrf-va + rrfs + gfs` (drop `hrdps`) | 125.8 | 152.1 | 127.0 | −19.1% stored / −18.2% wire |
| NOVA 150 km | `wrf-va + hrdps + rrfs + gfs` (current) | 207.5 | 349.1 | 208.2 | — |
| NOVA 150 km | `wrf-va + rrfs + gfs` (drop `hrdps`) | 147.8 | 248.9 | 148.6 | −28.7% stored / −28.8% wire |

Recommended policy for owner sign-off — **2 regional + 1 global (3 total), with
coverage-completion and safety-layer scoring**:

- **Global slot**: always retain the finest global model (`gfs`) for 168 h
  outlook and global `visibility`.
- **Safety-layer priority**: rank overlapping regional models with `visibility`,
  `cloud-cover-low`, and `bl-convergence` ahead of finer continental models that
  omit them. In CONUS/NOVA this places `rrfs` ahead of `hrdps`, dropping `hrdps`
  (−28.7% on NOVA 150 km) while retaining regional `visibility`, `storm-level`
  lightning (`LIGHTNING_MODELS`), `cloud-cover-low`, and `bl-convergence` even
  if another sub-3 km WRF domain is added. Trade-off: `wrf-va-1km` is forced by
  `rrfs` and runs 1×/day (12Z), so dropping `hrdps` removes the only independent
  ECCC GEM mesoscale core in NOVA and leaves `wrf-va-1km + rrfs + gfs` 100%
  NOAA/NCEP-forced. Outside the curved CONUS Lambert footprint of `rrfs` (whose
  northern edge drops below ~`50.5°N` in BC and ~`48.8°N` in Quebec, leaving
  sites such as Gaspé outside `rrfs`), `hrdps` remains the sole regional pick.
- **Same-family coverage dominance**: in the core Alps, `icon-ch2` (2.2 km,
  72 h map / 120 h point) matches every layer of `icon-eu` (7 km, 72 h). Drop
  `icon-eu` only under **100% containment** (`pack.bounds` inside
  `icon-ch2.bounds`), keeping `icon-ch1 + icon-ch2 + gfs` (−35.7% on 60 km,
  −27.8% on 150 km) and preserving 1.1 km valley resolution. A looser 90%
  threshold would leave up to a ~15 km rim on a 150 km box falling back to
  27.8 km `gfs` after hour 33. Retain `icon-eu` whenever a box crosses the
  `icon-ch2` boundary.
- **NZ & Caucasus**: already 3 distinct models (`wrf-nz-alps-1p5km + icon + gfs`,
  `av-wrf + icon-eu + gfs`); unchanged.

### (c) `#1692` route-pack cap and compression budget

- **Stored route packs with `deflate-raw`**. Measured compression
  ratio is `0.235–0.383` (72–74% reduction in Alps/NOVA/Caucasus, 67% in NZ).
  This cuts Alps 150 km route storage from 213.1 MB to 56.4 MB, NOVA 150 km
  from 193.6 MB to 52.7 MB, and Alps 250 km from 540.4 MB to 142.2 MB.
- **Worker cold-miss R2 and request envelope**: each cold block reads up to
  `MAX_ROUTE_PACK_READ_BYTES = 4 MiB` from R2 (typically ~0.8–1.6 MiB across
  shard groups), batched at `ROUTE_PACKS_AT_ONCE = 2` and `ROUTE_PACKS_MAX_BYTES
  = 512 KiB` (~2 fine blocks per `route-packs` request on `icon-ch2`). Per-sync
  cold-cycle scaling on `icon-ch2`:
  - Cap `240`: ~120 requests, ~0.2–0.9 GiB R2 reads.
  - Cap `512` (covers 150 km = 468 blocks on `icon-ch2`): ~234 requests,
    ~0.4–1.9 GiB R2 reads on `icon-ch2` (~900 blocks across 3 Alps models).
  - Cap `1,400` (covers 250 km = 1,260 blocks on `icon-ch2`): ~630 requests,
    ~1.0–5.0 GiB R2 reads on `icon-ch2` (~2,200 blocks across 3 Alps models).
- **Cap policy**: 150 km packs reach 468 packs/run (`icon-ch2`) and 250 km packs
  reach 1,260 packs/run (`icon-ch2`). With `deflate-raw` storage and the
  3-model Alps policy (`ch1 + ch2 + gfs`), 150 km compressed route packs total
  39.0 MB (max 468 packs/run) and 250 km total 102.0 MB (max 1,260 packs/run).
  #1717 selected the 512-pack option with a compressed byte limit. A planned
  cutoff sets the held day range and leaves `missing.route` for failed downloads.

### (d) `#1693` XC Reach tile budget

- **Budget**: live totals are 0.38–0.45 MB in Alps/NZ/Caucasus, 2.02 MB in NOVA,
  and 2.45 MB across three models on a worst-case 4-tile CONUS z5 corner
  straddle (`rrfs` alone: 1.72 MB, max single z5 tile 925 KB). Small regional
  models ship zero z5 tiles.
- **Estimate constants**: budget `250_000` B per model for `xc/0/0/0` plus
  `400_000` B per intersecting `xc/5` tile (for models publishing z5 detail
  tiles, or `350_000` B unconditionally; summer alpine peak stays below 4–6 MB
  per pack). No per-pack XC tile cap is required beyond the existing 2 MiB
  format limit.

### (e) `#1694` z8 launch tile budget

- **Budget**: live totals span 0.02–0.10 MB in NOVA/Caucasus, 0.26–0.30 MB in
  NZ, 1.67 MB on a dense 60 km Alps launch pack (1 z8 tile, 329 launches), and
  6.61 MB on a 150 km Alps corridor (9 z8 tiles, 1,206 launches; max single
  tile 596 KB on `icon-ch2`).
- **Estimate constant**: `22 * launchesInBounds * allFrames` B per model (with
  a 4 KB floor per non-empty z8 tile) when site counts are known from the
  shared site tile inventory (`#1645`), or `200_000` B per intersecting
  non-empty z8 tile as a flat fallback.
- **Adopted** (#1694): the flat fallback, `LAUNCH_TILE_EST_BYTES` in
  `packages/packs/src/estimate.ts`, for each z8 tile of the area under a z6 site
  tile with launches, per model run: the estimator reads no site tiles while a
  frame is dragged. It overstates sparse areas and understates the densest Alps
  tile (596 KB on `icon-ch2`). A tile of a newer site catalogue than the
  app's is skipped, not kept due: the next app shell stores it.

## Earlier measurements · December 2026

Map data on a 100 km box before compression on the device. Rows marked † were measured
again on 2026-12-18 with `wind-gust-10m` (Front Range box `-105.9,39.55,-104.73,40.45`,
Alps box `6.4,45.5,7.7,46.4`). The Southern Alps row predates gusts and the 72 h NZ run.

| Box | Model | Hours | Requests | Wire (gzip) | Stored raw |
| --- | --- | ---: | ---: | ---: | ---: |
| Colorado Front Range † | RRFS (3 km) | 84 | 10,416 | 27.5 MB | 113 MB |
| Colorado Front Range † | GFS | 72 | 6,696 | 15.7 MB | 76 MB |
| Colorado Front Range † | HRDPS | 48 | 1,200 | 3.2 MB | 18 MB |
| Southern Alps | WRF-NZ (1.5 km) | 48 | | 14.7 MB | 51 MB |
| Alps † | ICON-EU | 72 | 9,576 | 27.6 MB | 114 MB |

- **Basemap and terrain:** about 3.7 KB a vector tile and 165 KB a terrain tile. Mapterhorn
  z10 over a 60 km square takes 9.9 MB in the Alps, 8.7 MB at Queenstown.
- **Download lanes:** with 6 to 16 lanes and 512 KiB series requests, a fresh ICON-EU series
  went from 37.5 s to 10.8 s (8 to 17 requests a second), and 240 fine chunks from
  8.1–8.5 s to 4.7–5.2 s.
- **Terrain check:** desktop Chromium 156 checked 66 stored WebPs (10,074,532
  bytes) in 86.7 ms median with no terrain request
  ([#1501](https://github.com/avlayers/av-layers/issues/1501)).
- **Warm reload:** 665 ms with a pack, 865 ms without the worker (fixture, headless
  Chromium).
