# Extending the project

How to add models, source adapters, scalar layers, grids, format versions, and
external cycle dispatches.

## Configure a model

[models.json](../packages/contracts/config/models.json) owns each model's source
profile, grid, coverage, capabilities, zoom, `forecast.window`,
`forecast.expectedRunsPerDay`, and parallelism (capped by the shared job
budget).

For a new model, or after changing a grid or coverage policy, generate native and
fine masks:

```sh
pnpm masks:build --model MODEL
uv run --python 3.12 --with shapely==2.1.2 --with pyproj==3.7.2 --with pyshp==2.3.1 \
  python scripts/masks/build_fine_masks.py --model MODEL
```

Record source attribution in [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt)
and verify live acquisition:

```sh
pnpm input:proof --model MODEL --cache-dir .cache/MODEL
```

Add the per-model facts that live outside `models.json`:

- **Weather fields**: a definition for each published field in
  [field-definitions.ts](../packages/contracts/src/field-definitions.ts), and
  the model's low and middle cloud tops in `CLOUD_BAND_TOPS`
  ([layers.ts](../packages/contracts/src/layers.ts)).
- **Model family**: `CORES` in
  [model-cores.ts](../packages/client/src/model-cores.ts), and the `compare`
  text in the [MCP](../apps/mcp/src/forecast.ts).
- **Preview**: region name in
  [topbar-model.ts](../apps/preview/src/features/controls/topbar-model.ts), map
  credit in [basemap.ts](../apps/preview/src/features/map/basemap.ts). A new
  provider also needs a link in
  [about.tsx](../apps/preview/src/features/controls/about.tsx) and
  [display-settings.tsx](../apps/preview/src/features/launches/display-settings.tsx).
- **Web**: provider and model names in
  [Sources.tsx](../apps/web/src/pages/more/Sources.tsx).
- **Archive**: a land point in `MODEL_LAND_PROBES`
  ([cycle.ts](../apps/archive/src/cycle.ts)); the default is the grid midpoint.
- **API memory**: every coverage mask must fit `ISOLATE_CACHE_BUDGETS.coverage`
  ([resources.ts](../apps/api/src/resources.ts)). The isolate budgets already add
  up to their 32 MiB ceiling.
- **Reader digest**: pin the model in
  [reader-digest.test.ts](../packages/contracts/src/reader-digest.test.ts).

Then generate the reference and run the checks:

```sh
pnpm docs:generate
pnpm capacity --model MODEL
pnpm verify
```

Keep `monitoring.environments` empty until the model publishes cleanly in
production.

## Add a source protocol

[providers.ts](../apps/batch/src/providers.ts) maps source protocols to
[indexed GRIB](../apps/batch/src/indexed-grib/README.md),
[split GRIB](../apps/batch/src/split-grib/README.md), or
[WRF Zarr](../apps/batch/src/wrf-zarr/README.md). To add a protocol:

1. Implement [ResolvableForecastProvider](../apps/batch/src/provider.ts) and
   register it in [providers.ts](../apps/batch/src/providers.ts).
2. Keep metadata checks, downloads, decoding, interval recovery, and resource
   accounting inside the adapter.
