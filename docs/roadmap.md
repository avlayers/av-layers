# Roadmap

[Open issues](https://github.com/avlayers/av-layers/issues) own priorities,
dependencies and completion. The [issue convention](issues.md) defines the
labels. The [pilot workflows](pilots.md) explain which decisions each change
should help.

## Now

| Live queue | Focus |
|---|---|
| [P0 · Launch blockers](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3A%22P0%3Alaunch-blocker%22) | Correct XC estimates, airspace limits and hazard flags. Reach the app from the bare domain. |
| [P1 · Pre-launch](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3A%22P1%3Apre-launch%22) | Keep routes, offline packs, shared links and MCP answers on the right forecast and hazard rules. Compare both web apps. |

[The comparison](https://github.com/avlayers/av-layers/issues/1583) informs the
owner's choice of default; [the swap](swap.md#before-the-swap) lists what v2
still needs. [Apex routing](https://github.com/avlayers/av-layers/issues/691)
tracks bare-domain links.

## Next

[P2 · Post-launch](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3A%22P2%3Apost-launch%22)

- **Choosing a site.** Compare
  [live observations](https://github.com/avlayers/av-layers/issues/299)
  with the forecast, account for [run age and lead time](https://github.com/avlayers/av-layers/issues/1078)
  ([study](research/auto-wrf.md)) and improve the [launch page](https://github.com/avlayers/av-layers/issues/1034).
- **Reading the map.** Review [hazard marks](https://github.com/avlayers/av-layers/issues/1022)
  and [layer selection](https://github.com/avlayers/av-layers/issues/1029).
  The online [Ridge Field](research/ridge-lift.md) needs
  [flight-track calibration](https://github.com/avlayers/av-layers/issues/1149)
  and [offline tiles](https://github.com/avlayers/av-layers/issues/1008).
- **Crossing a ridge.** [Test finer terrain](https://github.com/avlayers/av-layers/issues/1513)
  within the offline budget
  ([measurements](research/route-terrain.md#ridge-crossings)).
  Repeat the [3D display check](research/route-terrain.md#3d-display-check) when changing DEM sources.
- **Revisiting a forecast.** Bring [yesterday's runs](https://github.com/avlayers/av-layers/issues/1043)
  to the Clock; the [MCP tools](../apps/mcp/README.md) already read past days at
  named launches. Extend the tools to
  [more pilot questions](https://github.com/avlayers/av-layers/issues/1187).
- **Delivery.** Track [airspace](https://github.com/avlayers/av-layers/issues/405),
  [API and release work](https://github.com/avlayers/av-layers/issues/401)
  and [performance](https://github.com/avlayers/av-layers/issues/908).

## Later

[P3 · Later](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3A%22P3%3Alater%22)

- **Research.** Validate a [ridge launch-fit tier](https://github.com/avlayers/av-layers/issues/332)
  against crest stations. Study [surface physics](https://github.com/avlayers/av-layers/issues/336),
  [fine-scale climb](https://github.com/avlayers/av-layers/issues/333)
  and [forecast derivations](https://github.com/avlayers/av-layers/issues/400).
- **Coverage.** Evaluate [ICON-D2 and ICON over Southern Africa](https://github.com/avlayers/av-layers/issues/298),
  [finer WRF over Armenia](https://github.com/avlayers/av-wrf/issues/64)
  (on hold for an owner cost call),
  [global address search](https://github.com/avlayers/av-layers/issues/445)
  and [live station markers](https://github.com/avlayers/av-layers/issues/446).
- **Operations.** Plan [archive calibration and replay](https://github.com/avlayers/av-layers/issues/300)
  and [independent health alerts](https://github.com/avlayers/av-layers/issues/615).

## Constraints

1. **Sample flags are full.** A new flag goes on `/profile` metadata or into a channel of its own.
2. **Map data is full.** Sea-level pressure took the last field HRDPS fits into `WIND_FRAME_LIMIT`
   (32,584 of 32,768 B by the capacity estimate, which counts every field for every model): a new field needs that limit raised, and RRFS still has to fit `BUILD_BUDGETS`.
3. **Published builds never change.** Observations, nowcasts and airspace come from other Workers
   or static files, so `?run=` links and [offline packs](decisions/0006-service-worker.md) hold.
4. **Terrain is stored once.** What does not change with the hour, such as the
   [ridge tiles](decisions/0009-ridge-tiles-are-r2-objects.md), is a reusable file or a shader.
5. **The first load stays its size.** A new tool loads when it is opened, inside its
   [cap](preview-performance.md#bundle-caps).
