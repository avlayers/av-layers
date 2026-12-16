import { routeSampleValues, type RouteSampleValues } from '@av/client';
import { fixtureBuild } from './forecast-fixture';

export const northbound = [{ lat: 40.3065, lon: 44.7 }, { lat: 40.8461, lon: 44.7 }];
export const departureBuild = fixtureBuild({
  model: 'av-wrf', frames: Array.from({ length: 8 }, (_, h) => {
    const validTime = new Date(Date.UTC(2026, 2, 30, 6 + h)).toISOString();
    return { id: `f${h}`, validTime, intervalStart: new Date(Date.UTC(2026, 2, 30, 5 + h)).toISOString(), intervalEnd: validTime };
  })
});

/** A first-frame headwind delays arrival at km 7 into a storm in the next frame. */
const clear = { ...routeSampleValues({ layers: {} }), covered: true, liftMslM: 2500, climbMps: 2, windFromDeg: 0 };
export function delayedStorm({ atM, frame }: { atM: number; frame: string | null }): RouteSampleValues | null {
  if (!frame) return null;
  return { ...clear, windMps: frame === 'f0' ? 10 / 3.6 : 0, hazard: frame === 'f1' && atM >= 6500 && atM <= 8000 ? 'storm' : null };
}
