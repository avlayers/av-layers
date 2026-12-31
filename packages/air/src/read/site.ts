/** The air of an hour judged at a launch: rain, sleet or snow in the air 2 m above it, not at the model's ground. */
import { pressureAt } from '../air.ts';
import { perObject } from '../cache.ts';
import type { Hour } from '../hour.ts';
import { groundAir } from './ground.ts';
import type { Air, Precipitation } from './model.ts';
import { read } from './index.ts';

/**
 * The hour as a launch at `z` sees it: the air 2 m above the launch at its pressure, over the model's air above its own ground (its 2 m air and
 * levels). Null where that air is the model's own (at its ground), unknown (more than 1,000 m below it), or without the dew point the
 * model has. Read like any hour, so its rain, sleet or snow comes from the one rule, `kindOf`, its warm nose and melting height from this column.
 */
function siteHour(hour: Hour, z: number): Hour | null {
  const { ground, temp, dew, u, v, levels } = hour;
  if (z === ground) return null;
  const at = groundAir(hour, z);
  if (at.temp === null || (at.dew === null && dew !== null)) return null;
  // As v1's `siteAir` (windgram meteogram.ts) does.
  const pressure = (hour.pressure ?? pressureAt(ground)) * (pressureAt(z) / pressureAt(ground));
  return {
    ...hour,
    ground: z,
    temp: at.temp,
    dew: at.dew,
    pressure,
    // The model's column as `column` keeps it (its 2 m air, levels more than 12 m above its ground), built here to keep `column` out of the entry's exports.
    levels: [{ z: ground + 2, temp, dew, u, v, up: null }, ...levels.filter(level => level.z > ground + 12)]
  };
}
/** The model's rain with its kind and melting height judged at a launch at `z`; the model's where that air is not known. */
function precipitationAt(hour: Hour, z: number, model: Precipitation): Precipitation {
  const site = siteHour(hour, z);
  const { kind, melts } = (site && read(site).precipitation) ?? model;
  return kind === model.kind && melts === model.melts ? model : { ...model, kind, melts };
}
const byHeight = perObject((_: Hour) => new Map<number, Air>());
/** `read(hour)`, with its rain, sleet or snow judged at a launch at `z`. The same object where that changes nothing. */
export function readAt(hour: Hour, z: number): Air {
  const air = read(hour);
  if (!air.precipitation) return air;
  const made = byHeight(hour);
  let at = made.get(z);
  if (!at) {
    const precipitation = precipitationAt(hour, z, air.precipitation);
    made.set(z, (at = precipitation === air.precipitation ? air : { ...air, precipitation }));
  }
  return at;
}
