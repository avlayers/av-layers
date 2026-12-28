/** Cache the map's 15° solar-day windows over a shared XC tile. */
import type { PinnedBuild, PreparationLease } from '@av/client';
import { prepareXcTile, xcDay } from '@av/client/xc-sample';
import { solarDayWindow } from '@av/contracts/xc-day';
import type { XcTile } from '@av/contracts/xc-file';
import { HOUR_MS } from '@av/sky/math';

type Day = ReturnType<typeof xcDay>;
export type PreparedTile = ReturnType<typeof prepareXcTile> & {
  readonly lease: PreparationLease;
  readonly allFrameValidMs: Float64Array;
  readonly detailSet: ReadonlySet<number>;
  dayHour: number;
  readonly dayByZone: Map<number, Day | null>;
};

export function prepareTile(tile: XcTile, build: PinnedBuild, lease: PreparationLease): PreparedTile {
  const prep = prepareXcTile(tile, build);
  return {
    ...prep,
    lease,
    allFrameValidMs: Float64Array.from(
      build.manifest.frames.filter(f => prep.byFrame.has(f.id)),
      f => Date.parse(f.validTime)
    ),
    detailSet: new Set(tile.detailTiles ?? []),
    dayHour: NaN,
    dayByZone: new Map()
  };
}

export function solarDayIndices(prep: PreparedTile, lonDeg: number, refMs: number): Day | undefined {
  const hour = Math.floor(refMs / HOUR_MS);
  if (prep.dayHour !== hour) {
    prep.dayHour = hour;
    prep.dayByZone.clear();
  }
  const zone = Math.round(lonDeg / 15);
  let day = prep.dayByZone.get(zone);
  if (day === undefined) {
    const { startMs, noonMs, endMs } = solarDayWindow(zone * 15, refMs);
    // A mapped afternoon distinguishes polar night from a truncated morning-only run.
    day = prep.allFrameValidMs.some(ms => ms >= noonMs && ms < endMs) ? xcDay(prep, startMs, endMs) : null;
    prep.dayByZone.set(zone, day);
  }
  return day ?? undefined;
}
