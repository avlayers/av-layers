# Flying sites

Paragliding and hang-gliding launches on the map and in search, rated against the wind
of the hour.

```sh
# a flying-site-collection (schema 2), then Natural Earth 1:10m admin-1 and populated places
pnpm sites:build sites.json ne_10m_admin_1_states_provinces.geojson ne_10m_populated_places_simple.geojson
```

The build writes a tile per map square and one search index, under a hash of their
content. A tile holds all a point card needs, altitude included; the app reads the index
only for search and the launch pages, a launch's own page once its forecast is up. Both
maps check the [tile inventory](../../../../../packages/client/src/site-inventory.ts)
before requesting a square. Copernicus GLO-30 fills in an altitude that is missing or more than 100 m below
the ground, and the wind sectors of a launch whose source names none. The app marks those
sectors as taken from terrain. Finer surveys [changed too little](../../../../../docs/research/launch-terrain.md)
to replace it.

A launch that is closed, or bars paragliders, has no wind sectors. Its pin and forecast
stay.

A launch page's address comes from the launch's name and region. When a build changes it, the
old address goes into [site-slug-aliases.json](../../../../../scripts/site-slug-aliases.json)
and redirects to the new one for as long as the launch stays at the same point.

## Launch wind fit

Weather comes first, also with the wind layer off. A known hazard shows a red triangle,
closer in a red `!`. Missing weather shows a grey ring, closer in a broken `?`.

With the wind on, launches that pass are rated by direction, gust and the wind 750 m up:

- **Green disc:** good direction, gust under 30 km/h.
- **Green ring:** possible direction, one taken from terrain, or a gust from 30 to under
  36 km/h.
- **Faded:** tailwind, strong wind, gust of 36 km/h or more, rough air aloft, or lee.
- **Plain:** calm, any direction works, no known direction, or a gust still loading.

## Licences

Each tile and index keeps its sources in separate sections:

| Section | Source | Licence |
| --- | --- | --- |
| `pge` | [ParaglidingEarth](https://www.paragliding.earth/) | [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |
| `osm` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

Regions and towns come from
[Natural Earth](https://www.naturalearthdata.com/) (public domain).
