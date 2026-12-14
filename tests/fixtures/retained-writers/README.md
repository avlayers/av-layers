# Retained writers

Frozen publications exercise the candidate Worker and client before deployment.

```sh
pnpm exec vitest run --project unit apps/api/test/retained-writers.test.ts
```

The corpus records GFS, ICON model-level and HRDPS instantaneous-flux variants
from eight source revisions: `96ef50ba` (stars v2, native parcel v2),
`857480b8` (stars v3, native parcel v3), `f1aac860` (stars v4, native parcel
v3), `bb33d934` (stars v5, native parcel v3), `ff58380d` (stars v6, native
parcel v3, storm level), `8454aff4` (stars v7), `5772d945` (stars v8) and
`0dd512a2` (stars v9, cloud bands). Each gzip contains the prior writer's complete manifest, sparse coverage,
scalar and profile shards, one PMTiles archive, and its manifest, point,
profile, tile and version-1 route-pack responses. `index.json` binds each file
to its source commit, SHA-256, byte count and method IDs. The 24 files total
926,582 compressed bytes.

The compact synthetic grids come from each revision's `createV5Fixture` and
`attachNativeProfiles`; the prior batch encoder and pinned PMTiles tool write
the tile archive. The tests serve those unchanged objects through the current
Worker with current product definitions and decode the responses in the client.
Version-1 route packs remain readable and carry incomplete hazard support.
The descriptor-only legacy convergence fixtures remain in
[contracts](../../../packages/contracts/src/fixtures/convergence-legacy-descriptors.json).

To recapture a revision, create a detached checkout, install its locked
dependencies and pinned PMTiles tool, then copy
[`capture-retained.ts`](../../../apps/api/test/capture-retained.ts) into that
checkout as `apps/api/test/capture-retained.test.ts`. Run there:

```sh
RETAINED_DEST=/absolute/path/to/corpus PMTILES_BIN="$PWD/.tools/pmtiles" \
  pnpm exec vitest run --project unit apps/api/test/capture-retained.test.ts
```

Capture in the historical checkout. Review new bytes and update `index.json`
from those files; the candidate test never regenerates them.
