# `@av/archive`

Isolated historical forecast ledger drainer and point/grid extractor. Source edits under `apps/archive/src/` are excluded from `apps/batch/src/identity.ts` producer hashes (`recipe.hash` and `scienceHash`); dependency edits that change the shared `pnpm-lock.yaml` still update `lockHash`.
