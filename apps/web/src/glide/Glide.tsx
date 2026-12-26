/** The glide pane: the path over the ground from the side, the needed and the available glide ratio, and the settings. */
import { UNKNOWN } from '@av/sky';
import { callText, signed, type Glide as Line } from '@av/pilot';
import { Blank, Fab, IconButton, Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { isShort, isWide } from '../core/size.ts';
import { isIn3d, S } from '../core/state.ts';
import { canRide, LineCorners } from '../parts/doors.tsx';
import { Head, judged } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import './commands.ts';
import './days.ts';
import { Dials, Face } from './dials.tsx';
import { glideNow, type GlideNow } from './model.ts';
import './onmap.ts';
import { glideProfile } from './profile.ts';
import { reachKey } from './reach/index.ts';
import { glideSlope } from './slope.ts';
import { fieldNear, fieldsAround, glideGround } from './start.ts';
import { glideReason, lengthText } from './texts.ts';
import { Wings } from './Wings.tsx';

/** Weaker wind along the path is shown as none, m/s. */
const NO_WIND = 0.3;
/** The wind along the path, or at the start without a goal, and what a tap changes. */
function windText({ line, wind }: GlideNow): { readonly value: string; readonly label: string } {
  const { wind: speed } = format();
  if (S.glide.still) return { value: '0', label: 'Still air. Tap for the forecast wind' };
  if (wind === null) return { value: UNKNOWN, label: 'No wind forecast, shown for still air' };
  if (!line) return { value: speed(wind), label: 'Wind at the start. Tap for still air' };
  const { tailwind } = line;
  if (Math.abs(tailwind) < NO_WIND) return { value: '0', label: 'No wind along the path. Tap for still air' };
  return { value: signed(tailwind, speed), label: `${tailwind > 0 ? 'Tailwind' : 'Headwind'}. Tap for still air` };
}
function WindButton({ now }: { readonly now: GlideNow }) {
  const { value, label } = windText(now);
  return (
    <button class="dial" data-act="glide-wind" role="switch" aria-checked={!S.glide.still} aria-label={label}>
      <Face icon="wind" value={value} unit={format().units.wind} />
    </button>
  );
}
const Numbers = ({ now }: { readonly now: GlideNow }) => (
  <output class="numbers">
    {lengthText(now)}
    {now.line?.ok && <small>{Math.max(1, Math.round(now.line.minutes))}′</small>}
  </output>
);
/** Height of the picture, px. */
function pictureHeight(): number {
  if (isWide()) return 220;
  return isShort() ? 112 : 136;
}
function Pictures({ line, now, w }: { readonly line: Line; readonly now: GlideNow; readonly w: number }) {
  const { start, map, zones } = now;
  const land = { start, relief: map.relief, zones };
  return (
    <>
      <div class="glide-picture">
        <Svg of={glideProfile(line, land, w, pictureHeight())} />
      </div>
      <Svg of={glideSlope(line, w)} />
    </>
  );
}
const NoFields = () => (
  <div class="glide-blank">
    <Blank icon="flag" label="No landing here. Tap the map for a goal" size="tile" />
  </div>
);
/** While the start or its ground is loading. */
const Waiting = () => (
  <>
    <Head tone="plain">
      <IconButton act="leave" icon="close" label="Back" />
    </Head>
    <Nothing of={glideGround()} />
  </>
);
function Glide({ w }: { readonly w: number }) {
  const now = glideNow();
  if (!now) return <Waiting />;
  const { goal, line } = now;
  const name = (goal && fieldNear(goal)?.name) ?? '';
  return (
    <>
      <Head {...judged(now)} title={name} text={callText(now, glideReason(now))} why={glideReason(now)}>
        <Numbers now={now} />
        <IconButton act="glide-route" icon="route" label="Convert to a route" />
        <IconButton act="show:share" icon="share" label="Share" />
      </Head>
      {line && <Pictures line={line} now={now} w={w} />}
      {!goal && fieldsAround().state === 'blank' && <NoFields />}
      <div class="dials">
        <Dials />
        <WindButton now={now} />
      </div>
      <Wings />
    </>
  );
}

/** Legend of the reach: height above the ground on arrival. */
const ReachKey = () => (
  <div class="ruler" data-hold="Height above the ground on arrival">
    {reachKey()
      .toReversed()
      .map(({ color, from }) => (
        <>
          <i style={{ '--c': color }} />
          <u>{from || ''}</u>
        </>
      ))}
  </div>
);
const Top = () => (
  <>
    <LineCorners back={<Fab act="leave" icon="back" label="Back" />}>
      {canRide() && <Fab act="ride" icon="play" label="Fly the glide" />}
    </LineCorners>
    {!isIn3d() && <ReachKey />}
  </>
);
const Low = () => (
  <>
    <div />
    <div>{S.glide.goal && <Fab act="glide-goal" icon="flag" label="Landing of the launch" />}</div>
  </>
);
export const glidePane: PaneView = {
  Body: Glide,
  Top,
  Low,
  hidesLegend: true,
  hidesColours: true,
  weekRows: true
};
