# `@av/tiles`

First-party Cloudflare Worker router (`tiles.windmark.app`) for regional, seasonal, and global Web Mercator satellite imagery tiles ([ADR 0011](../../docs/decisions/0011-satellite-tile-proxy.md)). Enforces `Origin` allowlists, per-IP/IPv6-`/64` rate limiting (`2,400 req / 60 s`), per-request `IoContext`-isolated upstream streaming (`1 MiB` tile cap, `8 s` timeout, `96` self-expiring active miss leases and per-source `401`/`403`/`429`/`5xx` cooldown circuit breakers per isolate), and programmatic Workers Cache storage (`Cloudflare-CDN-Cache-Control: no-store`).

```sh
pnpm --filter @av/tiles dev
pnpm --filter @av/tiles test
pnpm --filter @av/tiles build
```

## Routes

- `GET /v1/satellite/:z/:x/:y`: serves the `base` (sharpest cloud-free aerial) cascade for `(z, x, y)`.
- `GET /v1/satellite/:mode/:z/:x/:y`: serves `mode` (`base`, `q1`, `q2`, `q3`, `q4`) for `(z, x, y)`.
- `GET /v1/satellite/meta`: returns `{ maxZoom, seasonalMaxZoom, tileSize, seasons, attribution, sources }` with `ETag` revalidation as the single metadata owner for `@av/preview`.
- `GET /healthz`: reports readiness, deployment ID, zoom limits, attribution and active source IDs; 503 until a source is configured.

## Configuration

### Environment presets

- **Global base (`priority: 10–12`)**: `SATELLITE_TILE_URL` (optional `SATELLITE_API_KEY`, `SATELLITE_MAX_ZOOM`, `SATELLITE_TILE_SIZE`, `SATELLITE_ATTRIBUTION`), `MAPBOX_ACCESS_TOKEN` (`mapbox.satellite`), `MAPTILER_API_KEY` (`satellite-v2`, chained as fallback when both commercial keys are present), or ArcGIS World Imagery when `AV_LOCAL_DEVELOPMENT=true`. `.github/workflows/deploy.yml` syncs configured GitHub environment secrets into `@av/tiles` via `wrangler deploy --secrets-file`.
- **Regional orthophotos (`priority: 40–50`)**: `LINZ_API_KEY` (`c`/`d` 27-character LINZ Basemaps ULID, falling back automatically to a deterministic daily client ULID when an incompatible key format is supplied) enables cloud-free LINZ Basemaps Aerial WebP over New Zealand (`z8–z19`, also active in `AV_LOCAL_DEVELOPMENT=true`). `AV_REGIONAL_ORTHO=on` (default in local dev and when `LINZ_API_KEY` is set; `linz-only` keeps just LINZ; `off` disables) adds Swisstopo SWISSIMAGE (`z14–z19`), IGN BD ORTHO (`z14–z19`), and USGS ImageryOnly (`z13–z16`). Out-of-coverage responses cascade automatically across borders and coastlines.
- **Seasonal mosaics (`q1`–`q4`, `priority: 75–80`)**: `SATELLITE_SEASONAL_URL` (supports `{season}`, `{SEASON}`, `{quarter}`, `{month}`, `{year}`, `{z}`, `{x}`, `{y}`, `{-y}`, `{q}`, `{s}`, `{key}`; optional `SATELLITE_SEASONAL_KEY`, else `SATELLITE_API_KEY`, `SATELLITE_SEASONAL_ATTRIBUTION`, `SATELLITE_SEASONAL_MAX_ZOOM`), `CDSE_WMTS_INSTANCE_ID` (Copernicus Data Space Sentinel-2 quarterly cloudless WMTS, `z0–z14`), or `AV_SEASONAL_PRESET=open` (MODIS L3 8-day surface reflectance `z0–z8` + Sentinel-2 L2A seasonal low-cloud mosaics `z9–z14`, enabled by default in local dev and set for staging and production in [wrangler.json](wrangler.json)).

`AV_ALLOWED_ORIGINS` in [wrangler.json](wrangler.json) lists the sites that may load tiles.

### Declarative `SATELLITE_CONFIG` JSON

Set `SATELLITE_CONFIG` to override or extend (`"extendPresets": true`) the routing table while keeping API secrets in Wrangler bindings via `keyEnv` (`*_KEY` or `*_TOKEN`):

```json
{
  "extendPresets": true,
  "rules": [
    {
      "id": "armenia-winter-custom",
      "url": "https://tiles.example.com/armenia/{season}/{z}/{x}/{y}.webp?key={key}",
      "attribution": "© Imagery Provider",
      "minZoom": 8,
      "maxZoom": 16,
      "bounds": [[43.4, 38.8, 46.7, 41.4]],
      "seasons": ["q1", "q4"],
      "priority": 90,
      "keyEnv": "SATELLITE_API_KEY",
      "fallback": true
    }
  ]
}
```
