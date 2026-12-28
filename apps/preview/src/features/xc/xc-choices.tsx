import type { XcPolarId } from '@av/contracts/layers';
import { METRES_PER_MILE } from '@av/contracts/units';

export const WING_CHOICES: readonly (readonly [XcPolarId, string, string])[] = [
  ['pg-club', 'Club', 'Club paraglider'],
  ['pg-sport', 'Sport', 'Sport paraglider'],
  ['pg-comp', 'Comp', 'Comp paraglider'],
  ['hang-glider', 'HG', 'Hang glider']
];
export const dispDist = (km: number, imp: boolean) => Math.round(imp ? (km * 1000) / METRES_PER_MILE : km);

/** Only the map key owns the xc-* button ids. The route wing picker can be open alongside it. */
export function xcChoiceRow<T extends string>(
  host: 'key' | 'route',
  label: string,
  current: T,
  items: readonly (readonly [id: T, text: string, tip?: string, symbol?: string])[],
  pick: (id: T) => void
) {
  const key = host === 'key';
  return (
    <div class={key ? 'more-row' : 'route-speed-head'} role="group" aria-label={label}>
      <span class={key ? 'more-row-label' : 'route-pop-label'}>{label}</span>
      <span class={key ? 'more-choices' : 'route-wing-choices route-speed-mode'}>
        {items.map(([id, text, tip, symbol]) => (
          <button key={id} id={key ? `xc-${id}` : undefined} type="button" aria-pressed={current === id}
            aria-label={tip ?? text} title={tip} onClick={() => pick(id)}>
            {symbol ? <><span aria-hidden="true">{`${symbol} `}</span>{text}</> : text}
          </button>
        ))}
      </span>
    </div>
  );
}
