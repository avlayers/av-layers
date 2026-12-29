import type { XcPolarId } from '@av/contracts/layers';
import { METRES_PER_MILE } from '@av/contracts/units';
import type { RouteEstimateResponse, SuggestedXcRoute, XcWindowMode } from '@av/contracts/xc-route';

export const WING_CHOICES: readonly (readonly [XcPolarId, string, string])[] = [
  ['pg-club', 'Club', 'Club paraglider'],
  ['pg-sport', 'Sport', 'Sport paraglider'],
  ['pg-comp', 'Comp', 'Comp paraglider'],
  ['hang-glider', 'HG', 'Hang glider']
];

export const WINDOW_CHOICES: readonly (readonly [XcWindowMode, string])[] = [
  ['hour', 'From hour'],
  ['day', 'Day peak']
];

export const UNFLYABLE_TIP: Readonly<Record<NonNullable<RouteEstimateResponse['summary']['unflyableReason']>, string>> = {
  hazard: 'Hazard at start',
  unavailable: 'No XC task',
  'no-lift': 'No lift',
  'outside-domain': 'Outside coverage',
  'no-daylight': 'Night'
};

export function xcTaskCue(found: SuggestedXcRoute): readonly ['grid-edge' | 'warn', string] | null {
  if (found.domainClipped) return ['grid-edge', 'Model edge'];
  return found.robustLate30m ? null : ['warn', 'Tight window'];
}

export const dispDist = (km: number, imp: boolean) => Math.round(imp ? (km * 1000) / METRES_PER_MILE : km);

export function xcChoiceRow<T extends string>(
  label: string,
  cur: T,
  items: readonly (readonly [id: T, text: string, tip?: string, sym?: string])[],
  pick: (v: T) => void,
  route = false
) {
  return (
    <div class={route ? 'route-speed-head' : 'more-row'} role="group" aria-label={label}>
      <span class={route ? 'route-pop-label' : 'more-row-label'}>{label}</span>
      <span class={route ? 'route-wing-choices route-speed-mode' : 'more-choices'}>
        {items.map(([id, text, tip, sym]) => (
          <button key={id} id={route ? undefined : `xc-${id}`} type="button" aria-pressed={cur === id} aria-label={text === 'HG' && tip ? `HG: ${tip}` : tip ?? text} title={tip} onClick={() => pick(id)}>
            {sym ? <><span aria-hidden="true">{`${sym} `}</span>{text}</> : text}
          </button>
        ))}
      </span>
    </div>
  );
}
