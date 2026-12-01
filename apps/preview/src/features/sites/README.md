# Flying sites

Paragliding and hang-gliding launches drawn as map POIs: dots from z8, names
from z11. A click at z8 and above opens the point at the nearest launch within
24 px (36 px on touch screens), at most 2 km away, and the card names it.
Alt-click keeps the clicked point.

```sh
pnpm sites:build path/to/sites.json   # flying-site-collection, schema 2
```

[scripts/sites.ts](../../../../../scripts/sites.ts) writes one asset per source
with launch names and coordinates. [sites-layer.ts](sites-layer.ts) loads them
the first time the map rests at z7 or closer, draws them, and owns the snap;
[site-catalog.ts](site-catalog.ts) decodes and searches them. Their transfer
budget is in [serving budgets](../../../../../docs/serving-budgets.md).

| Asset | Source | Licence |
| --- | --- | --- |
| [sites-paraglidingearth.json](sites-paraglidingearth.json) | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| [sites-openstreetmap.json](sites-openstreetmap.json) | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

Each asset carries its source's licence. The map credits both sources.
