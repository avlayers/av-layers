/**
 * The glide calculator. Three things, top to bottom: the picture (the real ground from the side and the line you fly), the slope (the glide
 * you need against the glide you get), and six numbers, each a dial. Drag one sideways or tap its ends, and picture, slope, map and bar follow.
 */
import { valueOf } from '@av/feed';
import { distance, signed, type Glide as Line } from '@av/pilot';
import { Blank, Fab, IconButton, Svg } from '@av/ui';
import { isShort, isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { feed, U, viewBox } from '../core/world.ts';
import { ReliefButton, ReliefTools } from '../parts/doors.tsx';
import { Head } from '../parts/Head.tsx';
import { Nothing } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import './commands.ts';
import './days.ts';
import { Dials, Face } from './dials.tsx';
import { glideNow, type GlideNow } from './model.ts';
import './onmap.ts';
import { glideProfile } from './profile.ts';
import { REACH_KEY } from './reach/index.ts';
import { glideSlope } from './slope.ts';
import { fieldNear, fieldsAround, glideGround } from './start.ts';
import { Wings } from './Wings.tsx';

/** Weaker than this there is no wind on the way, m/s. */
const NO_WIND = 0.3;
/** The wind on the way, or at the start while there is nowhere to go; and what a tap on it does. */
function windWords({ line, wind }: GlideNow): { readonly value: string; readonly say: string } {
  const { wind: speed } = U();
  if (S.glide.still) return { value: '0', say: 'Still air. Tap for the forecast wind' };
  if (wind === null)
    return {
      value: '?',
      say: 'The wind is not known here, the line is for still air. Tap to fly in still air'
    };
  if (!line) return { value: speed(wind), say: 'Wind at the start. Tap for still air' };
  const { push } = line;
  if (Math.abs(push) < NO_WIND) return { value: '0', say: 'No wind on the way. Tap for still air' };
  return { value: signed(push, speed), say: `${push > 0 ? 'Tailwind' : 'Headwind'} on the way. Tap for still air` };
}
function WindButton({ now }: { readonly now: GlideNow }) {
  const { value, say } = windWords(now);
  return (
    <button class="dial" data-act="glide-wind" role="switch" aria-checked={!S.glide.still} aria-label={say}>
      <Face icon="gust" value={value} unit={U().units.wind} />
    </button>
  );
}
/** How far it is, and how long it takes; without a goal, how much ground is in reach. */
function Numbers({ now: { line, goal, start, map } }: { readonly now: GlideNow }) {
  const { distance: far } = U();
  if (line)
    return (
      <output class="numbers">
        {far(line.metres)}
        {line.ok && <small>{Math.max(1, Math.round(line.minutes))}′</small>}
      </output>
    );
  return <output class="numbers">{goal ? far(distance(start.at, goal)) : `${Math.round(map.reach.area)} km²`}</output>;
}
/** Height of the picture, px. */
function pictureHeight(): number {
  if (isWide()) return 220;
  return isShort() ? 112 : 136;
}
function Pictures({ line, now, w }: { readonly line: Line; readonly now: GlideNow; readonly w: number }) {
  const { start, map } = now;
  const land = { start, relief: map.relief, zones: valueOf(feed().airspace(viewBox())) ?? [] };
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
    <Blank icon="flag" label="Landing fields. Tap the map where you want to land" size="tile" />
  </div>
);
/** Not known yet where it starts, or what the ground there is like. */
const Waiting = () => (
  <>
    <Head tone="plain" title=" ">
      <IconButton act="glide-back" icon="close" label="Back" />
    </Head>
    <Nothing of={glideGround()} />
  </>
);
function Glide({ w }: { readonly w: number }) {
  const now = glideNow();
  if (!now) return <Waiting />;
  const { goal, line, verdict, soft, sign, why } = now;
  const name = (goal && fieldNear(goal)?.name) ?? '';
  return (
    <>
      <Head tone={verdict ?? 'plain'} soft={soft} title={name} words={name} sign={why ? sign : null} name={why}>
        <Numbers now={now} />
        <IconButton act="glide-route" icon="route" label="Turn into a route" />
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

/** The colours of the reach: height in hand on arrival, most on top. */
const ReachKey = () => (
  <div class="ruler" data-hold="Height in hand on arrival" style={{ '--n': String(REACH_KEY.length) }}>
    {[...REACH_KEY].reverse().map(({ color, metres }) => (
      <>
        <i style={{ '--c': color }} />
        <u>{metres || ''}</u>
      </>
    ))}
  </div>
);
const Top = () => (
  <>
    <div class="corner" data-side="left">
      <Fab act="glide-back" icon="back" label="Back" />
    </div>
    <div class="corner" data-side="right">
      <ReliefButton />
      <ReliefTools />
      {S.relief && <Fab act="ride" icon="play" label="Fly along" />}
    </div>
    {!S.relief && <ReachKey />}
  </>
);
const Low = () => (
  <>
    <div />
    <div>{S.glide.goal && <Fab act="glide-goal" icon="flag" label="Back to the listed landing" />}</div>
  </>
);
export const glidePane: PaneView = { Body: Glide, Top, Low, tool: true };