3. Test with real encoded fixtures, normalization, and session cleanup.
4. For a source that [av-clock](https://github.com/avlayers/av-clock) dispatches,
   add its readiness probe there and deploy it before the `models.json` row
   merges. av-clock skips a row whose protocol it cannot read.

### Adapter output

Return a [`NormalizedFrame`](../packages/forecast/src/inputs.ts) ordered by
`activeIndices`:

- **Units**: surface pressure `Pa`, temperatures `K`, specific humidity `kg/kg`,
  terrain/profile heights `m` MSL, upward heat fluxes `W/m²`, precipitation rate
  `mm/h`.
- **Vertical axis**: descending shared `pressureLevelsHpa` (`IsobaricFrame`), or
  per-column `pressurePa` + `missing.pressure` (`ModelLevelFrame`) ordered
  lowest to highest altitude.
- **Intervals**: populate `intervals` and use
  [`@av/forecast/intervals`](../packages/forecast/src/intervals.ts) to recover
  trailing means or rates from cumulative windows.

Physical constants live in [`@av/solar`](../packages/solar/README.md),
[`@av/thermodynamics`](../packages/thermodynamics/README.md), and
[`@av/soaring`](../packages/soaring/README.md); manifests bind
[methods.ts](../packages/contracts/src/methods.ts).

## Add a scalar calculation

1. Add the ID to `LAYER_IDS` and its surface and descriptor to `LAYER_REGISTRY` in
   [layers.ts](../packages/contracts/src/layers.ts). A new ID changes the stored
   manifest: [rename the format capability](#change-an-on-disk-format-or-descriptor)
   and update the digest in
   [publication-format.test.ts](../packages/contracts/src/publication-format.test.ts).
2. Declare required inputs and parameters in
   [methods.ts](../packages/contracts/src/methods.ts) (and
   [inputs.ts](../packages/forecast/src/inputs.ts) if new inputs are needed).
3. Implement the calculation in its domain package. Wire native channels
   through [native-fields.ts](../packages/forecast/src/native-fields.ts) and
   source bindings through [direct-scalars.ts](../packages/forecast/src/direct-scalars.ts).
   [frame.ts](../packages/forecast/src/frame.ts) owns dense lift and rain.
4. For a numeric map field, define its encoding and aggregation in
   [wind-data.ts](../packages/contracts/src/wind-data.ts). Register its display
   in the preview: [registry.ts](../apps/preview/src/layers/registry.ts), glyph in
   [channels.ts](../apps/preview/src/layers/channels.ts), and `EXTRA_LAYERS` and
   `DEFAULT_OVERLAYS` in
   [field-overlays.ts](../apps/preview/src/features/controls/field-overlays.ts).
   For the web app, follow [Add a map layer](../apps/web/README.md#add-a-map-layer).
5. Enable the layer in `models.json` and update the digest of each changed model in
   [reader-digest.test.ts](../packages/contracts/src/reader-digest.test.ts). Builds
   in flight publish only while the deployed API has the same digest. Check
   [capacity](../apps/batch/src/capacity.ts) and
   [serving budgets](serving-budgets.md), then run `pnpm docs:generate` and
   `pnpm verify`.

Precipitation, CAPE, cloud cover and visibility publish a per-model `definition`
from [field-definitions.ts](../packages/contracts/src/field-definitions.ts).
[scalar-policy.ts](../packages/contracts/src/scalar-policy.ts) validates
direct surface fields.

## Change an on-disk format or descriptor

Offline packs can outlive [build retention](../packages/contracts/src/format.ts).
For an incompatible schema, binary layout or descriptor change:

1. **Dual-read + new-write**: bump the version/format literal, support reading
   `N` and `N - 1`, and emit `N` from the batch builder. Rename
   `MANIFEST_FORMAT_CAPABILITY` and keep the old name in
   `MANIFEST_FORMAT_CAPABILITIES`
   ([publication.ts](../packages/contracts/src/publication.ts)) when an older API
   would misread the new build; a forecast fails until the deployed API lists the
   new name.
2. **Retire `N - 1`**: follow the [retirement checks](operations.md#retire-compatibility-code)
   and remove the old schema branch, reader fallback and fixtures together.

Keep at most two versions (`N` and `N - 1`) during a cutover and one canonical
version (`N`) in steady state. Check older readers before the next cutover.
[Map data](data.md#numeric-wind-map-data) still accepts three frame versions.

## Add a grid or neighboring-cell calculation

[geometry.ts](../packages/contracts/src/geometry.ts) implements `regular-latlon`,
spherical `lambert-conformal`, and `rotated-latlon` projections; validate new
projections against PROJ control points. Coverage seams and Auto selection
derive from the grid and coverage bounds.
[coverage.ts](../apps/batch/src/coverage.ts) separates output cells from halo
cells. Finish with `pnpm docs:generate` and `pnpm verify`.

## Publish an external cycle

External cycles use the [WRF Zarr adapter](../apps/batch/src/wrf-zarr/README.md)
and [wrf-zarr-v3.schema.json](../packages/contracts/schemas/wrf-zarr-v3.schema.json).
[forecast-dispatch.ts](../scripts/forecast-dispatch.ts) admits `wrf-zarr-v3`
models for event dispatch. A domain on a new parent model also needs its
`forcing_profile_id` in the `FORCING_PROFILE_TABLE` of
[ready.ts](../apps/batch/src/wrf-zarr/ready.ts).

After committing inputs, dispatch `upstream-cycle-ready` with `environment`,
`model`, and UTC `cycle`:

```sh
gh api repos/OWNER/REPO/dispatches --input - <<'JSON'
{"event_type":"upstream-cycle-ready","client_payload":{"environment":"staging","model":"MODEL","cycle":"2026-11-11T06:00:00Z"}}
JSON
```

Verify the source receipt and live serving receipt in staging before enabling
production. Retain upstream inputs while a build can read or retry the cycle.
