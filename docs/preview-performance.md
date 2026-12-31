# Preview performance

How to measure v1, what its bundles may weigh, and what an offline pack holds.

```sh
pnpm bench:scrub --url <preview>    # paint times and requests of each hour step, and with --gestures pans and zooms
pnpm bytes --url <preview>          # bytes, requests and draw calls: first load, settling, three steps, one pan
```

`--fixture` runs the first on the synthetic forecast. `--max`, `--max-requests` and
`--max-draws` make the second fail above a limit. On a phone, add `?perf=1` to the address
to read the times on the screen.

Compare runs on the same renderer. Software and hardware GL differ too much.

## Bundle caps

Each group of chunks has a cap on its gzip size in the app's Vite config. Pull requests
and the merge queue fail above a cap. A push to `main` and the deploy build set
`AV_BUNDLE_WARN=1` so a size overrun prints a warning in the job summary and the release
goes on. Structural checks (no MapLibre in the entry, no server or Node module in the
browser, no missing lazy chunk or worker) fail the build everywhere.

Measure sizes with the same variables CI builds with (without `VITE_AIRSPACE`, v1 omits
the airspace code):

```sh
AV_BUNDLE_REPORT=1 \
AV_API_BASE=https://api.windmark.app \
VITE_AIRSPACE=airspace-2026-12-14-1 \
VITE_SATELLITE_TILES='https://tiles.windmark.app/v1/satellite/{mode}/{z}/{x}/{y}' \
pnpm --filter @av/preview build
```

Substitute `@av/web` for v2. A cap moves in a pull request of its own that gives the
reason and the measured bytes.

The 3D view ([ADR 0016](decisions/0016-shared-3d-engine.md)) has its own JS and CSS caps in
both apps, so the lazy caps track the rest. Its `3d-` chunks stay out of the shell precache:
the first opening or a pack stores them ([ADR 0006](decisions/0006-service-worker.md)).
[#2246](https://github.com/avlayers/av-layers/pull/2246) moved these caps when it added the
view: v1 Glide 16,100 to 16,800 B, the Snowglobe cap of 58,500 B became '3D view' at
250,000 B, and v2's `experimentalMinChunkSize` fell from 820 to 700. At 820, v2's entry is
341 B larger (over its cap) and its first forecast loads 8 JS files instead of 9.

The map, Launches and v2 builds [inline fixed numeric design tokens](../scripts/fixed-metrics.ts)
from each app’s token sheet, including in lazy CSS. The v1 builds also inline the
numbers of [@av/charts](../packages/charts/tokens.css) and the colours that its two looks
share. Keep these values in CSS.
A value that changes with context or that JavaScript reads belongs in a scoped
rule. An override or a literal runtime reference fails the build.

## Render quality and trace marks

Automated browsers draw fewer wind particles. `?renderQuality=full` turns that off, and both
commands above set it.

`traceMark` writes a performance mark as each layer of an hour is requested, loaded,
prepared, uploaded, painted and presented:

- `av:painted` of the wind is its first draw. Other layers mark it two frames after
  upload.
- `av:launches` counts the launches in view whose wind fit is final, pending or
  unsupported. In a dev build, `demotions` counts gusts that came in above the one read
  from the map. It has to stay 0.
- `av:route-suggest` pairs with `options` or `failed` of the same `estimate`.
- `av:route-edit` pairs with the later stages of the same `selection`. `checked` or
  `incomplete` ends it.

A dev build with `?benchObserver` also times the stages of a wind load.
[Span order](research/native-wind.md) and [wind before Auto](research/auto-pans.md) are
trials that such runs settled.

## Offline packs

A pack is an area up to 250 km across, one of the last saved launches, or the route marked
Offline. It holds, for the rest of each run:

- up to three of the finest models over the area, and a global one if none of them is
- map data, XC reach, wind aloft around saved launches and turnpoints, saved point forecasts and
  route weather
- the basemap, terrain, launches and airspace

The app looks for newer runs shortly after its first picture, and again when the pilot comes
back after half an hour. It downloads by itself on Wi-Fi, on any network if the pilot says
so, and never offline, with Save-Data or on 2G. A browser that hides the kind of link counts
as not on Wi-Fi.

[Pack sizes](research/offline-pack-sizing.md) has the measured bytes behind the estimates,
and `pnpm pack:size` measures an area. Studies cover the
[basemap](research/pack-basemap.md), [ridge tiles](research/ridge-pack.md) and
[terrain zoom](research/route-terrain.md). [ADR 0006](decisions/0006-service-worker.md)
covers the service worker.
