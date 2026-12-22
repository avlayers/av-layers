import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const firstRule = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*@import [^;]+;/gm, '').trim().split(/[;{]/)[0];
const order = firstRule(read('./index.css')).replace('@layer', '').split(',').map(name => name.trim());

describe('cascade layers', () => {
  it('declares the order first, from the first stylesheet of both pages', () => {
    expect(order).toEqual(['reset', 'vendor', 'tokens', 'base', 'ui', 'features', 'shell', 'utilities']);
    const firstStyle = (entry: string) => read(entry).match(/import '[^']+\.css'/)?.[0];
    expect(firstStyle('../index.tsx')).toBe("import './styles/app.css'");
    expect(read('./app.css').trimStart()).toMatch(/^@import "\.\/index\.css";/);
    for (const entry of ['../launches.tsx', '../windgram-fixtures.ts']) expect(firstStyle(entry)).toBe("import './styles/index.css'");
  });

  it('layers every sheet', () => {
    expect(firstRule(read('../features/map/maplibre.css'))).toBe('@layer vendor ');
    // A shared part imported on its own (not through index.css) layers itself.
    expect(firstRule(read('../ui/key.css'))).toBe('@layer ui ');
    const views = readdirSync(new URL('..', import.meta.url), { recursive: true }).map(String)
      .filter(path => path.endsWith('.css') && !path.startsWith('styles/') && !path.startsWith('ui/') && path !== 'features/map/maplibre.css');
    // The shell places the views, so its sheet sits in its own layer above theirs.
    for (const path of ['./windgram-fixtures.css', ...views.map(path => `../${path}`)]) expect(firstRule(read(path)), path).toBe(path.startsWith('../shell/') ? '@layer shell ' : '@layer features ');
  });

  it('layers the Windgram package sheets in features, below utilities', () => {
    const sheets = new URL('../../../../packages/windgram/src/styles/', import.meta.url);
    for (const name of readdirSync(sheets)) expect(firstRule(readFileSync(new URL(name, sheets), 'utf8')), name).toBe('@layer features ');
    expect(order.indexOf('features')).toBeLessThan(order.indexOf('utilities'));
  });

});
