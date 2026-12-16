# Glide reach

Computes terrain glide reach from a launch, wing settings, and the selected
forecast hour.

```sh
pnpm exec vitest run --project unit apps/preview/src/features/glide
```

[glide-wiring.ts](../../app/glide-wiring.ts) lazy-loads [glide.tsx](glide.tsx)
with the forecast clock, terrain/wind readers, and navigation callbacks.
[glide-model.ts](glide-model.ts) and [glide-wind.ts](glide-wind.ts) run in pure
Node without DOM or network.

## Pilot workflow

Tap the wing icon beside the save star on the
[point card](../point/point-card.tsx) (or **Glide leg** on a route turnpoint).
Drag either pin, tap the map to pin a landing, or right-click to move launch.

| View | Question | Display |
| --- | --- | --- |
| Still air | Where does terrain cut off the glide? | Arrival height above ground |
| Forecast | How does the selected hour affect the landing? | Arrival, duration, track, and profile |
| Compare | Which destinations cross my minimum in wind? | Lost, both, gained, and pin delta |

- **Wing settings**: adjust glide ratio, airspeed, **Min arrival**, and
  **Extra sink**. Hour bars use [glide-scale.ts](glide-scale.ts) (amber stripes
  for shortfall, grey stripes for unreachable, blank for missing).
- **Profile**: hover, drag, or use arrow keys for clearance, elevation, flight
  altitude, wind, and ground speed. **Low point** jumps to the tightest interior
  dip.
- **Route handoff**: **Route** sends the track to the route planner at the
  selected hour and speed; **Back to route** restores geometry, hour, speed, and
  undo stack.

## Calculation

- **Terrain** ([glide-terrain.ts](glide-terrain.ts)): shares the route DEM
  cache. Covers a 24 km square on a 40 m grid from up to four base tiles plus
  four finer launch tiles.
- **Reach** ([glide-model.ts](glide-model.ts)): starts 10 m AGL (default 8:1,
  36 km/h); first 80 m favour steepest downhill headings. Evaluates 16 headings
  with wind-triangle ground speed and sink = airspeed / glide ratio + extra
  sink. Instantaneous turns, discrete headings, and one altitude per cell.
- **Wind** ([glide-forecast.ts](glide-forecast.ts)): samples 11 overview levels
  (10–4,000 m AGL) on a 17 × 17 lattice at 1.5 km spacing. Below 10 m uses
  surface wind; missing 20 m interpolates 10 m and 100 m.
- **Inspection** ([glide-view.ts](glide-view.ts)): traces the track to the
  exact pin every <= 20 m against cached DEM and local wind. Uses one forecast
  instant across the descent; vertical air motion, gusts, rotor, and obstacles
  are excluded.

## Performance and validation

- Launch drags preview at 80 m with shifted cached wind and refresh on release;
  landing drags reuse the solved grid. [glide-reach.worker.ts](glide-reach.worker.ts)
  retains terrain across hours and runs only the latest queued hour. Contours
  trace after 120 ms idle.
- [glide-hours.ts](glide-hours.ts) warms hour marks after 250 ms at a fixed pin
  (nearest visible hours first, skipped on constrained networks, <= 32 wind
  fields / ~0.8 MB).

Benchmarks (Chromium, M4 Max, 15 Dec 2026 12Z ICON-EU):

- Cold hour at Forclaz: 14,482 B metadata, 5,120 B surface wind, 51,200 B
  10-level pack.
- Median full solve + raster (Forclaz/Brévent): 3–6 ms at +10 m, 17–28 ms at
  +1,000 m.
- 40-step touch drags and warmed 390 × 844 scrub: zero external requests,
  16.7 ms p95 frame interval, 11 ms p95 launch preview.

Open validation targets: native-column wind comparison, high-resolution ridge
clearance benchmarks, simplified-leg terrain checks, low-end phone memory/paint
budgets ([serving budgets](../../../../../docs/serving-budgets.md)), and
recorded-fixture parity across map, hour bars, and inspector.
