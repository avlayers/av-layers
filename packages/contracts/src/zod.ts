// The contract schemas' zod: `zod/mini` with the English messages `zod` installs on first use, so API and browser report the same issues.
import * as z from 'zod/mini';
import { en } from 'zod/locales';

z.config(en());

export * from 'zod/mini';
