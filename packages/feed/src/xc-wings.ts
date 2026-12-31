import { KPH_PER_MPS } from '@av/contracts/units';
import { XC_POLARS, XC_POLAR_SPECS } from '@av/contracts/xc-polars';
import type { Wing } from '@av/pilot';
import type { XcPolar } from './feed.ts';

/** Full speed-bar wing polars in SI units derived from `@av/contracts/xc-polars`. */
const barWing = (kmhSpeed: number, sinkMps: number): Wing => {
  const speed = kmhSpeed / KPH_PER_MPS;
  return { speed, ratio: speed / sinkMps, sink: 0 };
};
export const XC_POLAR_WINGS: Readonly<Record<XcPolar, Wing>> = /* @__PURE__ */ (() =>
  Object.fromEntries(
    XC_POLARS.map(id => {
      const { maxSpeedKmh, maxSpeedSinkMps } = XC_POLAR_SPECS[id];
      return [id, barWing(maxSpeedKmh, maxSpeedSinkMps)];
    })
  ) as Record<XcPolar, Wing>)();
