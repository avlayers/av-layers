import type { Route3DCallbacks, Route3DSample, Route3DTelemetry } from './contract.ts';

export const windFromDeg = (u: number, v: number): number => (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;

export function pointTelemetry(s: Route3DSample, metres: number, groundM: number): Route3DTelemetry {
  const { windU, windV } = s;
  const hasWind = windU !== null && windV !== null;
  const windFrom = hasWind ? windFromDeg(windU, windV) : null;
  const altM = s.topM ?? groundM;
  return {
    timeMs: s.timeMs,
    metres,
    altM,
    groundM,
    aglM: Math.max(0, altM - groundM),
    groundSpeedMps: 0,
    headingDeg: windFrom ?? 0,
    courseDeg: windFrom ?? 0,
    varioMps: s.climbMps,
    glideRatio: null,
    windSpeedMps: hasWind ? Math.hypot(windU, windV) : null,
    windFromDeg: windFrom,
    gustMps: s.gustMps ?? null,
    phase: 'point',
    verdict: s.verdict
  };
}

/** Even at the same clock and position a refresh can change any field of the flat readout. */
export function reportChanges(report: Route3DCallbacks['onTelemetry']) {
  let previous = '';
  return (next: Route3DTelemetry) => {
    const key = JSON.stringify(next);
    if (key === previous) return;
    previous = key;
    report?.(next);
  };
}
