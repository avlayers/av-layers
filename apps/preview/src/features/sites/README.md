# Flying sites

Paragliding and hang-gliding launches drawn as map POIs. A map click at z8 and
above opens the point at the nearest launch within 24 px (at most 2 km);
Alt- or Shift-click keeps the clicked point.

```sh
pnpm sites:build path/to/sites.json   # flying-site-collection, schema 2
```

[scripts/sites.ts](../../../../../scripts/sites.ts) writes one asset per source,
keeping takeoff, towing and training launches (and top-landings that are also
takeoffs) and dropping rows with two or fewer decimals on both axes.
[site-catalog.ts](site-catalog.ts) loads them after the map first settles;
[sites-layer.ts](sites-layer.ts) draws them and owns the snap. The
[catalog test](site-catalog.test.ts) holds both assets to 220 KB gzip.

| Asset | Source | Licence |
| --- | --- | --- |
| [sites-paraglidingearth.json](sites-paraglidingearth.json) | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| [sites-openstreetmap.json](sites-openstreetmap.json) | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

Each asset keeps its own source's rows and licence, outside the project's
AGPL code licence and its CLA. The map credits both sources.
