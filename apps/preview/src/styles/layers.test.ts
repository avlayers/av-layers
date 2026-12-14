import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const firstRule = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').trim().split(/[;{]/)[0];
const order = firstRule(read('./index.css')).replace('@layer', '').split(',').map(name => name.trim());

describe('cascade layers', () => {
  it('declares the order first, from the first stylesheet of both pages', () => {
    expect(order).toEqual(['reset', 'vendor', 'tokens', 'base', 'ui', 'features', 'utilities']);
    for (const entry of ['../index.tsx', '../launches.tsx', '../windgram-fixtures.ts']) expect(read(entry).match(/import '[^']+\.css'/)?.[0]).toBe("import './styles/index.css'");
  });

  it('layers every sheet', () => {
    expect(firstRule(read('../features/map/maplibre.css'))).toBe('@layer vendor ');
    const views = readdirSync(new URL('..', import.meta.url), { recursive: true }).map(String)
      .filter(path => path.endsWith('.css') && !path.startsWith('styles/') && !path.startsWith('ui/') && path !== 'features/map/maplibre.css');
    for (const path of ['./windgram-fixtures.css', ...views.map(path => `../${path}`)]) expect(firstRule(read(path)), path).toBe('@layer features ');
  });

  it('layers the Windgram package sheets in features, below utilities', () => {
    const sheets = new URL('../../../../packages/windgram/src/styles/', import.meta.url);
    for (const name of readdirSync(sheets)) expect(firstRule(readFileSync(new URL(name, sheets), 'utf8')), name).toBe('@layer features ');
    expect(order.indexOf('features')).toBeLessThan(order.indexOf('utilities'));
  });

  it('uses rem rather than px for font-size across preview stylesheets', () => {
    const sheets = readdirSync(new URL('..', import.meta.url), { recursive: true }).map(String)
      .filter(path => path.endsWith('.css') && path !== 'features/map/maplibre.css');
    const pxFonts: string[] = [];
    for (const path of sheets) {
      const css = read(`../${path}`).replace(/\/\*[\s\S]*?\*\//g, '');
      if (/font-size:\s*\d+(?:\.\d+)?px/.test(css) || /--av-text-lg:\s*\d+(?:\.\d+)?px/.test(css)) pxFonts.push(path);
    }
    expect(pxFonts).toEqual([]);
  });

});
