# Flying sites

Paragliding and hang-gliding launches drawn as map POIs, rated against the
forecast wind, and indexed for search.

Soarable (ICON-EU, first 12 h of a run): a coastal ridge launch with 12–18 km/h at 10 m within 40° of its face, and not
off, gets the green disc (also where launch fit says cross) with an outer green ring ([ridge-lift.ts](ridge-lift.ts)); search shows the ringed disc.
`pnpm sites:build` reads the faces from GLO-30 ([scripts/ridge-terrain.ts](../../../../../scripts/ridge-terrain.ts)):
30–250 m faces with sea below, kept by the launch's own wind sectors. The rule passed a station-wind gate on two
seasons of eight Channel and Spanish coast ridges (issue #332).

```sh
# flying-site-collection (schema 2), Natural Earth 1:10m admin-1 and populated places
pnpm sites:build sites.json ne_10m_admin_1_states_provinces.geojson ne_10m_populated_places_simple.geojson
```

## Map markers and snapping

- Markers use each theme's `siteMarker` colour: dots from z6, wing icons from
  z10, names from z11.
- Clicks at z8+ snap to the nearest launch within 24 px (36 px on touch) and
  2 km; `Alt`-click keeps the clicked coordinate.
- Saved places (`av.places.v1` via [saved-places.ts](saved-places.ts)) draw as
  stars at every zoom (saved launches add a corner star badge at z10+) and snap
  at any zoom.
- Closed, disused, access-denied, or paragliding-excluded launches omit wind
  sectors in the [tile build](../../../../../scripts/sites.ts); their pins and
  forecasts stay available.

## Launch wind fit

While wind is on, launches with wind sectors evaluate the displayed hour via
[launch-fit.ts](launch-fit.ts):

- **Green disc**: good direction, finite gust under 30 km/h, valid wind aloft,
  and clear weather checks.
- **Green ring**: possible or terrain-estimated direction, or `30 <= gust < 36` km/h.
- **Faded**: tailwind, strong wind, gust >= 36 km/h, rough air aloft, or lee
  750 m up.
- **Red `!` disc**: known hazard. **Broken `?` ring**: incomplete weather.
- **Plain**: calm wind, all-round or unknown direction, or pending gust read.

Where a build publishes `wind-gust-10m` map data,
[launch-gust.ts](launch-gust.ts) reads native gust cells at the top of each
storage step (2.5 s wait after wind, 8 s max; cache budget in
[serving budgets](../../../../../docs/serving-budgets.md#browser-client-budgets))
so map marks stay as conservative as batch checks. [site-hazards.ts](site-hazards.ts)
batches visible launches nearest the map center after camera settle.

## Search and saved places

`/` or the search button ([site-search-box.tsx](site-search-box.tsx),
[site-search.ts](site-search.ts)) matches case- and accent-insensitively across
launch names, English names, regions, countries (`st`/`mt` expanded), saved
point names, and coordinate pairs (`45.81, 6.25`).

Result order (nearest first within each tier):

1. Prefix match on every name word (in-view first, exact words first).
2. Launches within 40 km of a matched town (full name or >= 4 letters).
3. Region or country matches.
4. Mid-word name matches (or 1-edit fuzzy matches for words >= 6 letters when
   nothing matches).

Before typing, the box lists saved places, recently opened launches, launches
nearest the map center, and launches nearest the user. Starred non-launch points
rename in place and estimate facing sectors from basemap DEM tiles
([site-facing.ts](site-facing.ts)). Open launches and saved places serialize as
`site=<lat>,<lon>` in the URL.

## Tile build and delivery

- [scripts/sites.ts](../../../../../scripts/sites.ts) reads Copernicus GLO-30
  terrain ([site-terrain.ts](../../../../../scripts/site-terrain.ts), cached in
  `output/site-terrain.json`) to fill missing, placeholder, or > 100 m
  below-ground altitudes (converting US foot values; manual fixes live in
  `ALTITUDE_CORRECTIONS`).
- Wind sectors come from source tables, parsed text/OSM orientation tags, or
  steepest terrain fall (labelled "(from terrain)"). Adjacent sectors to a good
  direction count as possible (45° cross-slope).
- Output writes z6 Web Mercator tiles to `public/sites/<hash>/`, `index.json`,
  and [site-tiles.ts](site-tiles.ts). Named links load one of 16
  [slug shards](site-slug.ts) before the full search index arrives.
- [sites-layer.ts](sites-layer.ts) and [site-catalog.ts](site-catalog.ts) fetch
  tiles around the viewport at z5+ and lazy-load `index.json` on search focus or
  hover. Transfer budgets live in
  [serving budgets](../../../../../docs/serving-budgets.md#flying-sites).

## Licences

Each tile and index separates sections by source:

| Section | Source | Licence |
| --- | --- | --- |
| `pge` | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| `osm` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

Regions and towns come from
[Natural Earth](https://www.naturalearthdata.com/) (public domain).
