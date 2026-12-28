# Glide reach

Computes terrain glide reach from a launch, wing settings, and the selected
forecast hour.

```sh
pnpm test apps/preview/src/features/glide
```

[glide-wiring.ts](../../app/glide-wiring.ts) lazy-loads [glide.tsx](glide.tsx)
with the forecast clock, terrain/wind readers, and navigation callbacks.
[glide-model.ts](glide-model.ts) and [glide-wind.ts](glide-wind.ts) run in pure
Node without DOM or network.

Open **Glide** on the [point card](../point/point-card.tsx) or **Glide leg**
on a route turnpoint. Choose **Still air** or **Forecast**, then pin an
arrival to inspect the track. From the point card, **Route** sends a reachable
track to the planner. **Glide leg** offers **Back to route**. The header opens
the [3D view](../snowglobe/README.md) and shares the glide.

## Calculation

Method, defaults and terrain clearance: [science](../../../../../docs/science.md#glide-reach).

- **Terrain** ([glide-terrain.ts](glide-terrain.ts)): shares the route DEM
  cache.
- **Reach** ([glide-model.ts](glide-model.ts)): heading sweep with wind-triangle
  ground speed and sink = airspeed / glide ratio + extra sink. Instantaneous
  turns, discrete headings, and one altitude per cell.
- **Wind** ([glide-forecast.ts](glide-forecast.ts)): samples overview levels on
  a lattice around the launch. The [key](glide-panel.tsx) flags **Wind gap**
  for incomplete wind and distinguishes small positive reach from zero.
- **Inspection** ([glide-view.ts](glide-view.ts)): traces the track to the
  exact pin against cached DEM and local wind, using one forecast instant across
  the descent.
- **3D** ([glide-flight.ts](glide-flight.ts)): the dashed track follows the
  mesh. The solid flight and arrival drop use the profile's MSL samples.
  Missing terrain, a ground intersection, a discrepancy over the 50 m low
  threshold or an apparent reversal of the arrival warning hides the flight.
  Fit keeps the bearing. On a short phone screen the switch pivots around
  the exposed map above the sheet. It can reframe hidden pins. A manual
  tilt keeps the chosen view. Fit leaves space for the arrival badge beside
  the controls. On the smallest screens scroll the panel for the profile
  and margin. Right-click or hold on the map to move launch.
  Drag either pin with one finger. A second finger cancels the edit and
  controls the map. Clock stars and cautions follow the committed launch.
- **Hours** ([glide-hours.ts](glide-hours.ts)) marks launch hazards and the
  selected arrival. [Forecast](glide-forecast.ts) loads wind and warms other
  hours for a settled pin. Still air skips that download.
- **Worker** ([glide-reach.worker.ts](glide-reach.worker.ts)): retains terrain
  across hours and runs only the latest queued hour.

Open validation targets: native-column wind comparison, high-resolution ridge
clearance benchmarks, simplified-leg terrain checks, low-end phone memory/paint
budgets ([serving budgets](../../../../../docs/serving-budgets.md)), and
recorded-fixture parity across map, hour bars, and inspector.
