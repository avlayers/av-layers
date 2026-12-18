import { describe, expect, it, vi } from 'vitest';
import { MAP_THEMES, themeOption } from '../../themes/registry';
import { HAZARD_RED, HAZARD_RIM } from './launch-fit';
import { hazardDotIcon } from './site-icon';

/** Parses a 6-digit hex colour into sRGB channels in [0, 1]. */
function parseHex(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const linear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const gamma = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055;

/** Viénot 1999 deuteranopia simulation in linear sRGB. */
function deuteranopia([r, g, b]: [number, number, number]): [number, number, number] {
  const lr = linear(r), lg = linear(g), lb = linear(b);
  return [
    gamma(0.367322 * lr + 0.860646 * lg - 0.227968 * lb),
    gamma(0.280085 * lr + 0.672501 * lg + 0.047413 * lb),
    gamma(-0.01182 * lr + 0.04294 * lg + 0.968881 * lb)
  ];
}

/** CIE76 Lab from sRGB [0, 1]. */
function lab([r, g, b]: [number, number, number]): [number, number, number] {
  const lr = linear(r), lg = linear(g), lb = linear(b);
  const f = (t: number) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047);
  const y = f(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb);
  const z = f((0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function deltaE(a: string, b: string, transform: (rgb: [number, number, number]) => [number, number, number] = rgb => rgb): number {
  const [l1, a1, b1] = lab(transform(parseHex(a))), [l2, a2, b2] = lab(transform(parseHex(b)));
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

describe('hazardDotIcon (#1074)', () => {
  it('draws a dark-rimmed red triangle over a white halo (not a circle)', () => {
    const ops: string[] = [];
    const ctx = {
      lineJoin: '', strokeStyle: '', fillStyle: '', lineWidth: 0,
      beginPath: vi.fn(() => ops.push('begin')),
      moveTo: vi.fn((x: number, y: number) => ops.push(`M${x},${y}`)),
      lineTo: vi.fn((x: number, y: number) => ops.push(`L${x},${y}`)),
      closePath: vi.fn(() => ops.push('Z')),
      stroke: vi.fn(function (this: { strokeStyle: string; lineWidth: number }) { ops.push(`stroke:${this.strokeStyle}:${this.lineWidth}`); }),
      fill: vi.fn(function (this: { fillStyle: string }) { ops.push(`fill:${this.fillStyle}`); }),
      getImageData: vi.fn(() => ({ width: 64, height: 64, data: new Uint8ClampedArray(64 * 64 * 4) }))
    };
    const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) } as unknown as Document;
    const img = hazardDotIcon(doc);
    expect(img.width).toBe(64);
    expect(ops).toEqual([
      'begin', 'M32,8', 'L56,52', 'L8,52', 'Z',
      'stroke:#fff:12', `stroke:${HAZARD_RIM}:6`, `fill:${HAZARD_RED}`
    ]);
  });

  it('keeps the hazard rim clearly separable from every theme plain launch dot under deuteranopia', () => {
    for (const theme of MAP_THEMES) {
      const plain = themeOption(theme).basemap.siteMarker;
      expect(deltaE(HAZARD_RIM, plain, deuteranopia)).toBeGreaterThan(25);
    }
  });
});
