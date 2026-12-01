# Flying sites

Paragliding and hang-gliding launches drawn as map POIs in each theme's
`siteMarker` colour: dots from z8, wing icons from z10, names from z11. A click at z8 and above opens the point at the nearest launch within
24 px (36 px on touch screens), at most 2 km away, and the card names it.
Alt-click keeps the clicked point.

```sh
pnpm sites:build path/to/sites.json   # flying-site-collection, schema 2
```

[scripts/sites.ts](../../../../../scripts/sites.ts) writes one file per z6 Web
Mercator tile that has launches to `public/sites/<content hash>/`, and the
tile index [site-tiles.ts](site-tiles.ts). [sites-layer.ts](sites-layer.ts)
asks for the tiles around the view at start and after each move at z5 or
closer, and adds each tile's launches to the map as it arrives;
[site-catalog.ts](site-catalog.ts) fetches, decodes and searches them. Their
transfer budget is in [serving budgets](../../../../../docs/serving-budgets.md).

Each tile holds one section per source, under that source's licence:

| Section | Source | Licence |
| --- | --- | --- |
| `pge` | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| `osm` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

The map credits both sources.
