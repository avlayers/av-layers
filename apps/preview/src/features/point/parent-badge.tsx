import type { DisplayUnits, PointCardStars } from '@av/client';
import { KPH_PER_MPS, displayedGustSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { Glyph } from '../../ui/glyphs';
import { hazardItems } from './hazard-items';
import { parentLookup, type ParentReading } from '@av/client/route/parent';
import type { ParentRequest } from './parent-check';

export async function compareParent({ api, child, point, validMs, cold, withdrawn }: ParentRequest, signal: AbortSignal, onClear?: (clear: boolean) => void, invalidate?: () => void, heldOnly = false) {
  const parent = await parentLookup(api, child, signal, withdrawn, heldOnly ? 'held' : undefined);
  const check = parent?.lookup({ ...point, validMs });
  if (heldOnly && (!check || check.build)) return undefined;
  if (!parent || !check) { onClear?.(false); return null; }
  let reading = check.reading;
  if (cold && !reading.assessment && globalThis.navigator?.onLine === false) {
    const stored = await cold().then(read => read(child, [{ ...point, validMs }], [reading], signal)).catch(() => null);
    reading = stored?.[0] ?? reading;
  } else if (check.build && api.sample) {
    const { lat, lon } = point;
    const hit = await api.sample(check.build, { ...check.request, lat, lon }).catch(() => null);
    reading = check.accept(hit?.frames[0]);
  }
  reading = parent.finish([reading], invalidate)[0]!;
  const clear = reading.state === 'clear';
  onClear?.(clear);
  return clear ? null : { reading, Badge };
}

function Badge({ reading, stars, units }: { reading: ParentReading; stars?: PointCardStars | null; units: DisplayUnits }) {
  const { assessment, model, child, cycle, forcing, exactForcing, gustType } = reading;
  const known = reading.state === 'warning';
  const hazards = known && assessment ? hazardItems(assessment) : [];
  const childItems = stars ? hazardItems(stars) : [];
  const gust = assessment?.gust.state === 'value' ? displayedGustSpeed(assessment.gust.kmh / KPH_PER_MPS, units) : null;
  const wind = gust === null ? '' : ` ${gust} ${windSpeedUnitLabel(units)}`;
  const stamp = (time: string | null) => time ? new Date(time).toISOString().slice(0, 13).replace('T', ' ') + 'Z' : '?';
  const stamped = stamp(cycle), fallbackRun = !exactForcing && cycle !== null;
  const laterRun = fallbackRun && forcing !== null && Date.parse(cycle) > Date.parse(forcing);
  const runHour = fallbackRun ? ` ${stamped.slice(11)}` : '';
  const detail = [`${model} ${stamped}${laterRun ? ' · later run' : ''}`, hazards.map(h => h.word).join(' · '), wind && gustType + wind,
    `${child} forcing ${stamp(forcing)}`].filter(Boolean).join('\n');
  return <>
    <button type="button" class="parent-check" data-warning={known || undefined} popovertarget="parent-run"
      title={detail} aria-label={detail} onClick={event => event.stopPropagation()}>
      <span class="parent-model">{model}{runHour}</span> {known ? hazards.filter(h => !childItems.some(c => c.glyph === h.glyph)).map(h =>
        <Glyph key={h.glyph} id={h.glyph} width={12} height={12} />) : '?'}
      {known && wind}
    </button>
    <span popover="auto" id="parent-run" class="parent-run">{detail}</span>
    <span class="parent-child">{child}{stars?.status === 'valid' && stars.stars === 0 ? ' 0★' : ''}</span>
  </>;
}
