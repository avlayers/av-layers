# Deployments

Live applications: [Windmark](https://www.windmark.app/) (Pages origin:
[windy-av-preview.pages.dev](https://windy-av-preview.pages.dev/)) and
[API documentation](https://windy-av-api-production.jdorrance.workers.dev/docs).

The API model catalog lists published models. Each expanded latest-build
response supplies its `buildId`, cycle, frame times, coverage, and calculation
methods.

The [Actions history](https://github.com/avlayers/av-layers/actions) records
verification, deployments, forecasts, and terrain imports. Follow
[operations](operations.md) for retry, resume, rollback, and publication checks.

The environment's `TERRAIN_CATALOG_REF` selects the DEM catalog for each
model's whole-domain lift surface. See the
[terrain guide](../apps/batch/src/terrain/README.md) for import and preparation
and [science](science.md) for calculations.
