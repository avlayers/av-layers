/** The airspace page: one zone from the side, with the ground and the lift of the hour. */
import type { ComponentChildren } from 'preact';
import type { Airspace } from '@av/feed';
import { Fab, Icon, IconButton, Svg } from '@av/ui';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { LineCorners } from '../parts/doors.tsx';
import { Head, judged } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { callAt } from './call.ts';
import './commands.ts';
import { cutNow, zoneIn } from './cut.ts';
import './onmap.ts';
import { cutPicture } from './picture.ts';

/** Height of the picture, px. */
const HIGH = 196;
const WIDE_HIGH = 320;
interface ZoneRowProps {
  readonly zone: Airspace;
  readonly children: ComponentChildren;
}
/** Class, name and active hours. The verdict above is about the air at the place, so it is not beside the name. */
function ZoneRow({ zone: { cls, name, hours }, children }: ZoneRowProps) {
  const active = hours.state === 'ready' ? hours.value : null;
  return (
    <div class="zone-row">
      {cls && (
        <b class="zone-class" data-hold={`Class ${cls}`}>
          {cls}
        </b>
      )}
      <h2>{name}</h2>
      <span class="zone-hours" data-hold={active ? `Active ${active}` : 'Activation times: NOTAM'}>
        <Icon id="clock" size="sm" />
        {active ?? <Icon id="off" size="sm" />}
      </span>
      {children}
    </div>
  );
}
const Others = () => (
  <>
    <IconButton act="zone-next:-1" icon="prev" label="Previous zone" bold />
    <IconButton act="zone-next:1" icon="next" label="Next zone" bold />
  </>
);
function Zone({ w }: { readonly w: number }) {
  const reading = cutNow();
  if (reading.state !== 'ready')
    return (
      <>
        <Head tone="plain" />
        <Nothing of={reading} />
      </>
    );
  const cut = reading.value;
  const zone = zoneIn(cut)?.zone;
  return (
    <>
      <Head {...judged(callAt(cut, S.t))} title={S.site?.name ?? ''} />
      {zone && <ZoneRow zone={zone}>{cut.zones.length > 1 && <Others />}</ZoneRow>}
      <Svg of={cutPicture(cut, w, isWide() ? WIDE_HIGH : HIGH)} />
    </>
  );
}
const Top = () => (
  <LineCorners back={<Fab act="close" icon="close" label="Close" />}>
    <Fab act="over:airspace" icon="air" label="Airspace" on />
  </LineCorners>
);
export const zonePane: PaneView = { Body: Zone, Top, Low: () => null, hidesLegend: true, weekRows: true };
