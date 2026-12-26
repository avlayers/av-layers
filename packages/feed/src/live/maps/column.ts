/** What a mark of the map needs from the column of the model, and the tiles do not have. */
import type { FrameSample, PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import type { Hour } from '@av/sky';
import { boltonLclHeightMetersAgl } from '@av/thermodynamics';
import { shareOf } from '../air.ts';
import type { Pair } from '../frames.ts';
import { checksIn } from '../risks.ts';

export interface Column {
  /** Ground of the model, m above the sea. */
  readonly ground: number | null;
  readonly sight: number | null;
  /** Middle cloud, 0 to 1. */
  readonly mid: number | null;
  /** The warnings and the stars of the forecast, for the rain and the gusts at a place. */
  readonly checks: (here: Pick<Hour, 'rain' | 'gust'>) => Pick<Hour, 'risks' | 'stars'>;
}

const RATING: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'storm-level'];
const OTHERS: readonly LayerId[] = ['visibility', 'cloud-cover-mid'];
/** The layers of a column that a run has. */
export function columnLayers({ manifest: { layers } }: PinnedBuild): readonly LayerId[] {
  const rating = layers.includes('star-rating-reason') ? RATING : [];
  return [...rating, ...OTHERS].filter(layer => layers.includes(layer));
}
const valueIn = ({ layers }: Pick<FrameSample, 'layers'>, layer: LayerId): number | null => {
  const cell = layers[layer];
  return cell?.status === 'valid' ? cell.value : null;
};

const [LCL, TEMP, DEW] = ['surface-lcl-msl', 'sfc-temp-c', 'sfc-dewpoint-c'] as const;
/** The layers that tell the ground. No layer has it directly. */
export const GROUND_LAYERS: readonly LayerId[] = [LCL, TEMP, DEW];
/** The condensation level of the API is the ground plus a height that follows from the temperature and the dew point. */
export function groundIn(frame: FrameSample): number | null {
  const [lcl, temp, dew] = [valueIn(frame, LCL), valueIn(frame, TEMP), valueIn(frame, DEW)];
  return lcl === null || temp === null || dew === null ? null : lcl - boltonLclHeightMetersAgl(temp, dew);
}

const served = (value: number) =>
  ({ status: 'valid', value, support: 0, interpolated: true, surfaceId: 'native' }) as const;
export function columnFrom({ now, next }: Pair<FrameSample>, build: PinnedBuild, ground: number | null): Column {
  const mid = valueIn(now, 'cloud-cover-mid');
  return {
    ground,
    sight: valueIn(now, 'visibility'),
    mid: mid === null ? null : shareOf(mid),
    checks({ rain, gust }) {
      const here = {
        ...(rain !== null && { 'precip-rate': served(rain) }),
        ...(gust !== null && { 'wind-gust-10m': served(gust) })
      };
      const later = { layers: { ...next.layers, ...here } };
      const nearest = now === next ? later : { layers: { ...now.layers, ...here } };
      const { risks, stars } = checksIn({ now: nearest, next: later }, build);
      return { risks, stars };
    }
  };
}
