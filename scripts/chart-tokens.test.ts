import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { chartTokensCss } from './chart-tokens.js';

const read = (path: string) => readFileSync(new URL(`../packages/${path}`, import.meta.url), 'utf8');

it('matches the token sheet of the charts, which has every token that v1 styles them with', () => {
  const sheet = read('charts/tokens.css');
  expect(sheet).toBe(chartTokensCss());
  const styles = ['sky/sky.css', 'ui/src/styles/signs.css', 'charts/charts.css', 'windgram/src/styles/windgram-charts.css'].map(read).join('\n');
  const tokens = new Set([...styles.matchAll(/var\((--wm-[\w-]+)/g)].map(([, name]) => name!));
  expect(tokens.size).toBeGreaterThan(60);
  expect([...tokens].filter(name => !sheet.includes(`  ${name}: `))).toEqual([]);
});
