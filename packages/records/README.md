# `@av/records`

Reads and writes the packed records of a build: samples, profiles and wind columns.

```ts
import { planSample } from '@av/contracts/sample-reduction';
import { packedCellsFromRange, planShardedPackedSample } from '@av/records/sample-pack';

const sample = planSample(surface.grid, 46.02, 7.75)!;
const plan = planShardedPackedSample(layout, sample, [channel]);
const bytes = await readRange(plan.shard, plan.byteRange);
const cells = packedCellsFromRange(plan, bytes, channel);
```

| Import | Holds |
| --- | --- |
| `sample-pack` | Shards of scalar values by block, and the byte range of a point |
| `launch-hour` | The map's launch profiles and samples in one z8 tile and frame |
| `profile-pack` | One native column per record, m MSL |
| `wind` | Wind columns of a map chunk, m MSL and m/s |
| `sampler` | Coverage and donor cell of a point, and the fields a pack is written from |

[Data](../../docs/data.md) owns the byte layouts.
