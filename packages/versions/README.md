# `@av/versions`

What v1 and v2 share while [both are deployed](../../docs/swap.md): the version
switch, storage keys, link defaults and [first-visit areas](src/homes.ts).

```ts
import { loadVersions } from '@av/versions';

const versions = await loadVersions(); // [{ name: 'v1', path: '/v1/' }, { name: 'v2', path: '/' }]
```

The deploy writes the list, and every version shows it in its settings. Each app
validates and migrates the stored values it reads.
