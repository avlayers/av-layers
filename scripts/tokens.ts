// Writes packages/tokens/tokens.css, and packages/charts/tokens.css with those of the charts. Unit tests fail when a file is out of date.
import { writeFileSync } from 'node:fs';
import { chartTokensCss } from './chart-tokens.js';
import { tokensCss } from '../packages/tokens/src/css.js';

writeFileSync(new URL('../packages/tokens/tokens.css', import.meta.url), tokensCss());
writeFileSync(new URL('../packages/charts/tokens.css', import.meta.url), chartTokensCss());
