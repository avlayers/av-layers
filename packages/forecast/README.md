# `@av/forecast`

Derives gridded lift, convergence, star-rating, and precipitation fields from
normalized model inputs, samples grids at coordinates, and packs block-indexed
sample files.

```ts
import type { CoverageMask } from '@av/contracts';
import type { NormalizedFrame } from '@av/forecast/inputs';
import { deriveFrame } from '@av/forecast/frame';

export function calculateLift(frame: NormalizedFrame, mask: CoverageMask) {
  return deriveFrame(frame, mask, {
    layers: ['usable-lift-msl', 'usable-lift-agl']
  });
}
```

## Entry points

- [`@av/forecast`](src/index.ts): `resolveProductFrameHours` daylight filter and
  package exports.
- [`@av/forecast/frame`](src/frame.ts): `deriveFrame` whole-grid calculation.
- [`@av/forecast/refinement`](src/refinement.ts): native-to-target weights,
  terrain-column MSL/AGL, and terrain-clearance fallback.
- [`@av/forecast/sampler`](src/sampler.ts): bilinear and nearest-neighbor point
  sampling.
- [`@av/forecast/intervals`](src/intervals.ts): `recoverTrailingWindow` for
  cumulative and run-averaged model fields.
- [`@av/forecast/inputs`](src/inputs.ts): `NormalizedFrame` and its validation.
- [`@av/forecast/direct-scalars`](src/direct-scalars.ts): auxiliary fields each
  layer needs, checked against the source definitions.
- [`@av/forecast/wind`](src/wind.ts): native wind columns, their encoding and
  sampling.

## Frame derivation

- `deriveFrame` returns `{ values: Float32Array, flags: Uint8Array }` per
  requested layer. The default is both native lift layers and precipitation
  when present. Request native diagnostics explicitly. Stars and storm levels
  require `starModel`. Both lift layers share one pass with daylight gating
  via [`@av/solar`](../solar/README.md) (`daylightOnly: false` disables gating).
- `validateNormalizedFrame` checks array dimensions, vertical pressure axes
  (`pressureLevelsHpa` or per-column `pressurePa`), and missingness masks.
- Optional `auxSurface` and `auxLevels` maps carry native diagnostics in
  [`NORMALIZED_INPUTS`](../contracts/src/methods.ts) units, each with its own
  missingness mask.
- Optional caller-owned `diagnostics: { ceilingMslM, buoyancyM2S3, branch }`
  buffers (separate from input and coverage buffers) capture per-cell convective
  top, `w*³ / depth`, and `FRAME_BRANCH` outcomes.

## Terrain columns and clearance

- **Terrain columns** ([terrain-column.ts](src/terrain-column.ts)):
  `preparePackedTerrainColumns` compiles donor slots from
  [`planWholeDomainGrid`](../contracts/src/whole-domain-grid.ts) and returns a
  per-frame `derive` function over sparse DEM offsets. The solver
  [workspace](../soaring/src/column.ts) validates donors and merges their
  environmental profiles. `packedTerrainColumnBudget` reports retained buffer
  bytes, workspace and output allocation for
  [build admission](../../apps/batch/src/capacity.ts).
- **Terrain clearance fallback** ([clearance-cell.ts](src/clearance-cell.ts)):
  when `clearanceFallback: 'unsupported'` is set and a fine cell lies below
  every donor's below-ground bound, `clearanceCell` falls back to same-frame
  native diagnostics. Missing DEM, missing donor levels, or mixed usable-lift
  and no-lift neighbors yield `unavailable`.

Equations live in [science](../../docs/science.md#terrain-columns); output units
and status flags live in [data](../../docs/data.md).

```sh
pnpm test packages/forecast
```

## Wind hazard replay

Compare the [#1022 wind trials](https://github.com/avlayers/av-layers/issues/1022)
on one frame from the local forecast cache or WRF source store.

```sh
pnpm exec tsx scripts/star-wind-study.ts "$model" "$cycle" "$hour" "$source" "$terrainManifest"
```

Use the product's sparse `terrain/prepared/<hash>/manifest.json`. For historical
WRF receipts, append the parent model ID if it changed. The
[runner](../../scripts/star-wind-study.ts) checks `v19` status, score and reason
against `deriveFrame` before varying one rule at a time. The weather and
neighbour passes run for each trial. Night and incomplete cases keep `v19`.

- **`v18Limits`** restores strict single-band hard stops (`44 km/h` gusts,
  `45 km/h` low, ridge and clear wind, `38 km/h` paired column wind) on the
  `v19` height bounds.
- **`gust55`**, **`low55`**, **`ridge60`**, **`noPair`**, and **`C`** vary the
  hard-stop speed thresholds above the `v19` caution floor.
- `gained` and `lost` compare hard warnings against `v19`. `noLift` counts
  `0★` cells among `lost`; `cautions` counts positive scores capped at `½★`;
  `maxCell` locates the highest restored score by native grid index.

### Published profiles

Unzip the issue's attached profiles. The
[profile runner](../../scripts/star-profile-study.ts) downloads fine terrain
tiles from their pinned builds once. Omit the API origin for offline replay.

```sh
pnpm exec tsx scripts/star-profile-study.ts native-profiles.jsonl terrain-cache \
  https://windy-av-api-production.jdorrance.workers.dev > replay.jsonl
```

The 21 December sample uses 35 tiles and four frame descriptors. Keep the cache
through build expiry. Each output line compares hard wind status and wind check
bits on rounded profiles and terrain (including optional surface and level
temperatures when archived). Zero means the wind check cleared. The runner skips
missing inputs and no-lift cases requiring neighbourhood data. Use the full
frame replay for storm precedence, neighbour changes and restored scores.
