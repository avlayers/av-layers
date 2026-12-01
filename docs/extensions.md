# Extending the project

Follow [development](development.md) for setup and
[architecture](architecture.md) for package ownership.

## Configure a model

[models.json](../packages/contracts/config/models.json) owns each model's source
profile, grid, coverage, capabilities, schedule and zoom, with
shared job and worker defaults. Model parallelism is its fixed job cap; the sum
must fit the shared job budget. Set `forecast.window` in the model settings.
An event-driven model uses an empty `execution.schedule` and sets
`forecast.expectedRunsPerDay` for capacity planning. Then run:

```sh
pnpm docs:generate
pnpm capacity --model MODEL
pnpm verify
```

Adding a model with an existing source protocol requires a registry entry and
window settings. Choose its URL template, fields, grid and coverage in the registry.
After changing a grid or coverage policy, generate its native and fine masks:

```sh
pnpm masks:build --model MODEL
uv run --python 3.12 --with shapely==2.1.2 --with pyproj==3.7.2 --with pyshp==2.3.1 \
  python scripts/masks/build_fine_masks.py --model MODEL
```

The hosted workflow prepares its terrain cache. Record source attribution in
[THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt), then verify live acquisition:

```sh
pnpm input:proof --model MODEL --cache-dir .cache/MODEL
```

## Add a source protocol

The [provider registry](../apps/batch/src/providers.ts) binds model settings to
configured [indexed GRIB](../apps/batch/src/indexed-grib/README.md),
[split GRIB](../apps/batch/src/split-grib/README.md) or
[WRF Zarr](../apps/batch/src/wrf-zarr/README.md) factories. A new source format
adds a factory implementing
[ResolvableForecastProvider](../apps/batch/src/provider.ts) and one protocol entry
in that registry. Keep source metadata validation, downloads, decoding, interval
recovery and resource accounting inside the adapter. Test its real encoded data,
normalization and session cleanup.

Physical constants live in [`@av/solar`](../packages/solar/README.md),
[`@av/thermodynamics`](../packages/thermodynamics/README.md), and
[`@av/soaring`](../packages/soaring/README.md); manifests bind their
[method descriptors](../packages/contracts/src/methods.ts).

### Adapter output

Return a [`NormalizedFrame`](../packages/forecast/src/inputs.ts) ordered by
`activeIndices`:

- Units: surface pressure in `Pa`, temperatures in `K`, specific humidity in
  `kg/kg`, terrain and profile heights in `m` MSL, upward
  heat fluxes in `W/m²`, and optional precipitation rate in `mm/h`.
- Vertical coordinate: descending shared `pressureLevelsHpa` for `IsobaricFrame`,
  or per-column `pressurePa` + `missing.pressure` for `ModelLevelFrame`, ordered
  from lowest to highest altitude.
- Intervals: populate `intervals` and use
  [`@av/forecast/intervals`](../packages/forecast/src/intervals.ts) to recover
  trailing means or rates from cumulative source windows.

## Add a scalar calculation

1. Add the layer to `LAYER_REGISTRY` in
   [layers.ts](../packages/contracts/src/layers.ts) with its descriptor and palette.
2. Declare its required inputs and parameters in
   [methods.ts](../packages/contracts/src/methods.ts), extending
   [inputs.ts](../packages/forecast/src/inputs.ts) if new fields are needed.
3. Implement the math in the domain package, map statuses in
   [science.ts](../packages/forecast/src/science.ts), and wire the layer into
   [frame.ts](../packages/forecast/src/frame.ts).
4. Enable the layer in each model config that publishes it, check
   [capacity](../apps/batch/src/capacity.ts) and
   [serving budgets](serving-budgets.md), and run `pnpm docs:generate` and
   `pnpm verify`.

A direct weather scalar publishes a `definition` from
[field-definitions.ts](../packages/contracts/src/field-definitions.ts), passes
`acceptDirectScalar`, and matches the source binding checked during
acquisition.

## Change an on-disk format or descriptor

Retained builds expire after `RETENTION_DAYS = 7` ([format.ts](../packages/contracts/src/format.ts)).
Any incompatible change to a stored schema, binary pack layout, or descriptor
follows a two-step cutover:

1. **Dual-read + new-write:** bump the explicit version or format literal, add
   reader support for `N` and `N - 1`, and switch the batch builder to emit `N`.
2. **Retire `N - 1`:** once all retained builds in `catalog/{model}/latest.json`
   across staging and production use `N` (at most 7 days after step 1), delete
   the `N - 1` schema branch, reader fallback, and fixtures in one change.

Keep at most two versions (`N` and `N - 1`) in the codebase during an active
7-day retention window, and one canonical version (`N`) in steady state.

## Add a grid or neighboring-cell calculation

[geometry.ts](../packages/contracts/src/geometry.ts) implements `regular-latlon`,
spherical `lambert-conformal` and `rotated-latlon` projections; test new projections against PROJ
control points. A new model’s coverage seam and Auto admission both come from that grid and its coverage bounds. [support.ts](../packages/forecast/src/support.ts) resolves
neighboring cells for stencil operations, and
[coverage.ts](../apps/batch/src/coverage.ts) separates public output cells from
halo cells. Finish with `pnpm docs:generate` and `pnpm verify`.

## Publish an external cycle

Configure an event-driven indexed GRIB2 product with the producer's grid and
field identities, and extend the admission check in
[forecast-dispatch.ts](../scripts/forecast-dispatch.ts), which admits only
`wrf-zarr-v3` models so a coarse model av-clock dispatches cannot be started by event. Commit the inputs as described in the
[private producer guide](../apps/batch/src/indexed-grib/README.md#private-producer-storage).

For av-wrf, use the [WRF Zarr adapter](../apps/batch/src/wrf-zarr/README.md)
and its [wire contract](../packages/contracts/schemas/wrf-zarr-v3.schema.json).

Dispatch `upstream-cycle-ready` after the input commit. Send `environment`,
`model`, and the UTC `cycle` in `client_payload`.

```sh
gh api repos/OWNER/REPO/dispatches --input - <<'JSON'
{"event_type":"upstream-cycle-ready","client_payload":{"environment":"staging","model":"MODEL","cycle":"2026-11-11T06:00:00Z"}}
JSON
```

In staging, verify the pinned source receipt and the forecast's live serving
receipt before enabling production. Retain inputs while a build can read or
retry the cycle.
