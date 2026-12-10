# Flying sites

Paragliding and hang-gliding launches drawn as map POIs in each theme's
`siteMarker` colour: dots from z6, growing as the map zooms in, wing icons
from z10, names from z11. A
click at z8 and above opens the point at the nearest launch within 24 px
(36 px on touch screens), at most 2 km away, and the card names it. Alt-click
keeps the clicked point.

While the wind layer is on, launches with known wind directions read the
ground wind of the hour on screen ([launch-fit.ts](launch-fit.ts) holds the
rules): a green disc for a good direction, a green ring for a possible or
terrain-estimated one or a launch gust from 30 km/h, faded for a tailwind,
strong wind, a launch gust from 36 km/h, rough air aloft or lee 750 m up. The
launch gust is the star rating's: the hazard batch's `wind-gust-10m` less an
interval maximum's excess; until it arrives a launch is at best a ring, so its
arrival can only promote a ring to a disc (builds without the hazard layers keep
the mean-wind fit). Where the build stores the gust as a map field, every launch
in view also reads it from the field's native cells ([launch-gust.ts](launch-gust.ts),
loaded on first use): the batch's cells and weights, each cell at the top of its
storage step, so the map never marks a launch greener than the batch would. A
contributing cell that is not valid (a coastal or domain-edge halo, an unloaded
or masked tile), a coarser level or a point past the build's bounds reads
nothing and leaves the launch to the batch. Until the hour's map gust lands,
fails or times out (2.5 s from the hour's wind, 8 s at most),
launches without a batch gust stay plain. Its chunks have their own 2 MiB cache (emptied with the map's),
so they evict only older gust chunks; a zoom or a pan past the loaded box reads
again only where a launch in view reads nothing. Calm wind, all-round launches and unknown directions stay plain. Red rings mark same-hour gust, rain and storm hazards; grey rings mark unevaluated hazards. [site-hazards.ts](site-hazards.ts) reads one bounded batch of visible launches nearest the map centre after it settles. Search rows carry the same green mark (faded when off) and the same hazard glyph or unevaluated ring.

The search button on the right rail (or `/`) finds launches, ignoring case
and accents. Every typed word must be in the launch's name, its English
name, or its region or country; `st` and `mt` also stand for their long
forms. Results come in this order, each run nearest first:

1. names with every word at the start of a name word, those in the map view first, whole words before longer ones;
2. for a town's whole name or four letters of it, the launches within 40 km of that town, measured from it;
3. launches matched through their region or country;
4. names holding a word mid-word.

When nothing matches, names one letter off a typed word of six letters or
more are offered as similar. A coordinate pair such as `45.81, 6.25` opens
that point. Each row shows the launch's region, country and altitude, and
starts with its wing: a green disc or ring where the map marks the launch for
the hour on screen, and that hour beside the first group holding one. Before typing, the box lists the saved places (launches and starred points), the
named launches last opened and those nearest the map centre, and a last row
lists those nearest the user. A typed query also matches saved points by name;
saved point rows show a star where launches show a wing. Choosing a site moves
the map to it, zooming in until names show, and opens its forecast. The star
button on the point card and Windgram saves any launch or map point on the
device under `av.places.v1` ([saved-places.ts](saved-places.ts), migrating
`preview-favorite-sites`). Saved places draw as stars at every zoom (a saved
launch keeps its wing with a corner star badge from z10) and snap clicks at any
zoom. Starred points without a launch default to their coordinates, rename in
place on the card, and estimate facing wind sectors from the basemap's DEM tiles
([site-facing.ts](site-facing.ts)). The details of the Windgram card of a named
launch show the wind directions it takes and a link to its ParaglidingEarth
page. While the open point is a named launch or saved place the URL carries
`site=<lat>,<lon>`, and a link with it opens that point's forecast.

Ridge lift (unwired, no UI yet): [ridge-terrain.ts](ridge-terrain.ts) reads a launch's face, slope, relief and crest
from at most two Terrarium tiles, for 30–400 m escarpments, ridges, dunes and coastal cliffs with the pin near the top;
[ridge-lift.ts](ridge-lift.ts) judges an hour on the model wind at crest height through the lift band, sharing
`launchOff` with the map disc. Both hold their thresholds.
`pnpm ridge:validate sites` checks the descriptor at a fixed test set against GLO-30;
`pnpm ridge:validate hindcast --start <date> --end <date>` runs the rule on Open-Meteo historical forecasts there
([ridge-validate.yml](../../../../../.github/workflows/ridge-validate.yml) runs both on dispatch).

```sh
# flying-site-collection (schema 2), Natural Earth 1:10m admin-1 and populated places
pnpm sites:build sites.json ne_10m_admin_1_states_provinces.geojson ne_10m_populated_places_simple.geojson
```

The build reads Copernicus GLO-30 terrain around each launch
([site-terrain.ts](../../../../../scripts/site-terrain.ts), which holds the
thresholds), keeping it in `output/site-terrain.json` for the next run. A launch
takes the terrain's altitude at its pin where the source has none, a placeholder,
or one over 100 m under that ground (a landing's height, or a pin on the summit
above the launch; tow and paramotor fields excepted). A US ParaglidingEarth height
that is the ground's in feet is read as feet. A source height above the ground
stays, since a pin dropped in the valley is the likelier slip; a pin down the
slope that agrees with a wrong height is fixed by hand in `ALTITUDE_CORRECTIONS`
([scripts/sites.ts](../../../../../scripts/sites.ts)). Wind directions come from
the source's table, else its written directions and OpenStreetMap orientation
tags (O is east in German, Dutch and Scandinavian regions and west in Romance
ones), else the sectors where the ground falls away steeply from the launch,
near the steepest fall. The card marks the last as "(from terrain)". Every sector beside a good one
counts as at least possible, since a launch takes wind up to 45° across its slope.

[scripts/sites.ts](../../../../../scripts/sites.ts) writes one file per z6 Web
Mercator tile that has launches to `public/sites/<content hash>/`, with each
launch's wind directions and source id; the search index `index.json` beside
them; and the tile index [site-tiles.ts](site-tiles.ts). The search index
holds every named launch with its region, altitude and English name, the
region table, and the towns near a launch. [sites-layer.ts](sites-layer.ts)
asks for the tiles around the view at start and after each move at z5 or
closer, and adds each tile's launches to the map as it arrives;
[site-catalog.ts](site-catalog.ts) fetches and decodes them. It
loads `index.json` when the pointer or focus reaches the search button;
until it arrives, search covers the loaded tiles by name.
[site-search.ts](site-search.ts) ranks results and
[site-search-box.tsx](site-search-box.tsx) is the box. Their transfer budget is in [serving budgets](../../../../../docs/serving-budgets.md).

Each tile and the index hold one section per source, under that source's licence:

| Section | Source | Licence |
| --- | --- | --- |
| `pge` | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| `osm` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

The map credits both sources. Regions and towns come from [Natural Earth](https://www.naturalearthdata.com/) (public domain), in the index's own `regions` and `places` tables.
