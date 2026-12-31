# Extending the project

Steps for a new model, source, layer, format or grid. The compiler and `pnpm verify` ask
for most of what a change needs. These lists give the order, and what nothing asks for.

## Configure a model

Add the model to the
[model configuration](../packages/contracts/config/models.json), with empty
`monitoring.environments`. Then build its coverage masks, and again after each change of
grid or coverage:

```sh
pnpm masks:build --model MODEL
uv run --python 3.12 --with shapely==2.1.2 --with pyproj==3.7.2 --with pyshp==2.3.1 \
  python scripts/masks/build_fine_masks.py --model MODEL
```

Read every field once from the live source, and check that the build fits:

```sh
pnpm input:proof --model MODEL --cache-dir .cache/MODEL
pnpm capacity --model MODEL
pnpm docs:generate && pnpm verify
```

Nothing asks for these:

- **Credit:** the source in [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt), the
  model's name in `SOURCES` of v2, and for a new provider a link in v1's About and in the
  display settings of its launch pages.
- **MCP:** the model's family in `GLOSSARY.compare`.
- **Archive:** a land point in `MODEL_LAND_PROBES`, unless the middle of the grid is on
  land.

A new region needs [room for its masks](serving-budgets.md#memory) in the API.

Turn on monitoring once the model publishes cleanly in production.

## Add a source protocol

1. Implement `ResolvableForecastProvider` and register it with the providers of
   [`@av/batch`](../apps/batch/README.md). It returns the `NormalizedFrame` of
   [`@av/forecast`](../packages/forecast/README.md). Downloads, decoding, checks of the
   source's metadata and recovery of intervals stay inside it.
2. Test it with real encoded files.
3. If [av-clock](https://github.com/avlayers/av-clock) starts its builds, deploy the
   readiness probe there before the model configuration merges. av-clock skips a model
   whose protocol it cannot read.

## Add a scalar calculation

1. Add the id to `LAYER_IDS`. The compiler asks for its registry entries. The stored
   format changes too, so
   [rename its capability](#change-an-on-disk-format-or-descriptor).
2. Declare inputs and parameters with the methods in `@av/contracts`, and write the
   calculation in its domain package. In `@av/forecast`, bind a field that the source
   publishes in `DIRECT_SURFACE`, or set a calculated one in `prepareNativeFields`. Nothing
   asks for this, and without it every cell is unavailable.
3. For a map layer, give it an encoding in `FIELD_ENCODINGS` (and list it in `MAP_ONLY_FIELDS`
   if offline packs and the series copy should leave it out), then follow the steps of
   [v1](../apps/preview/README.md#add-a-map-layer) and
   [v2](../apps/web/README.md#add-a-map-layer).
4. Enable it in the model configuration. The digest of each changed model moves, and a
   build publishes only while the deployed API has the same one.
5. Check [serving budgets](serving-budgets.md), then run `pnpm capacity`,
   `pnpm docs:generate` and `pnpm verify`.

## Change an on-disk format or descriptor

Offline packs can outlive the builds that they come from, so readers take two versions
during a change and one afterwards.

1. Raise the version, read `N` and `N - 1`, and write `N`. Rename
   `MANIFEST_FORMAT_CAPABILITY` if an older API would misread the new build, and keep the
   old name in `MANIFEST_FORMAT_CAPABILITIES`. Builds fail until the deployed API lists the
   new name.
2. After the [retirement checks](operations.md#retire-compatibility-code), remove the
   schema, reader and fixtures of `N - 1` together.

Finish one change before you start the next.
[Map data](data.md#numeric-wind-map-data) still reads three frame versions.

## Add a grid

`@av/contracts/geometry` implements regular latitude-longitude, spherical Lambert
conformal and rotated latitude-longitude. Check a new projection against control points
from PROJ. Seams between models and the choice of Auto follow from grid and coverage.

## Publish an external cycle

A producer outside this repository commits a run to R2 in the
[WRF Zarr format](../apps/batch/src/wrf-zarr/README.md), then announces it:

```sh
gh api repos/OWNER/REPO/dispatches --input - <<'JSON'
{"event_type":"upstream-cycle-ready","client_payload":{"environment":"staging","model":"MODEL","cycle":"2026-11-11T06:00:00Z"}}
JSON
```

A run with a new parent model also needs its `forcing_profile_id` in
`FORCING_PROFILE_TABLE`.

Check the source receipt and the live forecast in staging before you turn on production.
Keep the inputs while a build can still read or retry the run.
