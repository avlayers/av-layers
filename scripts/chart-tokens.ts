// The tokens that the stylesheets of the Windgram and the Sounding use.
import { readFileSync } from 'node:fs';
import { tokensFor } from '../packages/tokens/src/css.js';

const SHEETS = ['sky/sky.css', 'ui/src/styles/signs.css', 'charts/charts.css'];
export const chartTokensCss = (): string =>
  tokensFor(SHEETS.map(sheet => readFileSync(new URL(`../packages/${sheet}`, import.meta.url), 'utf8')).join('\n'));
