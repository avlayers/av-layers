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
- [`@av/forecast/sample-pack`](src/sample-pack.ts): sparse block-shard layouts
  and bounded point-query range plans.

## Frame derivation

- `deriveFrame` returns `{ values: Float32Array, flags: Uint8Array }` per
  requested layer, deriving both lift layers in one column pass and gating
  daylight via [`@av/solar`](../solar/README.md) (`daylightOnly: false` disables
  gating).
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
  bytes (`byteLength`, `workspaceBufferBytes`, `daylightBufferBytes`,
  `workspaceObjectBudgetBytes`) for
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
