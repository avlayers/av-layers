import { readdirSync, readFileSync } from 'node:fs';
import { adoptDocumentStyleSheet } from '@av/windgram';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const firstRule = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').trim().split(/[;{]/)[0];
const order = firstRule(read('./index.css')).replace('@layer', '').split(',').map(name => name.trim());

describe('cascade layers', () => {
  it('declares the order first, from the first stylesheet of both pages', () => {
    expect(order).toEqual(['reset', 'vendor', 'tokens', 'base', 'ui', 'features', 'utilities']);
    for (const entry of ['../index.tsx', '../windgram-fixtures.ts']) expect(read(entry).match(/import '[^']+\.css'/)?.[0]).toBe("import './styles/index.css'");
  });

  it('layers every sheet', () => {
    expect(read('../features/map/maplibre.css')).toMatch(/^@import "maplibre-gl\/dist\/maplibre-gl\.css" layer\(vendor\);/);
    const views = readdirSync(new URL('..', import.meta.url), { recursive: true }).map(String)
      .filter(path => path.endsWith('.css') && !path.startsWith('styles/') && !path.startsWith('ui/') && path !== 'features/map/maplibre.css');
    for (const path of ['./windgram-fixtures.css', ...views.map(path => `../${path}`)]) expect(firstRule(read(path)), path).toBe('@layer features ');
  });

  it('adopts Windgram sheets into features, below utilities, on both install paths', () => {
    class Sheet { text = ''; replaceSync(css: string) { this.text = css; } }
    const adopted = { defaultView: { CSSStyleSheet: Sheet }, adoptedStyleSheets: [] as Sheet[] };
    adoptDocumentStyleSheet(adopted as unknown as Document, 'layer-test', '.x{color:red}');
    const style = { textContent: '' };
    const fallback = { defaultView: null, head: { append() {} }, getElementById: () => null, createElement: () => style };
    adoptDocumentStyleSheet(fallback as unknown as Document, 'layer-test', '.x{color:red}');
    for (const text of [adopted.adoptedStyleSheets[0].text, style.textContent]) expect(text).toBe('@layer features {\n.x{color:red}\n}');
    expect(order.indexOf('features')).toBeLessThan(order.indexOf('utilities'));
  });
});
