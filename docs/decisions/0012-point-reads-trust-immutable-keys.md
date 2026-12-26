# 0012. Point reads trust immutable keys and stored SHA-256, not R2 ETags

**Status:** accepted, 2026-12-26

## Context

Audit item API-04 ([#401](https://github.com/avlayers/av-layers/issues/401))
showed that `readVerifiedRange` in
[resources.ts](../../apps/api/src/resources.ts) would serve a different shard of
the same size if its `customMetadata.sha256` were forged to the old digest. It
proposed carrying each shard's verified R2 ETag into the manifest for
conditional reads (`onlyIf`), or giving scalar and profile records chunk
digests. The `/sample` half (body SHA-256 ETag) shipped in #414.

No path inside the system can change a published key's bytes:

- Every `builds/` write goes through `writeImmutable`
  ([immutable-upload.ts](../../apps/batch/src/immutable-upload.ts)) with
  `If-None-Match: *`; shard storage in
  [parallel.ts](../../apps/batch/src/parallel.ts) refuses any other condition.
  After a write error (including R2's 409 resends) the remote object is hashed
  against the local bytes and a mismatch fails the build.
- Every build has a fresh `buildId` with a random UUID
  ([build.ts](../../apps/batch/src/build.ts)), so a same-cycle rebuild writes
  new keys.
- Cleanup deletes only unreferenced builds older than `RETENTION_DAYS`
  ([publication.ts](../../apps/batch/src/publication.ts)), and such builds
  cannot be republished. A deleted shard reads as 503
  `publication-incomplete`, never as other bytes.
- The API already requires the object's size and stored SHA-256 to match the
  manifest.

A substitution therefore needs an out-of-band writer that also forges
metadata. Such a writer could rewrite the manifest and pointer as well, which no
ETag in the manifest would catch.

## Decision

Keep the current check. Manifests carry no R2 ETags, range reads make no
conditional reads, and scalar and profile records carry no chunk digests.

## Consequences

- The publication format and reader digests stay unchanged, so there is no
  deploy-timing step and no legacy-manifest branch.
- Integrity rests on two things: R2's conditional create being atomic, and
  every `builds/` writer going through `writeImmutable`.

## Revisit when

- A writer of `builds/` keys appears that does not use `writeImmutable`, or
  keys stop embedding the `buildId`.
- Storage moves to a store without atomic conditional creates.
- A real post-publication mismatch is observed (a `publication-invalid` 503
  from `readVerifiedRange` in production logs).
