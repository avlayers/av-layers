import { describe, expect, it } from 'vitest';
import { climbDomePaths, resolveConvectiveEnvelope } from './windgram-climb.ts';
import { heightToY, type WindgramScale } from './windgram-vertical.ts';

function parsePathVertices(path: string): { x: number; y: number }[] {
  const vertices: { x: number; y: number }[] = [];
  for (const match of path.matchAll(/[ML](-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
    vertices.push({ x: Number(match[1]), y: Number(match[2]) });
  }
  return vertices;
}

/** Exact expected dome envelope [floorM, usableTopM] at fractional column index `t` for a single contiguous run. */
function expectedEnvelopeAt(
  envelopes: readonly (ReturnType<typeof resolveConvectiveEnvelope>)[],
  startIdx: number,
  endIdx: number,
  t: number,
): { floorM: number; usableTopM: number } {
  const n = envelopes.length;
  const rampLeft = startIdx > 0;
  const rampRight = endIdx < n - 1;
  const tMin = startIdx - (rampLeft ? 0.46 : 0.5);
  const tMax = endIdx + (rampRight ? 0.46 : 0.5);

  if (t < startIdx) {
    const env = envelopes[startIdx]!;
    if (!rampLeft) return { floorM: env.floorM, usableTopM: env.usableTopM };
    const frac = Math.max(0, Math.min(1, (t - tMin) / Math.max(1e-6, startIdx - tMin)));
    const eased = Math.sqrt(frac);
    return { floorM: env.floorM, usableTopM: env.floorM + (env.usableTopM - env.floorM) * eased };
  }
  if (t > endIdx) {
    const env = envelopes[endIdx]!;
    if (!rampRight) return { floorM: env.floorM, usableTopM: env.usableTopM };
    const frac = Math.max(0, Math.min(1, (tMax - t) / Math.max(1e-6, tMax - endIdx)));
    const eased = Math.sqrt(frac);
    return { floorM: env.floorM, usableTopM: env.floorM + (env.usableTopM - env.floorM) * eased };
  }
  const lo = Math.floor(t);
  const hi = Math.min(endIdx, Math.ceil(t));
  const f = t - lo;
  const a = envelopes[lo]!;
  const b = envelopes[hi]!;
  return {
    floorM: a.floorM + (b.floorM - a.floorM) * f,
    usableTopM: a.usableTopM + (b.usableTopM - a.usableTopM) * f,
  };
}

describe('climbDomePaths', () => {
  it('eliminates stair-stepping and TOL overhang on steep 3-hourly GFS columns while scaling horizontal resolution with pixel width', () => {
    // 5 wide 3-hourly GFS columns across 700 px (~140 px/column):
    // null (morning), 1950 m -> 2900 m -> 2160 m MSL, null (evening)
    const groundM = 900;
    const envelopes = [
      null,
      resolveConvectiveEnvelope(groundM, 1950, 2200, null, 2.0),
      resolveConvectiveEnvelope(groundM, 2900, 3200, null, 3.1),
      resolveConvectiveEnvelope(groundM, 2160, 2400, null, 2.3),
      null,
    ];
    const scale: WindgramScale = { top: 20, bottom: 300, floorM: 800, topM: 3400 };
    const leftBound = 40;
    const widthPx = 700;
    const colWidth = widthPx / envelopes.length; // 140 px per column
    const rightBound = leftBound + widthPx;
    const xAt = (t: number) => leftBound + (t + 0.5) * colWidth;
    const tOfX = (x: number) => (x - leftBound) / colWidth - 0.5;

    const bands = climbDomePaths(envelopes, xAt, scale, leftBound, rightBound);
    expect(bands.length).toBeGreaterThanOrEqual(3);
    expect(bands.map(b => b.className)).toContain('wg-climb-marginal');
    expect(bands.map(b => b.className)).toContain('wg-climb-light');
    expect(bands.map(b => b.className)).toContain('wg-climb-moderate');

    // 1) Every vertex of every lift band must stay inside the exact interpolated [floorM, usableTopM] envelope
    //    within sub-pixel tolerance (0.1 px SVG rounding in ringsPath).
    const SUB_PIXEL_TOL = 0.15;
    for (const band of bands) {
      const vertices = parsePathVertices(band.path);
      expect(vertices.length).toBeGreaterThan(0);
      for (const { x, y } of vertices) {
        expect(x).toBeGreaterThanOrEqual(leftBound - SUB_PIXEL_TOL);
        expect(x).toBeLessThanOrEqual(rightBound + SUB_PIXEL_TOL);
        const t = tOfX(x);
        const { floorM, usableTopM } = expectedEnvelopeAt(envelopes, 1, 3, t);
        const yTop = heightToY(scale, usableTopM);
        const yFloor = heightToY(scale, floorM);
        // Screen y increases downward: yTop <= y <= yFloor.
        expect(y, `${band.className} vertex (${x}, ${y}) above TOL y=${yTop.toFixed(2)}`).toBeGreaterThanOrEqual(yTop - SUB_PIXEL_TOL);
        expect(y, `${band.className} vertex (${x}, ${y}) below floor y=${yFloor.toFixed(2)}`).toBeLessThanOrEqual(yFloor + SUB_PIXEL_TOL);
      }
    }

    // 2) Horizontal sampling on the curved ramp-in (t in [0.54, 1.0], ~64 px wide) must scale with pixel width
    //    (~3.5 px steps, not the old ~20 px coarse 7-per-frame cells).
    const marginalVerts = parsePathVertices(bands.find(b => b.className === 'wg-climb-marginal')!.path);
    const rampLeftStartX = xAt(1 - 0.46);
    const rampLeftEndX = xAt(1);
    const rampTopXs = [...new Set(
      marginalVerts
        .filter(v => v.x >= rampLeftStartX - 0.1 && v.x <= rampLeftEndX + 0.1 && v.y < heightToY(scale, groundM) - 1)
        .map(v => v.x),
    )].sort((a, b) => a - b);
    expect(rampTopXs.length).toBeGreaterThanOrEqual(12);
    const maxRampStepPx = Math.max(...rampTopXs.slice(1).map((x, i) => x - rampTopXs[i]!));
    expect(maxRampStepPx).toBeLessThan(6);

    // 3) Comparing wide (700 px) vs narrow (180 px) plots confirms sampling density scales with pixel width
    //    and remains bounded on ultra-wide viewports (1600 px).
    const narrowWidth = 180;
    const narrowColW = narrowWidth / envelopes.length;
    const narrowBands = climbDomePaths(
      envelopes,
      t => leftBound + (t + 0.5) * narrowColW,
      scale,
      leftBound,
      leftBound + narrowWidth,
    );
    const wideVertCount = bands.reduce((sum, b) => sum + parsePathVertices(b.path).length, 0);
    const narrowVertCount = narrowBands.reduce((sum, b) => sum + parsePathVertices(b.path).length, 0);
    expect(wideVertCount).toBeGreaterThan(narrowVertCount * 1.5);

    const ultraWideWidth = 1600;
    const ultraWideColW = ultraWideWidth / envelopes.length;
    const ultraWideBands = climbDomePaths(
      envelopes,
      t => leftBound + (t + 0.5) * ultraWideColW,
      scale,
      leftBound,
      leftBound + ultraWideWidth,
    );
    const ultraWideVertCount = ultraWideBands.reduce((sum, b) => sum + parsePathVertices(b.path).length, 0);
    // Upper bound on sub-columns keeps vertex count bounded even at 1600 px.
    expect(ultraWideVertCount).toBeLessThan(4000);
  });

  it('keeps cloud-capped lift bands strictly inside [floorM, usableTopM] with zero overhang despite strong climb at the lid', () => {
    const groundM = 1000;
    // Cloud-capped at 2200 m -> 2800 m -> 2100 m while dry convective depth reaches ~3500 m (strong updraft right up to TOL).
    const envelopes = [
      resolveConvectiveEnvelope(groundM, 2200, 3400, 2200, 3.0),
      resolveConvectiveEnvelope(groundM, 2800, 3600, 2800, 3.4),
      resolveConvectiveEnvelope(groundM, 2100, 3300, 2100, 2.8),
    ];
    const scale: WindgramScale = { top: 10, bottom: 290, floorM: 900, topM: 3200 };
    const leftBound = 0;
    const rightBound = 600;
    const colW = 200;
    const xAt = (t: number) => leftBound + (t + 0.5) * colW;
    const tOfX = (x: number) => (x - leftBound) / colW - 0.5;

    const bands = climbDomePaths(envelopes, xAt, scale, leftBound, rightBound);
    expect(bands.length).toBeGreaterThanOrEqual(4);

    for (const band of bands) {
      for (const { x, y } of parsePathVertices(band.path)) {
        const t = tOfX(x);
        const { floorM, usableTopM } = expectedEnvelopeAt(envelopes, 0, 2, t);
        expect(y).toBeGreaterThanOrEqual(heightToY(scale, usableTopM) - 0.15);
        expect(y).toBeLessThanOrEqual(heightToY(scale, floorM) + 0.15);
      }
    }
  });

  it('clips climb bands cleanly to [scale.top, scale.bottom] when usableTopM exceeds scale.topM', () => {
    const envelopes = [
      resolveConvectiveEnvelope(500, 2400, 2600, null, 2.2),
      resolveConvectiveEnvelope(500, 3800, 4000, null, 3.0),
      resolveConvectiveEnvelope(500, 2500, 2700, null, 2.4),
    ];
    const scale: WindgramScale = { top: 20, bottom: 260, floorM: 800, topM: 3000 };
    const xAt = (t: number) => (t + 0.5) * 180;

    const bands = climbDomePaths(envelopes, xAt, scale, 0, 540);
    expect(bands.length).toBeGreaterThanOrEqual(3);

    for (const band of bands) {
      for (const { x, y } of parsePathVertices(band.path)) {
        expect(x).toBeGreaterThanOrEqual(-0.15);
        expect(x).toBeLessThanOrEqual(540.15);
        expect(y).toBeGreaterThanOrEqual(scale.top - 0.15);
        expect(y).toBeLessThanOrEqual(scale.bottom + 0.15);
      }
    }
  });
});
