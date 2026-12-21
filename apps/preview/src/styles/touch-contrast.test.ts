import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { HATCH, HATCH_GROUND, RidgeState } from '../features/ridge/ridge-rules';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function extractBlock(css: string, header: RegExp): { body: string; start: number; end: number } {
  const match = header.exec(css);
  expect(match, `missing block matching ${header}`).not.toBeNull();
  const open = css.indexOf('{', match!.index);
  expect(open).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return { body: css.slice(open + 1, i), start: match!.index, end: i + 1 };
    }
  }
  throw new Error(`unclosed block for ${header}`);
}

function parsePx(raw: string): number {
  const value = raw.trim();
  if (value === '0') return 0;
  const match = value.match(/^(-?\d+(?:\.\d+)?)px$/);
  expect(match, `expected px length, got "${raw}"`).not.toBeNull();
  return Number(match![1]);
}

function parseInset(raw: string): { top: number; right: number; bottom: number; left: number } {
  const parts = raw.trim().split(/\s+/).map(parsePx);
  expect(parts.length).toBeGreaterThanOrEqual(1);
  expect(parts.length).toBeLessThanOrEqual(4);
  const [t, r = t, b = t, l = r] = parts as [number, number?, number?, number?];
  return { top: t, right: r, bottom: b, left: l };
}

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

