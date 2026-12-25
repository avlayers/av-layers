/** What the forecast says over a whole view at one hour: colours, winds, lines, and the hour at every launch on the map. */
import type { Box, LatLon, Relief } from '@av/pilot';
import type { Choice, Field, FieldId, Lines, WindField, WindHeight } from '../../feed.ts';
import type { Reading } from '../../reading.ts';
import { createRisks } from '../risks.ts';
import { createDoor, type DoorOptions } from './door.ts';
import { fieldAt } from './fields.ts';
import { createHours } from './hours.ts';
import { linesAt } from './lines.ts';
import { cellOf } from './tiles.ts';
import { ridgeAt, windAtHeight } from './winds.ts';

interface MapOptions extends DoorOptions {
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
}
export function createMaps({ relief, ...options }: MapOptions) {
  const door = createDoor(options);
  return {
    shotAt: (place: LatLon, t: number, choice: Choice) => door.shotAt(place, t, choice),
    field: (id: FieldId, t: number, box: Box, choice: Choice): Reading<Field> =>
      id === 'ridge' ? ridgeAt(door, relief, t, box, choice) : fieldAt(door, id, t, box, choice),
    wind: (height: WindHeight, t: number, box: Box, choice: Choice): Reading<WindField> =>
      windAtHeight(door, height, t, box, choice),
    lines: (id: 'pressure' | 'meeting', t: number, box: Box, choice: Choice): Reading<Lines> =>
      linesAt(door, id, t, box, choice),
    hours: createHours(door, createRisks(options.api, options.asks, cellOf)),
    dispose: () => door.dispose()
  };
}
export type Maps = ReturnType<typeof createMaps>;
