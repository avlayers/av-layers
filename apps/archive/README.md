# `@av/archive`

Keeps what forecasts said after their builds expire, joins it with station
observations, and prepares datasets from both. It also builds the
[launch](../../docs/operations.md#launch-file) and
[XC](../../docs/operations.md#xc-file) files of live builds.

```sh
pnpm --filter @av/archive run archive -- --help
```

`run-cycle` copies new activations into an append-only ledger, then archives the
builds they name before those expire. A build that expires unarchived is lost.
The [scheduled workflow](../../docs/operations.md#forecast-archive) serializes runs
by environment; do the same by hand.

[Data](../../docs/data.md#historical-archive-format-windy-av-archive) describes the
format. The package sits outside the producer hash, so a source change here leaves
the identity of forecasts alone. A new dependency does not, because the recipe
includes the lockfile.
