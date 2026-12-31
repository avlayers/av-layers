# Retained writers

Builds written by an older commit, with the answers that its API gave. They check that the
Worker and client of today still read them.

GFS, ICON and HRDPS at `4d701601` carry star v19 and terrain column v4. The
[index](index.json) ties each fixture to its commit, size, SHA-256 and method IDs.

## Recapture a revision

Check out the commit elsewhere, install its dependencies, and copy the
[template](capture-retained.ts.template) to `apps/api/test/capture-retained.test.ts`:

```sh
RETAINED_DEST=/absolute/path/to/corpus \
  pnpm exec vitest run --project unit apps/api/test/capture-retained.test.ts
```

Then review the files and bring the index up to date.
