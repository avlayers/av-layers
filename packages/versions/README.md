# `@av/versions`

The version switch, shared storage keys and link defaults for v1 and v2.
[Both apps](../../docs/swap.md) read the same keys. Each app owns its value
validation and migration. [`@av/versions/homes`](src/homes.ts) matches the browser time zone to a first-visit area.

```ts
import { loadVersions } from '@av/versions';

const versions = await loadVersions(); // [{ name: 'v1', path: '/' }, { name: 'v2', path: '/v2/' }]
```

[scripts/fronts.ts](../../scripts/fronts.ts) writes the list to
`/versions.json`. A version added there appears in the settings of all of them.
