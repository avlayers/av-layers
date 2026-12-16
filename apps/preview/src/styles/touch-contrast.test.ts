import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function parseHex(hex: string): [number, number, number] {
  const clean = hex.trim();
  expect(clean).toMatch(/^#[0-9a-f]{6}$/i);
  return [parseInt(clean.slice(1, 3), 16), parseInt(clean.slice(3, 5), 16), parseInt(clean.slice(5, 7), 16)];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(parseHex(a));
  const l2 = relativeLuminance(parseHex(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function tokenValue(block: string, name: string): string {
  const match = block.match(new RegExp(`${name}:\\s*([^;]+);`));
  expect(match, `missing token ${name}`).not.toBeNull();
  return match![1]!.trim();
}

describe('mobile touch targets and sunlight contrast', () => {
  it('gives coarse-pointer right-rail buttons a 48×42 px box and 46 px exclusive vertical pitch', () => {
    const css = read('../features/controls/right-rail.css');
    const baseMatch = css.match(/\.rail-button,\s*\.north-compass\s*\{([^}]+)\}/);
    expect(baseMatch).not.toBeNull();
    expect(baseMatch![1]).toMatch(/width:\s*48px/);

    const mobileMatch = css.match(/@media\s*\(max-width:\s*760px\),\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\s*\}/);
    expect(mobileMatch).not.toBeNull();
    const block = mobileMatch![1]!;
    const gap = Number(block.match(/\.right-rail\s*\{[^}]*gap:\s*(\d+)px/)?.[1]);
    const height = Number(block.match(/\.rail-button\s*\{[^}]*height:\s*(\d+)px/)?.[1]);
    expect(height).toBe(42);
    expect(gap).toBe(4);
    expect(height + gap).toBeGreaterThanOrEqual(44);
    expect(css.indexOf(mobileMatch![0])).toBeLessThan(css.indexOf('.wind-chip {'));
  });

  it('gives coarse-pointer route Undo/Close a 36×36 px box padded to 44 px while keeping route-head at 44 px', () => {
    const css = read('../features/route/route.css');
    expect(css).toMatch(/\.route-head\s*\{[^}]*height:\s*44px/);

    const mobileMatch = css.match(/@media\s*\(max-width:\s*760px\),\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\}/);
    expect(mobileMatch).not.toBeNull();
    const block = mobileMatch![1]!;
    expect(block).toMatch(/\.route-top\s*\{[^}]*height:\s*36px/);
    const closeWidth = Number(block.match(/\.route-close\s*\{[^}]*width:\s*(\d+)px/)?.[1]);
    const closeHeight = Number(block.match(/\.route-close\s*\{[^}]*height:\s*(\d+)px/)?.[1]);
    const closePad = Number(block.match(/\.route-close::before\s*\{[^}]*inset:\s*-(\d+)px/)?.[1]);
    expect(closeWidth).toBe(36);
    expect(closeHeight).toBe(36);
    expect(closeWidth + 2 * closePad).toBe(44);
    expect(closeHeight + 2 * closePad).toBe(44);
  });

  it('uses opaque light-mode backing, crisp borders, and high-contrast prefers-contrast overrides', () => {
    const css = read('./tokens.css');
    const [baseSection, contrastSection] = css.split(/@media\s*\(prefers-contrast:\s*more\)/);
    expect(contrastSection).toBeDefined();

    const lightBlock = baseSection!.match(/:root,\s*#app\s*\{([^}]+)\}/)?.[1] ?? '';
    const lightGlass = tokenValue(lightBlock, '--av-surface-glass');
    const lightSubtle = tokenValue(lightBlock, '--av-surface-subtle');
    const lightBorder = tokenValue(lightBlock, '--av-border');
    const lightText = tokenValue(lightBlock, '--av-text');
    const lightControl = tokenValue(lightBlock, '--av-text-control');

    expect(lightGlass.toLowerCase()).toBe('#ffffff');
    expect(lightSubtle).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(lightBorder, lightGlass)).toBeGreaterThanOrEqual(2.5);
    expect(contrastRatio(lightText, lightGlass)).toBeGreaterThanOrEqual(12);
    expect(contrastRatio(lightControl, lightGlass)).toBeGreaterThanOrEqual(10);

    const highLight = contrastSection!.match(/:root,\s*#app\s*\{([^}]+)\}/)?.[1] ?? '';
    const highDark = contrastSection!.match(/#app\[data-chrome="dark"\]\s*\{([^}]+)\}/)?.[1] ?? '';

    expect(tokenValue(highLight, '--av-surface-glass').toLowerCase()).toBe('#ffffff');
    expect(tokenValue(highLight, '--av-surface-inverse')).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(tokenValue(highLight, '--av-border'), '#ffffff')).toBeGreaterThan(contrastRatio(lightBorder, lightGlass));

    const highDarkGlass = tokenValue(highDark, '--av-surface-glass');
    expect(highDarkGlass).toMatch(/^#[0-9a-f]{6}$/i);
    expect(tokenValue(highDark, '--av-surface-inverse')).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(tokenValue(highDark, '--av-border'), highDarkGlass)).toBeGreaterThanOrEqual(5);
  });
});
