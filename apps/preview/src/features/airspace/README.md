# Airspace

[openAIP](https://www.openaip.net) airspace (CC BY-NC 4.0) as vector tiles. The map, the
charts, the point card and the API's route suggestions read the same ones.

```sh
pnpm airspace:fetch output/airspace/raw    # per-country exports; with OPENAIP_API_KEY, checked against the API
pnpm airspace:build output/airspace/raw output/airspace/next [previous build dir] [--accept-shrink]
```

A record with bad data, or of a type the build does not know, is left out and listed in
the report. Given the previous build, the build stops when a country is missing or too many
areas are gone; `--accept-shrink` lets a checked loss through.

- [`@av/contracts/airspace`](../../../../../packages/contracts/src/airspace.ts) owns the tile format, published limits and conservative bounds.
- [OpenAIP rules](../../../../../scripts/airspace-source.ts) classify records, normalize limits and build labels.

A tile that the release does not list is empty. A listed tile that fails to load leaves its
airspace unknown, which the app shows. Limits are read conservatively: the lowest floor
and the highest ceiling.

To see a build, copy its `tiles/` to `apps/preview/public/airspace/<tag>/` and start the app
with `VITE_AIRSPACE=<tag>`. [Operations](../../../../../docs/operations.md#airspace-data)
publishes it. An offline pack is complete only with the tiles of the deployed tag.

[Airspace delivery](../../../../../docs/research/airspace-delivery.md) compares these files
with a single archive.
