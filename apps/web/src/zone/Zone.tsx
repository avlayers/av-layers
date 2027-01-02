/** The airspace page: one zone from the side, with the ground and the lift of the hour. */
import type { ComponentChildren } from 'preact';
import type { Airspace } from '@av/feed';
import { isSamePlace, isWide, S } from '@av/state/view';
import { IconButton, Sign, Svg } from '@av/ui';
import { nameAround } from '../map/near.ts';
import { Head, judged } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { callAt } from './call.ts';
import './commands.ts';
import { cutNow, zoneIn } from './cut.ts';
import './onmap.ts';
import { cutPicture } from './picture.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** Height of the picture, px. */
const HIGH = 196;
const WIDE_HIGH = 320;
const CODES: Readonly<Record<string, string>> = {
  P: 'Prohibited area',
  R: 'Restricted area',
  Q: 'Danger area',
  TRA: 'Temporary reserved area',
  TSA: 'Temporary segregated area',
  TMZ: 'Transponder mandatory zone',
  RMZ: 'Radio mandatory zone'
};
interface ZoneRowProps {
  readonly zone: Airspace;
  readonly children: ComponentChildren;
}
/** Class, name and active hours. The verdict above is about the air at the place, so it is not beside the name. */
function ZoneRow({ zone: { cls, name, hours }, children }: ZoneRowProps) {
  const active = hours.state === 'ready' ? hours.value : null;
  const code = cls && (CODES[cls] ?? `Class ${cls}`);
  return (
    <div class="zone-row">
      {cls && (
        <b class="zone-class" data-hold={code}>
          <span aria-hidden="true">{cls}</span>
          <span class="sr-only">{code}</span>
        </b>
      )}
      <h2>{name}</h2>
      <Sign
        icon="clock"
        name={active ? 'Active' : 'NOTAM'}
        more={active ? `Active ${active}` : 'Activation times: NOTAM'}
      />
      {active}
      {children}
    </div>
  );
}
const Others = () => (
  <>
    <IconButton act="zone-next:-1" icon={paneIcons.prev} label="Previous zone" word="" bold />
    <IconButton act="zone-next:1" icon={paneIcons.next} label="Next zone" word="" bold />
  </>
);
/** The open place, or the one on a route or a glide. */
function nameNow(): string {
  const { site, zone } = S;
  if (!zone) return '';
  return site && isSamePlace(site.at, zone.at) ? site.name : nameAround(zone.at);
}
function Zone({ w }: { readonly w: number }) {
  const reading = cutNow();
  if (reading.state !== 'ready')
    return (
      <>
        <Head />
        <Nothing of={reading} />
      </>
    );
  const cut = reading.value;
  const zone = zoneIn(cut)?.zone;
  return (
    <>
      <Head {...judged(callAt(cut, S.t))} title={nameNow()} />
      {zone && <ZoneRow zone={zone}>{cut.zones.length > 1 && <Others />}</ZoneRow>}
      <Svg {...cutPicture(cut, w, isWide() ? WIDE_HIGH : HIGH)} />
    </>
  );
}
export const zonePane: PaneView = { Body: Zone, folds: true };
