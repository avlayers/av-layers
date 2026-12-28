# 0011: Route satellite imagery through a separate tile Worker

**Status:** accepted, 2026-12-23

## Context

Pilots scouting unfamiliar launches, landings, snowlines, and valley terrain
need aerial photography and seasonal satellite mosaics beneath forecast fields
([#495](https://github.com/avlayers/av-layers/issues/495)). Commercial global
providers require secret API keys, open national orthophotos cover bounded
polygons at different zoom ceilings, and seasonal Sentinel-2 / MODIS cloudless
composites stop at `z14` (`z8` for MODIS) and return `404` over open water.

## Decision

- [apps/tiles](../../apps/tiles/README.md) runs as a separate Cloudflare Worker
  (`tiles.windmark.app`) with Front Cache disabled
  (`Cloudflare-CDN-Cache-Control: no-store`). Every request passes through
  `AV_ALLOWED_ORIGINS` verification (`Origin`, or `Referer` with
  `Vary: Origin, Referer` when `Origin` is absent) and `TILE_RATE_LIMITER`
  (`2,400 req / 60 s` per client IPv4 or IPv6 `/64`). The forecast API bundle,
  routes, and memory pools stay isolated from external tile traffic.
- [catalog.ts](../../apps/tiles/src/catalog.ts) compiles a priority-ordered
  table of `SatelliteRule` entries (`mode × zoom × GeoBBox`), configured through
  environment presets (`MAPTILER_API_KEY`, `MAPBOX_ACCESS_TOKEN`,
  `LINZ_API_KEY`, `CDSE_WMTS_INSTANCE_ID`, `SATELLITE_TILE_URL`,
  `SATELLITE_SEASONAL_URL`, `AV_REGIONAL_ORTHO`, `AV_SEASONAL_PRESET`) or a
  schema-validated `SATELLITE_CONFIG` JSON object referencing Worker secrets via
  `keyEnv`. Upstream URLs and redirects (`<= 2` hops) are validated against
  HTTPS and public-host rules.
- Coverage misses (`404`, `204`, WMTS `400`, or provider placeholder `ETag`s)
  and peer global-base failovers cascade to the next matching rule and cache in
  programmatic `caches.default` for seven days under a fingerprint that hashes
  the active catalog and secret bindings. Upstream `401`, `403`, and `429`
  responses trip a five-minute per-source cooldown when a fallback exists;
  repeated transient errors trip a fifteen-second cooldown. Transient regional
  or seasonal failures (`5xx`, timeouts, oversized responses) return a
  five-minute `Cache-Control` with `X-Av-Tile-Degraded: 1` while skipping the
  seven-day Workers Cache.
- Seasonal modes (`q1`–`q4`) cap tile requests at `seasonalMaxZoom` (`z14` by
  default) so MapLibre overzooms seasonal snow and foliage at `z15+` while
  keeping `z0–z14` ocean and coverage fallback to `base`.
- Each cold miss runs inside its own request `IoContext` under a self-expiring
  lease (`96` concurrent active misses per isolate, `1 MiB` contiguous body cap,
  `8 s` per-attempt timeout), releasing capacity immediately on completion or
  client disconnect.
- `GET /v1/satellite/meta` is the single owner of `{ maxZoom, seasonalMaxZoom,
  tileSize, seasons, attribution, sources }`. `@av/preview` requires only
  `VITE_SATELLITE_TILES`, validates and HTML-sanitizes `/v1/satellite/meta` at
  runtime when Satellite or Layers opens, and updates `AttributionControl` for
  the active camera bounds, overzoom-clamped zoom, and mode.

## Consequences

- Operators can mix national orthophotos (cloud-free LINZ over New Zealand,
  Swisstopo, IGN, USGS), quarterly seasonal mosaics (`q1`–`q4`), and commercial
  global imagery behind one `VITE_SATELLITE_TILES` URL without redeploying
  `@av/preview`. When `vars.VITE_SATELLITE_TILES` is configured,
  [operations.ts](../../scripts/operations.ts) deploys and verifies `@av/tiles`
  ahead of Pages promotion and rolls it back on `/healthz` failure.
- Satellite imagery remains online-only (`0 B` network, `0` preconnects, and `0`
  mounted MapLibre sources while switched off; cached DEM relief remains
  underneath `satellite-raster` when tiles stall on weak reception).
- Mixing `256 px` open WMTS orthophotos with a `512 px` commercial fallback puts
  the catalog on a `256 px` grid (`4×` tile request count per viewport over
  regions that fall through to the commercial fallback compared with a `512 px`
  commercial-only catalog).
- Measured spend bounds: Cloudflare Workers Paid includes `10M` requests/month
  (`$0.30 / million` past quota); seven-day `caches.default` retention absorbs
  repeat views per PoP; commercial providers (e.g. MapTiler `$0` up to `100k`
  tiles/month, then `$0.25–$0.50 / 1,000` tiles) require a hard provider
  account quota cap at or below the `$5 / month` owner-decision threshold.
- `AV_SEASONAL_PRESET=open` uses NASA GIBS (`z0–z8`) and Microsoft Planetary
  Computer's shared community TiTiler (`z9–z14`, non-SLA) for local development
  and evaluation; production seasonal deployments should configure
  `CDSE_WMTS_INSTANCE_ID` or `SATELLITE_SEASONAL_URL`.

## Revisit when

- Self-hosted quarterly Sentinel-2 PMTiles or R2 COG archives replace external
  seasonal mosaic upstreams.
- Commercial fallback tile volume justifies normalizing `512 px` and `256 px`
  sources separately or adding an R2 read-through cache.
- Offline area packs add optional low-zoom local aerial tiles for saved
  launches.
