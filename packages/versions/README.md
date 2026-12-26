# `@av/versions`

The versions of the app that a deploy serves, for the switch in the settings of
v1 and v2.

```ts
import { loadVersions } from '@av/versions';

const versions = await loadVersions(); // [{ name: 'v1', path: '/' }, { name: 'v2', path: '/v2/' }]
```

[scripts/fronts.ts](../../scripts/fronts.ts) writes the list to
`/versions.json`. A version added there appears in the settings of all of them.
