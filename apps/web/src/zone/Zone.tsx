/** The airspace page: one zone from the side, with the ground and the lift of the hour. */
import type { Airspace } from '@av/feed';
import { Fab, Icon, IconButton, Svg } from '@av/ui';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Head, judged } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { callAt } from './call.ts';
import './commands.ts';
import { cutNow, zoneIn } from './cut.ts';
import './onmap.ts';
import { cutPicture } from './picture.ts';

/** Height of the picture, px. */
const HIGH = 214;
const WIDE_HIGH = 320;
/** Class and active hours. */
function Facts({ zone: { cls, hours } }: { readonly zone: Airspace }) {
  const active = hours.state === 'ready' ? hours.value : null;
  return (
    <>
      {cls && (
        <b class="zone-class" data-hold={`Class ${cls}`}>
          {cls}
        </b>
      )}
      <span class="zone-hours" data-hold={active ? `Active ${active}` : 'Active hours not known'}>
        <Icon id="clock" size="sm" />
        {active ?? <Icon id="off" size="sm" />}
      </span>
    </>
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
        <Head tone="plain" title=" " />
        <Nothing of={reading} />
      </>
    );
  const cut = reading.value;
  const zone = zoneIn(cut)?.zone ?? null;
  const name = zone?.name ?? '';
  return (
    <>
      <Head {...judged(callAt(cut, S.t))} title={name} words={name} isCrowded>
        {zone && <Facts zone={zone} />}
        {cut.zones.length > 1 && <Others />}
      </Head>
      <Svg of={cutPicture(cut, w, isWide() ? WIDE_HIGH : HIGH)} />
    </>
  );
}
const Top = () => (
  <>
    <div class="corner" data-side="left">
      <Fab act="close" icon="close" label="Close" />
    </div>
    <div class="corner" data-side="right">
      <ReliefButton />
      <ReliefTools />
      <Fab act="over:airspace" icon="air" label="Airspace" on />
    </div>
  </>
);
export const zonePane: PaneView = { Body: Zone, Top, Low: () => null, hidesLegend: true, weekRows: true };
