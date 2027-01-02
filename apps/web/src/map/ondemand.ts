/** What is off on the map at first, in one bundle: barbs, isobars, the numbers of a layer, its highs and lows, and the limits of the airspace. */
import { drawAirspace } from './lines.ts';
import { drawPressure } from './isobars.ts';
import { drawNoData } from './nodata.ts';
import { drawNumbers, drawPeaks } from './numbers.ts';
import { drawBarbs } from './windmarks.ts';
import { drawZoneNames } from './zonenames.ts';

export const ON_DEMAND = { drawAirspace, drawBarbs, drawNoData, drawNumbers, drawPeaks, drawPressure, drawZoneNames };
