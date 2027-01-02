/** The line of values above the side view of a glide: at the wing, and beside them the glide ratios. */
import type { Glide } from '@av/pilot';
import { format } from '@av/state/view';
import { Icon } from '@av/ui';
import { WindValue } from '@av/charts';
import { useBeat } from '../parts/hooks.ts';
import { ZoneAt } from '../parts/ZoneAt.tsx';
import { windOnPath, type GlideNow } from './model.ts';
import { heightOf, wingOn } from './wing.ts';
import { paneIcons } from '@av/tokens/pane-icons';

const ratio = (value: number): string => (value > 99 || !Number.isFinite(value) ? '–' : value.toFixed(1));
/** The glide ratio that the goal needs, and the one of the wing in this air. */
function Ratios({ line: { ok, neededRatio, wingRatio, hasWind } }: { readonly line: Glide }) {
  const [needed, own] = [ratio(neededRatio), ratio(hasWind ? wingRatio : NaN)];
  const label = `Required glide ratio ${needed}, achievable ${own}`;
  return (
    <span class="ratios" role="img" aria-label={label} data-hold={label}>
      <Icon id={paneIcons.flag} size="xs" />
      <b data-verdict={hasWind && !ok ? 'no' : undefined}>{needed}</b>
      <Icon id="glide" size="xs" />
      {own}
    </span>
  );
}
export function GlideValues({ now, line }: { readonly now: GlideNow; readonly line: Glide }) {
  useBeat();
  const { height, rise, wind, units } = format();
  const here = wingOn(line);
  const { at, z, ground, speed } = here;
  return (
    <div class="values" role="group" aria-label="Values on the glide">
      <div>
        <b>
          {height(z)} <small>{units.height}</small>
        </b>
        <span>
          +{rise(heightOf(here))} <small>AGL</small>
        </span>
        <WindValue format={format()} wind={windOnPath(now, here)} />
        <span data-hold="Ground speed">
          <Icon id={paneIcons.gauge} size="xs" />
          <span class="sr-only">Ground speed </span>
          {line.hasWind ? (
            <>
              {wind(speed)} <small>{units.wind}</small>
            </>
          ) : (
            <>
              <span aria-hidden="true">–</span>
              <span class="sr-only">unknown</span>
            </>
          )}
        </span>
        <ZoneAt at={at} z={z} ground={ground} zones={now.zones} />
      </div>
      <Ratios line={line} />
    </div>
  );
}