function declarationValue(block: string, prop: string): string | undefined {
  let value: string | undefined;
  const pattern = new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`, 'g');
  for (const match of block.matchAll(pattern)) value = match[1]!.trim();
  return value;
}

function requiredDeclaration(block: string, prop: string): string {
  const value = declarationValue(block, prop);
  expect(value, `missing declaration ${prop}`).toBeDefined();
  return value!;
}

describe('mobile touch targets and sunlight contrast', () => {
  it('keeps single-colour Ridge strokes distinct over the darkest relief', () => {
    const [, , , alpha] = HATCH_GROUND;
    const ground = relativeLuminance([alpha, alpha, alpha]);
    for (const state of [RidgeState.Lee, RidgeState.Stable, RidgeState.Unknown]) {
      const [r, g, b, a] = HATCH[state]!;
      expect(a).toBe(255);
      expect((ground + 0.05) / (relativeLuminance([r, g, b]) + 0.05)).toBeGreaterThanOrEqual(3);
    }
  });

  it('gives right-rail buttons a 44×44 px box', () => {
    const base = extractBlock(read('../features/controls/right-rail.css'), /\.rail-button,\s*\.north-compass\s*\{/);
    expect(parsePx(requiredDeclaration(base.body, 'width'))).toBe(44);
    expect(parsePx(requiredDeclaration(base.body, 'height'))).toBe(44);
  });

  it('pads route Undo/Close to a 42×44 px target that stays inside the gap of the head', () => {
    const css = read('../features/route/route.css');
    const head = extractBlock(css, /\.route-strip \.route-head\s*\{/);
    const close = extractBlock(css, /\.route-strip \.route-close\s*\{/);
    const closePad = extractBlock(css, /\.route-strip \.route-close::before\s*\{/);
    const width = parsePx(requiredDeclaration(close.body, 'width'));
    const height = parsePx(requiredDeclaration(close.body, 'height'));
    const inset = parseInset(requiredDeclaration(closePad.body, 'inset'));
    expect(width - inset.left - inset.right).toBeGreaterThanOrEqual(42);
    expect(height - inset.top - inset.bottom).toBeGreaterThanOrEqual(44);
    // Neighbouring targets meet in the gap and never overlap.
    expect(-inset.left - inset.right).toBeLessThanOrEqual(parsePx(requiredDeclaration(head.body, 'gap')));

    const landscape = extractBlock(css, /@media\s*\(max-height:\s*560px\)\s*and\s*\(orientation:\s*landscape\)\s*\{/);
    const landscapeProfile = extractBlock(landscape.body, /\[data-route\]\s*\.route-profile,\s*\[data-route\]\s*\.route-strip\[data-sheet="full"\]\s*\.route-profile\s*\{/);
    // Short landscape phones keep the controls below the profile in view.
    expect(requiredDeclaration(landscapeProfile.body, 'height')).toBe('clamp(100px, var(--route-room-y) - 206px, 190px)');
    expect(landscape.body).toContain('--route-room-y: calc(100dvh - 16px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))');

    // The tallest sheet stops under the top row on a wide screen and under the right column on a phone.
    expect(css).toMatch(/^\.route-strip\[data-sheet="full"\] \.route-profile \{ height: max\(100px, min\(390px, 100dvh - var\(--row-clearance, 254px\) - var\(--topbar-clearance, 64px\) - 212px\)\); \}$/m);
    expect(css).toMatch(/\[data-route\] \.route-strip\[data-sheet="full"\] \.route-profile \{ height: max\(100px, min\(390px, 100dvh - 240px, 100dvh - var\(--rail-clearance, 0px\) - 160px\)\); \}/);
  });

  it('splits the 6 px gap between airspace azimuth presets without sibling hit-pad overlap', () => {
    const css = read('../features/airspace/airspace-inspector.css');
    const row = extractBlock(css, /\.as-row,\s*\.as-col\s*\{/);
    const gap = parsePx(requiredDeclaration(row.body, 'gap'));
    const snaps = extractBlock(css, /\.as-snaps\s*\{/);
    expect(requiredDeclaration(snaps.body, 'flex-direction')).toBe('column');
    expect(declarationValue(snaps.body, 'flex-wrap')).not.toBe('wrap');

    const wide = extractBlock(css, /@media\s*\(min-width:\s*761px\)\s*\{/);
    const wideTop = parsePx(requiredDeclaration(extractBlock(wide.body, /\.airspace-snap:not\(:first-child\)::before\s*\{/).body, 'top'));
    const wideBottom = parsePx(requiredDeclaration(extractBlock(wide.body, /\.airspace-snap:not\(:last-child\)::before\s*\{/).body, 'bottom'));
    expect(-wideTop - wideBottom).toBeLessThanOrEqual(gap);
    expect(wideTop).toBeLessThan(0);
    expect(wideBottom).toBeLessThan(0);

    const wideCoarse = extractBlock(css, /@media\s*\(min-width:\s*761px\)\s*and\s*\(pointer:\s*coarse\)\s*\{/);
    expect(requiredDeclaration(extractBlock(wideCoarse.body, /\.airspace-snap\s*\{/).body, 'min-height')).toBe('calc(var(--av-hit) - 6px)');

    const phone = extractBlock(css, /@media\s*\(max-width:\s*760px\)\s*\{/);
    const phoneSnaps = extractBlock(phone.body, /\.as-snaps\s*\{/);
    expect(requiredDeclaration(phoneSnaps.body, 'flex-direction')).toBe('row');
    expect(declarationValue(phoneSnaps.body, 'flex-wrap')).not.toBe('wrap');
    expect(requiredDeclaration(extractBlock(phone.body, /\.airspace-snap\s*\{/).body, 'min-width')).toBe('calc(var(--av-hit) - 6px)');
    const phoneLeft = parsePx(requiredDeclaration(extractBlock(phone.body, /\.airspace-snap:not\(:first-child\)::before\s*\{/).body, 'left'));
    const phoneRight = parsePx(requiredDeclaration(extractBlock(phone.body, /\.airspace-snap:not\(:last-child\)::before\s*\{/).body, 'right'));
    expect(-phoneLeft - phoneRight).toBeLessThanOrEqual(gap);
    expect(phoneLeft).toBeLessThan(0);
    expect(phoneRight).toBeLessThan(0);
  });

  it('uses opaque light-mode backing, crisp borders, and high-contrast prefers-contrast overrides', () => {
    const css = read('./tokens.css');
    const contrast = extractBlock(css, /@media\s*\(prefers-contrast:\s*more\)\s*\{/);
    const baseCss = css.slice(0, contrast.start) + css.slice(contrast.end);

    const light = extractBlock(baseCss, /:root,\s*#app\s*\{/);
    const lightGlass = requiredDeclaration(light.body, '--av-surface-glass');
    const lightSubtle = requiredDeclaration(light.body, '--av-surface-subtle');
    const lightBorder = requiredDeclaration(light.body, '--av-border');
    const lightText = requiredDeclaration(light.body, '--av-text');
    const lightMuted = requiredDeclaration(light.body, '--av-text-muted');
    const lightControl = requiredDeclaration(light.body, '--av-text-control');

    expect(lightGlass.toLowerCase()).toBe('#ffffff');
    expect(lightSubtle).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(lightBorder, lightGlass)).toBeGreaterThanOrEqual(2.5);
    expect(contrastRatio(lightText, lightGlass)).toBeGreaterThanOrEqual(12);
    expect(contrastRatio(lightMuted, lightGlass)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(lightControl, lightGlass)).toBeGreaterThanOrEqual(10);

    const highLight = extractBlock(contrast.body, /:root,\s*#app\s*\{/);
    const highDark = extractBlock(contrast.body, /#app\[data-chrome="dark"\]\s*\{/);
    const effective = (fallback: string, override: string, prop: string) =>
      declarationValue(override, prop) ?? requiredDeclaration(fallback, prop);

    expect(effective(light.body, highLight.body, '--av-surface-glass').toLowerCase()).toBe('#ffffff');
    expect(effective(light.body, highLight.body, '--av-surface-inverse')).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(effective(light.body, highLight.body, '--av-border'), '#ffffff'))
      .toBeGreaterThan(contrastRatio(lightBorder, lightGlass));

    const highDarkGlass = requiredDeclaration(highDark.body, '--av-surface-glass');
    expect(highDarkGlass).toMatch(/^#[0-9a-f]{6}$/i);
    expect(effective(highLight.body, highDark.body, '--av-surface-inverse')).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrastRatio(requiredDeclaration(highDark.body, '--av-border'), highDarkGlass)).toBeGreaterThanOrEqual(5);
    expect(contrastRatio(requiredDeclaration(highDark.body, '--av-text'), highDarkGlass)).toBeGreaterThanOrEqual(14);
    expect(contrastRatio(requiredDeclaration(highDark.body, '--av-text-muted'), highDarkGlass)).toBeGreaterThanOrEqual(10);
    expect(contrastRatio(requiredDeclaration(highDark.body, '--av-text-control'), highDarkGlass)).toBeGreaterThanOrEqual(14);
  });
});
