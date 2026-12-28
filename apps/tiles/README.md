# `@av/tiles`

Serves satellite imagery from several providers behind one URL, `tiles.windmark.app`.
[ADR 0011](../../docs/decisions/0011-satellite-tile-proxy.md) covers its design,
limits and fallbacks.

```sh
pnpm --filter @av/tiles dev
```

| Route | Answers |
|---|---|
| `/v1/satellite/:z/:x/:y` | The sharpest cloud-free image of a tile |
| `/v1/satellite/:mode/:z/:x/:y` | `base`, or a season from `q1` to `q4` |
| `/v1/satellite/meta` | Zoom limits, seasons, sources and attribution |
| `/healthz` | Readiness, 503 until a source is configured |

## Environment presets

The whole-world row is required; without it the others stay off. A tile comes from the
first row that is configured and covers it. Within a row the first variable that is set
decides, and MapTiler also backs up Mapbox.

| Source | Variables |
|---|---|
| Seasons, when the mode asks for one | `SATELLITE_SEASONAL_URL` with `SATELLITE_SEASONAL_KEY`, `CDSE_WMTS_INSTANCE_ID`, `AV_SEASONAL_PRESET=open` |
| New Zealand | `LINZ_API_KEY` |
| Switzerland, France, United States | `AV_REGIONAL_ORTHO`: `on` (the default beside a LINZ key), `linz-only`, or `off`, which drops New Zealand too |
| Whole world | `SATELLITE_TILE_URL` with `SATELLITE_API_KEY`, `MAPBOX_ACCESS_TOKEN`, `MAPTILER_API_KEY`. Local development ends at ArcGIS World Imagery |

`AV_ALLOWED_ORIGINS` lists the sites that may load tiles. The deploy workflow passes on
the keys and tokens, `CDSE_WMTS_INSTANCE_ID` and `SATELLITE_CONFIG` from the secrets of
the GitHub environment. The other variables belong in the Worker's `wrangler.json`.

## Add a source

`SATELLITE_CONFIG` holds rules of its own, beside the presets with `extendPresets`.
`keyEnv` names the secret that fills `{key}`:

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
