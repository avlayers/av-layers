import { describe, expect, it } from 'vitest';
import { climbDomePaths, estimateThermalClimbAtHeight, resolveConvectiveEnvelope } from './windgram-climb.ts';
import { heightToY, yToHeight, type WindgramScale } from './windgram-vertical.ts';

function parsePathVertices(path: string): { x: number; y: number }[] {
  const vertices: { x: number; y: number }[] = [];
  for (const match of path.matchAll(/[ML](-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)) {
    vertices.push({ x: Number(match[1]), y: Number(match[2]) });
  }
  return vertices;
}

function parsePathRings(path: string): { x: number; y: number }[][] {
  const rings: { x: number; y: number }[][] = [];
  for (const sub of path.split('Z')) {
    const verts = parsePathVertices(sub);
    if (verts.length >= 3) rings.push(verts);
  }
  return rings;
}

/** Returns all `y` crossings of closed path rings at vertical line `xTarget`. */
function yCrossingsAtX(path: string, xTarget: number): number[] {
  const ys: number[] = [];
  for (const ring of parsePathRings(path)) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if (a.x === b.x) {
        if (Math.abs(a.x - xTarget) <= 0.05) ys.push(a.y, b.y);
        continue;
      }
      if ((a.x <= xTarget && b.x >= xTarget) || (b.x <= xTarget && a.x >= xTarget)) {
        const f = (xTarget - a.x) / (b.x - a.x);
        ys.push(a.y + (b.y - a.y) * f);
      }
    }
  }
  return ys;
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

  it('clips climb bands cleanly to [scale.top, scale.bottom] when usableTopM exceeds scale.topM and preserves unstretched Lenschow band altitudes', () => {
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

    // Verify unstretched Lenschow fidelity at xAt(1) where usableTopM (3800) > scale.topM (3000) and floorM (500) < scale.floorM (800).
    // At w* = 3.0 m/s, climb exceeds 3.5 m/s near scale.floorM (800 m) and drops below 3.5 m/s (~3.1 m/s) before scale.topM (3000 m).
    // The top crossing of wg-climb-strong (>= 3.5 m/s) at xAt(1) must sit at the exact 3.5 m/s Lenschow altitude.
    const xMid = xAt(1);
    const strongYs = yCrossingsAtX(bands.find(b => b.className === 'wg-climb-strong')!.path, xMid);
    expect(strongYs.length).toBeGreaterThanOrEqual(2);
    const zStrongTop = yToHeight(scale, Math.min(...strongYs));
    const climbAtStrongTop = estimateThermalClimbAtHeight(zStrongTop, 500, 3800, 4000, null, 3.0).estimatedClimbMps!;
    expect(climbAtStrongTop).toBeGreaterThanOrEqual(3.4);
    expect(climbAtStrongTop).toBeLessThanOrEqual(3.6);
  });

  it('clips daylight-cropped horizontal edges at exact boundary crossing t without TOL overhang', () => {
    // Brackets sunrise/sunset with samples outside [leftBound, rightBound]:
    // frame 0 at x = -40 (TOL = 2800m), frame 1 at x = 140 (TOL = 1800m), frame 2 at x = 320 (TOL = 2900m), frame 3 at x = 500 (TOL = 1700m)
    // Chart plot spans [leftBound = 40, rightBound = 420].
    const groundM = 900;
    const envelopes = [
      resolveConvectiveEnvelope(groundM, 2800, 3000, null, 3.0),
      resolveConvectiveEnvelope(groundM, 1800, 2000, null, 2.0),
      resolveConvectiveEnvelope(groundM, 2900, 3100, null, 3.1),
      resolveConvectiveEnvelope(groundM, 1700, 1900, null, 1.9),
    ];
    const scale: WindgramScale = { top: 20, bottom: 300, floorM: 800, topM: 3200 };
    const leftBound = 40;
    const rightBound = 420;
    const colW = 180;
    const xAt = (t: number) => -40 + t * colW; // t=0 -> -40 (<40), t=1 -> 140, t=2 -> 320, t=3 -> 500 (>420)
    const tOfX = (x: number) => (x + 40) / colW;

    const bands = climbDomePaths(envelopes, xAt, scale, leftBound, rightBound);
    expect(bands.length).toBeGreaterThanOrEqual(3);

    const SUB_PIXEL_TOL = 0.15;
    for (const band of bands) {
      for (const { x, y } of parsePathVertices(band.path)) {
        expect(x).toBeGreaterThanOrEqual(leftBound - SUB_PIXEL_TOL);
        expect(x).toBeLessThanOrEqual(rightBound + SUB_PIXEL_TOL);
        const t = tOfX(x);
        const { floorM, usableTopM } = expectedEnvelopeAt(envelopes, 0, 3, t);
        expect(y, `${band.className} at (${x}, ${y})`).toBeGreaterThanOrEqual(heightToY(scale, usableTopM) - SUB_PIXEL_TOL);
        expect(y, `${band.className} at (${x}, ${y})`).toBeLessThanOrEqual(heightToY(scale, floorM) + SUB_PIXEL_TOL);
      }
    }

    // Specifically verify the outer band reaches leftBound and rightBound at the exact interpolated TOL crossings
    const marginalVerts = parsePathVertices(bands.find(b => b.className === 'wg-climb-marginal')!.path);
    const leftTopY = Math.min(...marginalVerts.filter(v => Math.abs(v.x - leftBound) <= 0.1).map(v => v.y));
    const rightTopY = Math.min(...marginalVerts.filter(v => Math.abs(v.x - rightBound) <= 0.1).map(v => v.y));
    const expectedLeftTopY = heightToY(scale, expectedEnvelopeAt(envelopes, 0, 3, tOfX(leftBound)).usableTopM);
    const expectedRightTopY = heightToY(scale, expectedEnvelopeAt(envelopes, 0, 3, tOfX(rightBound)).usableTopM);
    expect(Math.abs(leftTopY - expectedLeftTopY)).toBeLessThanOrEqual(SUB_PIXEL_TOL);
    expect(Math.abs(rightTopY - expectedRightTopY)).toBeLessThanOrEqual(SUB_PIXEL_TOL);
  });

  it('handles multi-run domes separated by null columns and single-hour spikes cleanly', () => {
    const groundM = 800;
    const scale: WindgramScale = { top: 20, bottom: 260, floorM: 700, topM: 3000 };

    // Single-hour spike: [null, env, null]
    const spikeEnvelopes = [null, resolveConvectiveEnvelope(groundM, 2400, 2600, null, 2.5), null];
    const spikeXAt = (t: number) => (t + 0.5) * 160;
    const spikeTOfX = (x: number) => x / 160 - 0.5;
    const spikeBands = climbDomePaths(spikeEnvelopes, spikeXAt, scale, 0, 480);
    expect(spikeBands.length).toBeGreaterThanOrEqual(2);
    for (const band of spikeBands) {
      for (const { x, y } of parsePathVertices(band.path)) {
        // Account for 0.1 px SVG x-rounding on the steep sqrt(frac) ramp-in/ramp-out tip.
        const envLo = expectedEnvelopeAt(spikeEnvelopes, 1, 1, spikeTOfX(x - 0.05));
        const envHi = expectedEnvelopeAt(spikeEnvelopes, 1, 1, spikeTOfX(x + 0.05));
        const yTopMin = Math.min(heightToY(scale, envLo.usableTopM), heightToY(scale, envHi.usableTopM));
        const yFloorMax = Math.max(heightToY(scale, envLo.floorM), heightToY(scale, envHi.floorM));
        expect(y).toBeGreaterThanOrEqual(yTopMin - 0.15);
        expect(y).toBeLessThanOrEqual(yFloorMax + 0.15);
      }
    }

    // Two separate convective runs with a dead null column in between: [env, env, null, env, env]
    const multiEnvelopes = [
      resolveConvectiveEnvelope(groundM, 2000, 2200, null, 2.0),
      resolveConvectiveEnvelope(groundM, 2300, 2500, null, 2.4),
      null,
      resolveConvectiveEnvelope(groundM, 2100, 2300, null, 2.2),
      resolveConvectiveEnvelope(groundM, 2500, 2700, null, 2.7),
    ];
    const colW = 120;
    const multiXAt = (t: number) => (t + 0.5) * colW;
    const multiBands = climbDomePaths(multiEnvelopes, multiXAt, scale, 0, 600);
    const marginalVerts = parsePathVertices(multiBands.find(b => b.className === 'wg-climb-marginal')!.path);
    const deadCenterX = multiXAt(2);
    // Both runs exist on either side of the null column, and no vertex crosses the dead column's center.
    expect(marginalVerts.some(v => v.x < deadCenterX - 5)).toBe(true);
    expect(marginalVerts.some(v => v.x > deadCenterX + 5)).toBe(true);
    expect(marginalVerts.every(v => Math.abs(v.x - deadCenterX) > 2)).toBe(true);
  });
});
