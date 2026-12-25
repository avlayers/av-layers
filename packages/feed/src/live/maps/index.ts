/** What the forecast says over a whole view at one hour: colours, winds, lines, and the hour at every launch on the map. */
import type { Box, LatLon } from '@av/pilot';
import type { Choice, Field, FieldId, LineId, Lines, WindField, WindHeight } from '../../feed.ts';
import type { Reading } from '../../reading.ts';
import { createRisks } from '../risks.ts';
import { createDoor, type DoorOptions } from './door.ts';
import { fieldAt } from './fields.ts';
import { createHours } from './hours.ts';
import { linesAt } from './lines.ts';
import { createFaces } from './ridge/faces.ts';
import { ridgeAt } from './ridge/index.ts';
import { cellOf } from './tiles.ts';
import { windAtHeight } from './winds.ts';

interface MapOptions extends DoorOptions {
  /** Fetches files that never change. */
  readonly fetchFile: typeof fetch;
}
export function createMaps({ fetchFile, ...options }: MapOptions) {
  const door = createDoor(options);
  const { asks, source } = options;
  const facesOver = createFaces({ asks, base: source.baseUrl, fetchImpl: fetchFile });
  return {
    shotAt: (place: LatLon, ms: number, choice: Choice) => door.shotAt(place, ms, choice),
    field: (id: FieldId, ms: number, box: Box, choice: Choice): Reading<Field> =>
      id === 'ridge' ? ridgeAt(door, facesOver, ms, box, choice) : fieldAt(door, id, ms, box, choice),
    wind: (height: WindHeight, ms: number, box: Box, choice: Choice): Reading<WindField> =>
      windAtHeight(door, height, ms, box, choice),
    lines: (id: LineId, ms: number, box: Box, choice: Choice): Reading<Lines> => linesAt(door, id, ms, box, choice),
    hours: createHours(door, createRisks(options.api, asks, cellOf)),
    dispose: () => door.dispose()
  };
}
export type Maps = ReturnType<typeof createMaps>;
