# `@av/pilot`

Compares the air with the limits of a pilot: calls, glides and routes.

```ts
import { call, DEFAULT_LIMITS, facts } from '@av/pilot';

const { verdict, reason, soft } = call(facts(hour, spot), spot, DEFAULT_LIMITS);
// verdict: 'ok' | 'care' | 'no' | 'unknown'
```

Every verdict in the app comes from this package, so marks, lists, the time bar,
glides, routes and shared pictures agree. The worst check decides. Without a
forecast a call is `unknown`. `soft` means that one check had no data.

Speeds are in m/s and heights in m until the package turns them into text.
Both maps use the same [first-visit areas](../versions/src/homes.ts) and
[instrument exports](../client/src/route/tasks.ts).

## Add a check

1. Add its reasons to `REASONS`, in the order of their priority.
2. Write the check. It returns a verdict, the reason, and the value that decided.
3. Add it to `CHECKS`, at launch and in the air. Glides and routes use the same
   table.

The compiler then asks for its row in the meteogram.
