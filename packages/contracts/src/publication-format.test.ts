import { expect, it } from 'vitest';
import * as z from './zod.ts';
import * as format from './format.js';
import { frameProvenanceSchema, MANIFEST_FORMAT_CAPABILITY, manifestV5Schema, provenanceSchema, storedModelPointerSchema } from './publication.js';
import { sha256Hex } from './reader-digest.js';
import { frameLayoutSchema, windDataSchema, windFrameSchema } from './wind-data.js';

/** Every stored form an API reads a build through: JSON schemas plus the binary layout constants. */
const stored = {
  schemas: Object.fromEntries(Object.entries({ manifestV5Schema, storedModelPointerSchema, provenanceSchema, frameProvenanceSchema, windDataSchema, windFrameSchema, frameLayoutSchema })
    .map(([name, schema]) => [name, z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' })])),
  binary: { cell: format.CELL_BYTES, profile: [format.PROFILE_PACK_FORMAT, format.PROFILE_HEADER_BYTES, format.PROFILE_LEVEL_BYTES, format.PROFILE_OMEGA_UNITS_PER_PA_S], block: format.SAMPLE_BLOCK_SIZE }
};

it('pins the stored formats behind the manifest-format capability', async () => {
  // A stored-format change moves this digest. Update it, and rename MANIFEST_FORMAT_CAPABILITY too when an API deployed before
  // the change would misread a build written after it (or the reverse); a build only publishes to an API that lists its name.
  expect({ capability: MANIFEST_FORMAT_CAPABILITY, digest: await sha256Hex(new TextEncoder().encode(JSON.stringify(stored))) })
    .toEqual({ capability: 'manifest-format-2', digest: '5477db1debf5f3c4391d8b8225097b64b949f544b2b9aa9335c36359bf9af2da' });
});
