# Glide reach

Glide computes terrain reach from a launch, wing settings and the selected forecast hour.

```sh
pnpm exec vitest run --project unit apps/preview/src/features/glide
```

[App wiring](../../app/glide-wiring.ts) loads [Glide](glide.tsx) on first use. It supplies the forecast clock, terrain and wind readers, and navigation callbacks. [Reach](glide-model.ts) and [vector sampling](glide-wind.ts) accept plain inputs and run without the app, DOM or network.

## Pilot workflow

Tap the wing beside the save star on the [point card](../point/point-card.tsx). Drag either pin. Tap the map to pin a landing. Clear it to inspect by hover. Right-click moves launch.

| View | Question | Display |
| --- | --- | --- |
| Still air | Where does terrain cut off the glide? | Arrival height above ground |
| Forecast | How does the selected hour affect the landing? | Arrival, duration, track and profile |
| Compare | Which destinations cross my minimum in wind? | Lost, both, gained and the change at the pin |

Open **Wing**. Set **Min arrival** to 200 m, scrub the existing hour and day controls, then try **Extra sink** at +0.5 m/s. The minimum filters destinations. Solid hour bars use the [arrival scale](glide-scale.ts). Stripes mark a shortfall in amber or an unreachable pin in grey. Blank hours lack a result.

Hover, drag or use arrow keys on the profile to read local clearance, ground elevation, flight altitude, wind and ground speed. **Low point** jumps to the tightest interior dip below the orange tick. Tap the wing or arrival value to open the corresponding forecast. Closing it resumes Glide.

**Route** copies the selected track's endpoints and major bends into the planner at the selected hour and wing speed. Closing the planner resumes Glide. A turnpoint's **Glide leg** opens the next leg, or the incoming leg at the goal. **Back to route** restores geometry, hour and speed. The route session retains the undo stack while the leg is open.

## Calculation

- [Terrain](glide-terrain.ts) shares the route DEM cache. The 24 km square uses up to four base tiles plus four finer tiles around launch. The 40 m grid sets the computational spacing. Source detail varies with latitude and tile availability.
- [Reach](glide-model.ts) starts 10 m above ground at 8:1 and 36 km/h. The first 80 m favour the steepest downhill headings on a slope. Sixteen tracks account for headwind, tailwind and the airspeed needed to hold course in crosswind. Each step loses height at airspeed divided by glide ratio plus any extra sink. Turns are instantaneous. Discrete headings can miss bearings in strong wind. Retaining one altitude per cell can miss alternatives in shear.
- [Wind](glide-forecast.ts) samples the production overview at 11 levels from 10 to 4,000 m AGL on a 17 × 17 lattice. The 1.5 km spacing resamples the source forecast. Each departure reads both vector components at its position and height over terrain. Below 10 m the surface wind holds. Missing 20 m vectors use the 10 and 100 m pair when available. Other gaps block the affected steps.
- [Inspection](glide-view.ts) follows the chosen track to the exact pin, recomputing ground speed for the final bearing. It checks the cached DEM and track feasibility in the local wind every 20 m or closer. A ridge, missing wind or an untrackable heading can reject the track inside a coloured cell. The hour bars use the same check. A low pass can coexist with a large arrival margin.
- One forecast instant covers the descent. Ground speed holds across each 40–89 m step, which can bias the result in steep wind shear. Vertical air motion, gusts, rotor, obstacles and landing suitability are outside the calculation. Extra sink is a uniform sensitivity input. Arrival by hour measures glide reach alone.

## Cost and validation

Launch drags use cached terrain at 80 m and the previous wind field shifted to the moving pin. Release refreshes both. Landing drags reuse the solved grid. A [worker](glide-reach.worker.ts) keeps terrain between hours and transfers the full result. Only the newest waiting hour runs next. The map traces the contour after 120 ms idle. The selected hour gets its mark only when the wind field and completed solve match the request.

[Hour marks](glide-hours.ts) start after 250 ms at a fixed pin. One background worker solves to that pin, nearest visible hours first. The shared scheduler and cache own tile requests. Constrained networks skip warming. Up to 32 local wind fields use about 0.8 MB. Changing the arrival minimum reuses the solves.

Measurements used Chromium on an M4 Max and the 15 Dec 2026 12 UTC ICON-EU run.

- At Forclaz a cold hour read 14,482 bytes of metadata, 5,120 bytes of surface wind and 51,200 bytes for the other ten levels in one pack. Tile boundaries and pack availability change the count.
- At Forclaz and Brévent the median full solve plus raster took 3–6 ms at +10 m and 17–28 ms at +1,000 m across three hours. These timings exclude network, worker scheduling and map rendering.
- Two 40-step touch drags of the landing and launch made zero external requests. Their p95 frame intervals were 16.7 ms. The launch preview took 11 ms at p95.
- A warmed touch scrub at 390 × 844 issued zero forecast requests. The p95 frame interval was 16.7 ms. Each sampled pin matched the selected hour.
- At 36 km/h, 8:1 gives 1.25 m/s sink. Adding 0.5 m/s gives 1.75 m/s, equivalent to 5.7:1 at that speed. Changing airspeed scales the ratio term and leaves extra sink fixed.

## Further validation

1. Compare wind vectors against native columns along alpine and coastal tracks. Quantify arrival changes from forecast cadence, shear, model terrain and the near-surface gap rule. Test time interpolation for long glides.
2. Validate clearance against independent high-resolution transects and measured still-air glides. Include narrow ridges, missing data, below-launch crossings, turn losses and speed-dependent sink. Track false reach and missed reach separately.
3. Check simplified legs against terrain. Define shared state for launch, pin, wing, model run and time, with restore and offline coverage tests.
4. Measure cold and warm input-to-paint, transferred bytes, battery and peak memory on physical low-end phones. Exercise rapid frame changes, drag cancellation, rotation and offline recovery. Keep the [serving budgets](../../../../../docs/serving-budgets.md).
5. Verify map, hour and inspector agreement on recorded fixtures.
