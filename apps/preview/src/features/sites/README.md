# Flying sites

Paragliding and hang-gliding launches drawn as map POIs in each theme's
`siteMarker` colour: dots from z8, wing icons from z10, names from z11. A
click at z8 and above opens the point at the nearest launch within 24 px
(36 px on touch screens), at most 2 km away, and the card names it. Alt-click
keeps the clicked point.

The search button on the right rail (or `/`) finds a launch by name: every
typed word must be in the name, ignoring case and accents. Launches inside
the map view come first, then the rest; within each, launches whose words
start with the typed ones lead, then the nearest to the map centre. A coordinate pair such as `45.81, 6.25` opens that point. Before
typing, it lists the launches last opened from search and those nearest the
map centre. Choosing a launch moves the map to it, zooming in until names
show, and opens its forecast. While the open point is a named launch the URL
carries `site=<lat>,<lon>`, and a link with it opens that launch's forecast.

```sh
pnpm sites:build path/to/sites.json   # flying-site-collection, schema 2
```

[scripts/sites.ts](../../../../../scripts/sites.ts) writes one file per z6 Web
Mercator tile that has launches to `public/sites/<content hash>/`, the named
launches of every tile with their country codes as `index.json` beside them,
and the tile index [site-tiles.ts](site-tiles.ts). [sites-layer.ts](sites-layer.ts)
asks for the tiles around the view at start and after each move at z5 or
closer, and adds each tile's launches to the map as it arrives;
[site-catalog.ts](site-catalog.ts) fetches, decodes and searches them. It
loads `index.json` when the pointer or focus reaches the search button;
until it arrives, search covers the loaded tiles.
[site-search.ts](site-search.ts) ranks names and
[site-search-box.tsx](site-search-box.tsx) is the box. Their transfer budget is in [serving budgets](../../../../../docs/serving-budgets.md).

Each tile and the index hold one section per source, under that source's licence:

| Section | Source | Licence |
| --- | --- | --- |
| `pge` | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| `osm` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

The map credits both sources.
