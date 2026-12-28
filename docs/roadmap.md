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

The public entry point is [www.windmark.app](https://www.windmark.app/), with v1
at `/` and the redesign, v2, at `/v2/`.
[The comparison](https://github.com/avlayers/av-layers/issues/1583) informs the
owner's choice of default; [the swap](swap.md#before-the-swap) lists what v2 still needs.
[Apex routing](https://github.com/avlayers/av-layers/issues/691) tracks bare-domain
links.

## Next

[P2 · Post-launch](https://github.com/avlayers/av-layers/issues?q=is%3Aissue+is%3Aopen+label%3A%22P2%3Apost-launch%22)

- **Choosing a site.** Compare
  [live observations](https://github.com/avlayers/av-layers/issues/299)
  with the forecast, account for [run age and lead time](https://github.com/avlayers/av-layers/issues/1078)
  and improve the [launch page](https://github.com/avlayers/av-layers/issues/1034).
- **Reading the map.** Review [hazard marks](https://github.com/avlayers/av-layers/issues/1022)
  and [layer selection](https://github.com/avlayers/av-layers/issues/1029).
  The online [Ridge Field](research/ridge-lift.md) needs
  [flight-track calibration](https://github.com/avlayers/av-layers/issues/1149)
  and [offline tiles](https://github.com/avlayers/av-layers/issues/1008).
- **Crossing a ridge.** [Test finer terrain](https://github.com/avlayers/av-layers/issues/1513)
  within the offline budget after correcting
  [which pixels count along a route](https://github.com/avlayers/av-layers/issues/1512)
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

1. **Sample flags are full**: all bits in
   [`layers.ts`](../packages/contracts/src/layers.ts) are assigned; new flags go
   on `/profile` metadata or a dedicated channel.
2. **Map-data field slots are bounded**: new map fields must keep HRDPS frames
   within the descriptor cap
   ([`wind-data.ts`](../packages/contracts/src/wind-data.ts)) and RRFS builds
   within the [numeric byte budget](../apps/batch/src/capacity.ts).
3. **`apps/api` serves immutable builds**: live observations, nowcasts, and
   airspace use separate Workers or static assets and never mutate published
   builds, `?run=` links, or [offline packs](decisions/0006-service-worker.md).
4. **Static terrain stays static**: time-invariant 90 m DEM properties and the
   ridge response tiles ([ADR 0009](decisions/0009-ridge-tiles-are-r2-objects.md))
   live in reusable `terrain/` assets or client shaders.
5. **Startup JS stays flat**: new diagnostics load as lazy chunks under
   [preview budgets](preview-performance.md) and
   [ADR 0002](decisions/0002-libraries-and-kept-infrastructure.md).
