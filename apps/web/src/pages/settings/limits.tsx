/** The limits of the pilot, as sliders. */
import { DEFAULT_LIMITS, LIMIT_COLOURS, LIMIT_IDS, LIMIT_RANGES, type LimitId } from '@av/pilot';
import { format, limitsNow, limitsOf, S } from '@av/state/view';
import type { IconName } from '@av/tokens/icons';
import { Icon, Slider } from '@av/ui';
import './limitslider.ts';

const LIMITS = {
  wind: { icon: 'sock', name: 'Max wind' },
  gust: { icon: 'gust', name: 'Max gusts' }
} as const satisfies Record<LimitId, { readonly icon: IconName; readonly name: string }>;
function LimitRow({ id }: { readonly id: LimitId }) {
  const { icon, name } = LIMITS[id];
  const now = limitsNow()[id];
  const value = format().wind(now);
  const { wind: unit } = format().units;
  return (
    <div class="limit">
      <Icon id={icon} />
      <span aria-hidden="true">{name}</span>
      <output>
        {value}
        <small>{unit}</small>
      </output>
      <Slider
        slide={`limit:${id}`}
        label={name}
        now={now}
        range={LIMIT_RANGES[id]}
        text={`${value} ${unit}`}
        colours={LIMIT_COLOURS[id]}
        usual={DEFAULT_LIMITS[id]}
      />
    </div>
  );
}
const isDefault = (): boolean => LIMIT_IDS.every(id => Math.abs(limitsOf(S)[id] - DEFAULT_LIMITS[id]) < 0.01);
export const LimitRows = () => (
  <section>
    <h2>
      Limits
      {!isDefault() && <button data-act="default-limits">Reset</button>}
    </h2>
    {LIMIT_IDS.map(id => (
      <LimitRow key={id} id={id} />
    ))}
  </section>
);
