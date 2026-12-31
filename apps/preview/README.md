# `@av/preview`

The web app in front (v1): the forecast map with its routes, glides and offline areas,
and a page for every launch. [v2](../web/README.md) replaces it at
[the swap](../../docs/swap.md).

```sh
pnpm dev                                                         # with a local API on a synthetic forecast
AV_API_BASE=http://127.0.0.1:8787 pnpm --filter @av/preview dev  # with another API
```

`VITE_AIRSPACE` names the [airspace release](src/features/airspace/README.md),
`VITE_SATELLITE_TILES` the [imagery Worker](../tiles/README.md). A build without them
leaves out the switches. The dev server runs the imagery Worker at `/tiles/`. Set
`VITE_OFFLINE_FIXTURE=true` when the API serves the synthetic forecast; `pnpm dev` does.

The build targets Safari 17.4, Chrome 116 and Firefox 124.
[Preview performance](../../docs/preview-performance.md) owns the size and speed
budgets.

## Pages

- `/` is the map. An address without a view reopens the last one.
- `/launches` lists the launches and `/launches/<slug>` shows one. Neither loads the
  map library. [Launch page jobs](../../docs/research/launch-workflows.md) lists what
  pilots need from them.
- `/windgram-fixtures.html` shows example charts.

An open forecast stays on its build. The app looks for a newer run, a correction or a
rollback every five minutes.

## Guides

- [Design system](DESIGN.md): styles, state, and how views, commands and models divide
  the work
- [Glide reach](src/features/glide/README.md)
- [3D route & launch view](src/features/route/route-3d-view.tsx)
- [Flying sites](src/features/sites/README.md)
- [Airspace](src/features/airspace/README.md)
- [Map themes](src/themes/README.md)
- [Offline packs](../../docs/preview-performance.md#offline-packs)

## Add a map layer

- **A scalar field:** give it a `scalar` record in `LAYER_RECORDS`, a glyph in
  `FIELD_GLYPHS` and a place in `EXTRA_LAYERS`.
- **Another kind of layer:** implement `MapChannel`, follow the displayed hour, and
  lease memory that stays from `PreparationBudget`.
