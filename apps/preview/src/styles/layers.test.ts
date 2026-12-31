import { readdirSync, readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const firstRule = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*@import [^;]+;/gm, '').trim().split(/[;{]/)[0];
const order = firstRule(read('./index.css')).replace('@layer', '').split(',').map(name => name.trim());

describe('cascade layers', () => {
  it('declares the order first, from the first stylesheet of both pages', () => {
    expect(order).toEqual(['reset', 'vendor', 'tokens', 'base', 'drawing', 'ui', 'features', 'shell', 'utilities']);
    const firstStyle = (entry: string) => read(entry).match(/import '[^']+\.css'/)?.[0];
    expect(firstStyle('../index.tsx')).toBe("import './styles/app.css'");
    expect(read('./app.css').trimStart()).toMatch(/^@import "\.\/index\.css";/);
    expect(firstStyle('../launches.tsx')).toBe("import './styles/index.css'");
  });

  it('layers every sheet', () => {
    expect(firstRule(read('../features/map/maplibre.css'))).toBe('@layer vendor ');
    // A shared part imported on its own (not through index.css) layers itself.
    expect(firstRule(read('../ui/key.css'))).toBe('@layer ui ');
    const views = readdirSync(new URL('..', import.meta.url), { recursive: true }).map(String)
      .filter(path => path.endsWith('.css') && !path.startsWith('styles/') && !path.startsWith('ui/') && path !== 'features/map/maplibre.css');
    // The shell places the views, so its sheet sits in its own layer above theirs.
    for (const path of views.map(path => `../${path}`)) expect(firstRule(read(path)), path).toBe(path.startsWith('../shell/') ? '@layer shell ' : '@layer features ');
  });

  it('layers the Windgram package sheets in features, below utilities', () => {
    const sheets = new URL('../../../../packages/windgram/src/styles/', import.meta.url);
    for (const name of readdirSync(sheets)) expect(firstRule(readFileSync(new URL(name, sheets), 'utf8')), name).toBe('@layer features ');
    expect(order.indexOf('features')).toBeLessThan(order.indexOf('utilities'));
  });

  it('shares no class or variable with the sheets of @av/charts, which hold for the whole page', () => {
    const packages = new URL('../../../../packages/', import.meta.url), own = new URL('..', import.meta.url), windgram = new URL('windgram/src/styles/', packages);
    const names = (sheet: URL) => {
      const found = new Set<string>();
      postcss.parse(readFileSync(sheet, 'utf8')).walk(node => {
        if (node.type === 'rule') for (const [name] of node.selector.matchAll(/\.[a-z][\w-]*/gi)) found.add(name);
        if (node.type === 'decl' && node.prop.startsWith('--')) found.add(node.prop);
      });
      return found;
    };
    const charts = ['charts/tokens.css', 'sky/sky.css', 'ui/src/styles/signs.css', 'charts/charts.css'].map(path => names(new URL(path, packages)));
    const sheets = [own, windgram].flatMap(root => readdirSync(root, { recursive: true }).map(String).filter(path => path.endsWith('.css')).map(path => new URL(path, root)));
    for (const sheet of sheets) {
      // This one places the shared drawings.
      if (sheet.href.endsWith('/windgram-charts.css')) continue;
      expect([...names(sheet)].filter(name => charts.some(chart => chart.has(name))), sheet.pathname).toEqual([]);
    }
  });
});
