// Writes packages/tokens/tokens.css from the typed tokens. A unit test fails when the file is out of date.
import { writeFileSync } from 'node:fs';
import { tokensCss } from '../packages/tokens/src/css.js';

writeFileSync(new URL('../packages/tokens/tokens.css', import.meta.url), tokensCss());
