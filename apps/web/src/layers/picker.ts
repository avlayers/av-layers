/** What the layer picker reads: why a layer or an overlay has no data at this time, and the forecast models of the place. */
import { blank, worstLack, type MapItem, type Reading } from '@av/feed';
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
/** The models with the best one of the open day; null while they are not known. */
export function modelsHere() {
  const day = dayOf(S.t);
  const at = forecastPlace() ?? middle();
  const runs = feed().runs(at);
  if (runs.state !== 'ready') return null;
  return { day, runs: runs.value, best: runAt(at, noonOf(day))?.model };
}
