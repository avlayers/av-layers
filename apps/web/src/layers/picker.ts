/** What the layer picker reads: why a layer or an overlay has no data at this time, and the forecast models of the place. */
import { blank, mapReading, worstLack, type MapItem, type Reading, type Run } from '@av/feed';
import {
  chosen,
  dayOf,
  feed,
  forecastPlace,
  fullHour,
  middle,
  msOf,
  noonOf,
  runAt,
  S,
  viewArea,
  viewFeed,
  whyMissing,
  type Lack,
  type Overlay
} from '@av/state';
import { layerReading, windArea, xcDayAt, xcHour } from '../map/fields.ts';
import { isTooWide } from '../map/launches.ts';
import type { Colour } from '../map/layers.ts';
import { canDraw, overlayLack } from '../map/overlays.ts';
import { mapHour } from '../map/tools.ts';
import { isMapHidden } from '../parts/pane/index.ts';

export function layerLack(id: Colour, isOpen: boolean): Lack | null {
  if (isOpen && !isMapHidden()) return whyMissing(layerReading(id));
  const { box, step } = viewArea();
  const ms = msOf(id === 'xc' ? xcHour() : mapHour());
  let item: MapItem = 'wind';
  if (id !== 'speed') item = id === 'top' && S.above ? 'rise' : id;
  const height = id === 'speed' ? S.map.height : undefined;
  const day = id === 'xc' && S.xc.window === 'day' ? xcDayAt(xcHour()) : undefined;
  return whyMissing(viewFeed().layerLack(item, ms, box, chosen(), step, height, day));
}
export function overlayButtonLack(id: Overlay, isOn: boolean): Reading<never> | null {
  if (isOn && canDraw(id) && !isMapHidden()) return overlayLack(id);
  const f = viewFeed();
  if (id === 'launches') return isTooWide() || f.online ? null : blank('offline');
  const { box, step } = id === 'wind' ? windArea() : viewArea();
  const choice = chosen();
  if (id === 'meeting' || id === 'pressure') return f.layerLack(id, fullHour(mapHour()), box, choice, step);
  const ms = msOf(mapHour());
  const ask = (item: MapItem, h?: typeof S.map.height) => f.layerLack(item, ms, box, choice, step, h);
  if (id === 'rain') return worstLack([ask('rain'), ask('storm')]);
  return id === 'wind' ? ask('wind', S.map.height) : ask(id === 'cloud' ? 'cover' : id);
}
interface Here {
  readonly day: number;
  readonly runs: readonly Run[];
  /** The model of the rest of the app at noon. */
  readonly best: string | undefined;
}
/** The models with the best one of the open day. With none, no model covers the place. */
export function modelsHere(): Reading<Here> {
  const day = dayOf(S.t);
  const at = forecastPlace() ?? middle();
  const here = feed().runs(at);
  if (here.state === 'ready' && !here.value.length) return here.rest ?? blank('outside');
  return mapReading(here, runs => ({ day, runs, best: runAt(at, noonOf(day))?.model }));
}
