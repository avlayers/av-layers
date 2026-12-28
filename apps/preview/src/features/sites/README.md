# Flying sites

Paragliding and hang-gliding launches drawn as map POIs, rated against the
forecast wind, and indexed for search.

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
- **Launches** off in Layers (`more.launches` in `av.fields.v1`) hides catalog
  launches; clicks, route starts and outlook taps skip them. Saved places stay.
- Closed, disused, access-denied, or paragliding-excluded launches omit wind
  sectors in the [tile build](../../../../../scripts/sites.ts); their pins and
  forecasts stay available.

## Launch wind fit

[Weather checks](site-hazards.ts) mark hazards even with wind hidden. A known
hazard shows a red triangle at z6–9 and a red `!` disc from z10. Incomplete weather
shows a grey ring at z6–9 and a broken `?` ring from z10.

With wind on, [launch-fit.ts](launch-fit.ts) rates the displayed hour for
launches with wind sectors once the weather checks clear.

- **Green disc**: good direction, finite gust under 30 km/h, valid wind aloft,
  and clear weather checks.
- **Green ring**: possible or terrain-estimated direction, or `30 <= gust < 36` km/h.
- **Faded**: tailwind, strong wind, gust >= 36 km/h, rough air aloft, or lee
  750 m up.
- **Plain**: calm wind, all-round or unknown direction, or pending gust read.

[launch-gust.ts](launch-gust.ts) uses the upper end of each `wind-gust-10m`
storage step ([cache budget](../../../../../docs/serving-budgets.md#browser-client-budgets)).
`/samples` gusts take precedence. The visible launch batch
starts with the selected site, then saved sites, then the rest by distance
from the map centre.

## Search and saved places

`/` or the search button ([site-search-box.tsx](site-search-box.tsx),
[site-search.ts](site-search.ts)) matches case- and accent-insensitively across
launch names, English names, regions, countries (`st`/`mt` expanded), saved
point names and towns. Paste decimal coordinates (`45.81, 6.25`), degrees,
minutes and seconds, a `geo:` URI or a map link containing coordinates.

Name matches in view lead, followed by other name matches, towns and launches
within 40 km of them, region or country matches, then mid-word matches. With no
match, names one letter off a long word appear.
[The launch directory](../launches/launch-directory.tsx) uses the same index
and appends nearby launches after all matching sites.

Before typing, the box lists saved places, recently opened launches, launches
nearest the map center, and launches nearest the user. Favourites pair the map's
native surface wind with gusts from the displayed hour's visible-site batch.
A dash marks a missing reading.

Starred non-launch points rename in place and estimate facing sectors from basemap DEM tiles
([site-facing.ts](site-facing.ts)). An open point serializes as
`site=<lat>,<lon>` in the URL.

## Tile build and delivery

- [scripts/sites.ts](../../../../../scripts/sites.ts) reads Copernicus GLO-30
  terrain ([site-terrain.ts](../../../../../scripts/site-terrain.ts), cached in
  `output/site-terrain.json`) to fill missing, placeholder, or > 100 m
  below-ground altitudes (converting US foot values; manual fixes live in
  `ALTITUDE_CORRECTIONS`).
- Wind sectors come from source tables, parsed text/OSM orientation tags, or
  steepest terrain fall (labelled "(from terrain)"). Adjacent sectors to a good
  direction count as possible (45° cross-slope) unless the source table already
  names a possible sector.
- Output writes z6 Web Mercator tiles to `public/sites/<hash>/`, `index.json`,
  [the shared version and digest](../../../../../packages/client/src/site-version.ts),
  and the tile bitmaps [site-tiles.ts](site-tiles.ts) and
  [site-squares.ts](../../../../../packages/client/src/site-squares.ts). Named
  links load one of 16 [slug shards](site-slug.ts) before the full search index
  arrives.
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
