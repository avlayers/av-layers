/** One sign over the map for what is wrong with it: no signal, something that did not come, or an old forecast. */
import { lackOf, type Reading, type Run } from '@av/feed';
import type { IconName } from '@av/tokens/icons';
import { Icon, Loading } from '@av/ui';
import { forecastAt } from '../core/bars.ts';
import { OVERLAYS, S } from '../core/state.ts';
import { feed, momentText, runAt, weekOf } from '../core/world.ts';
import { layerReading } from '../map/fields.ts';
import { shownLayer } from '../map/layers.ts';
import { missingOverlays, OVERLAY_INFO, overlayLack } from '../map/overlays.ts';

/** What is wrong with the forecast: the sign, what the numbers on the screen come from instead, and both in words. */
interface Trouble {
  readonly icon: IconName;
  readonly from: string;
  readonly say: string;
}
function troubleWith(lack: Reading<never> | null, run: Run | null): Trouble | null {
  const made = run ? momentText(run.cycle) : '';
  if (!feed().online)
    return { icon: 'nosignal', from: made, say: made ? `No signal. This forecast is from ${made}` : 'No signal' };
  if (lack?.state === 'blank') {
    if (lack.why === 'outside') return { icon: 'globe', from: '', say: 'No forecast here' };
    const name = run?.name ?? '';
    return {
      icon: 'off',
      from: name,
      say: name ? `Not all of it loaded. This is ${name}` : 'The forecast did not load'
    };
  }
  return run?.late ? { icon: 'clock', from: made, say: `The next forecast is late. This one is from ${made}` } : null;
}
const isWaiting = (lack: Reading<never> | null): boolean => lack?.state === 'loading';
/** Something on the map is still on its way. */
function isMapLoading(): boolean {
  const layer = shownLayer();
  return (
    (layer !== null && isWaiting(lackOf(layerReading(layer)))) ||
    OVERLAYS.some(id => S.map[id] && isWaiting(overlayLack(id)))
  );
}

export function Signal() {
  const at = forecastAt();
  const lack = at && lackOf(weekOf(at));
  const trouble = troubleWith(lack, at && runAt(at, S.t));
  const missing = missingOverlays().map(id => OVERLAY_INFO[id]);
  const lost = missing.length ? `Not on the map: ${missing.map(({ name }) => name.toLowerCase()).join(', ')}` : '';
  const { icon = 'off', from = '', say = '' } = trouble ?? {};
  return (
    <>
      {(!at || isWaiting(lack) || isMapLoading()) && <Loading label="Loading the forecast" />}
      {(trouble || lost) && (
        <div class="signal" role="status" data-late={icon === 'clock' ? '' : undefined}>
          <button data-act="retry" aria-label={[say, lost, 'Try again'].filter(Boolean).join('. ')}>
            <Icon id={icon} size={18} weight={2.4} />
            {from}
            {missing.map(overlay => (
              <Icon key={overlay.name} id={overlay.icon} size={17} weight={2.2} />
            ))}
          </button>
        </div>
      )}
    </>
  );
}
