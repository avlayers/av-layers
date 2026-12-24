/**
 * The glide calculator. Three things, top to bottom: the picture (the real ground from the side and the line you fly), the slope (the glide
 * you need against the glide you get), and six numbers, each a dial. Drag one sideways or tap its ends, and picture, slope, map and bar follow.
 */
import { valueOf } from '@av/feed';
import { distance, isBare, kmh, WINGS, type Pos, type WingId } from '@av/pilot';
import type { IconName } from '@av/tokens/icons';
import { Blank, Fab, Icon, IconButton, iconSvg, Svg } from '@av/ui';
import { clamp } from '@av/sky/math';
import { act, define, render } from '../core/run.ts';
import { S } from '../core/state.ts';
import { feed, U, viewBox } from '../core/world.ts';
import { launchesInView } from '../map/scene.tsx';
import { tool, type Extra } from '../map/tools.ts';
import { ReliefButton, ReliefTools } from '../shell/App.tsx';
import { Head } from '../shell/Head.tsx';
import { Nothing } from '../shell/Nothing.tsx';
import type { PaneView } from '../shell/panes.ts';
import { isShort, isWide } from '../shell/size.ts';
import { slider } from '../shell/sliders.ts';
import {
  fieldNear,
  fieldsAround,
  glideGoal,
  glideGround,
  glideNow,
  glideStart,
  lineTo,
  lineTone,
  reachNow,
  setDragging,
  type GlideNow
} from './model.ts';
import { glideProfile, glideSlope, signed } from './profile.ts';
import { drawReach, REACH_KEY } from './reach.ts';

/* ---- six dials ---- */
type DialId = 'ratio' | 'speed' | 'sink' | 'extra' | 'spare';
interface Dial {
  readonly icon: IconName;
  readonly name: string;
  readonly value: () => number;
  readonly turn: (by: number) => void;
  readonly say: () => readonly [string, string];
}
const round = (v: number, step: number): number => Math.round(v / step) * step;
const plain = (metres: number): string => U().height(metres).replace(',', '');
const refit = (change: Partial<typeof S.wing>): void => {
  S.wing = { ...S.wing, ...change };
};
const DIALS: Readonly<Record<DialId, Dial>> = {
  ratio: {
    icon: 'ang',
    name: 'Glide of the wing in still air',
    value: () => S.wing.ratio,
    turn: by => refit({ ratio: clamp(S.wing.ratio + by * 0.5, 4, 16) }),
    say: () => [`${S.wing.ratio}:1`, '']
  },
  speed: {
    icon: 'gauge',
    name: 'Airspeed',
    value: () => S.wing.speed,
    turn: by => refit({ speed: clamp(S.wing.speed + kmh(by), kmh(20), kmh(60)) }),
    say: () => [U().wind(S.wing.speed), U().units.wind]
  },
  sink: {
    icon: 'sink',
    name: 'Extra sink on the way',
    value: () => S.wing.sink,
    turn: by => refit({ sink: Number(clamp(S.wing.sink + by * 0.1, 0, 1.5).toFixed(1)) }),
    say: () => [S.wing.sink ? `+${S.wing.sink.toFixed(1)}` : '0', 'm/s']
  },
  extra: {
    icon: 'top',
    name: 'Start this high above the ground',
    value: () => S.glide.extra,
    /* small steps near the ground, larger ones higher up */
    turn(by) {
      let v = S.glide.extra;
      for (let i = 0; i < Math.abs(by); i++) {
        const at = by < 0 ? v - 1 : v;
        v += Math.sign(by) * (at < 100 ? 10 : at < 500 ? 50 : 100);
      }
      S.glide.extra = clamp(round(v, 10), 0, 3000);
    },
    say: () => [`+${plain(S.glide.extra)}`, U().units.height]
  },
  spare: {
    icon: 'flag',
    name: 'Arrive at least this high',
    value: () => S.glide.spare,
    turn: by => {
      S.glide.spare = clamp(S.glide.spare + by * 50, 0, 750);
    },
    say: () => [`+${plain(S.glide.spare)}`, U().units.height]
  }
};
const Face = ({ icon, value, unit }: { readonly icon: IconName; readonly value: string; readonly unit: string }) => (
  <span>
    <b>{value}</b>
    <i>
      <Icon id={icon} size={16} weight={2.4} />
      <small>{unit}</small>
    </i>
  </span>
);
function DialView({ id }: { readonly id: DialId }) {
  const { icon, name, value, say } = DIALS[id];
  const [words, unit] = say();
  return (
    <div
      class="dial"
      data-slide={`dial:${id}`}
      role="slider"
      tabIndex={0}
      aria-label={name}
      aria-valuenow={Math.round(value() * 10) / 10}
      aria-valuetext={`${words} ${unit}`}
    >
      <button data-act={`dial:${id},-1`} aria-label={`${name}: less`} tabIndex={-1}>
        <Icon id="prev" size={15} weight={2.8} />
      </button>
      <Face icon={icon} value={words} unit={unit} />
      <button data-act={`dial:${id},1`} aria-label={`${name}: more`} tabIndex={-1}>
        <Icon id="next" size={15} weight={2.8} />
      </button>
    </div>
  );
}
const STEP_PX = 10;
let turned = 0;
let from = 0;
slider('dial', {
  sideways: true,
  pullOnly: true,
  start() {
    turned = 0;
  },
  move({ dx, arg }) {
    const now = Math.trunc(dx / STEP_PX);
    if (now !== turned) {
      DIALS[arg as DialId].turn(now - turned);
      turned = now;
      render();
    }
  }
});
/** The start pulled up or down on the picture: the finger's way is the height's way. */
slider('glide-start', {
  start() {
    from = S.glide.extra;
  },
  move({ dy, el, arg }) {
    S.glide.extra = clamp(round(from - (dy / el.getBoundingClientRect().height) * Number(arg) * 1.5, 10), 0, 3000);
    render();
  }
});

const HANG =
  '<svg width="26" height="22" viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="2.100" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M1.500 13L12 4l10.500 9L12 10.500zM12 10.500V17"/></svg>';
const WING_SIGNS: readonly (readonly [id: WingId, icon: IconName | null, name: string])[] = [
  ['school', 'learn', 'School wing'],
  ['std', 'glide', 'Everyday wing'],
  ['light', 'pyramid', 'Mountain wing'],
  ['xc', 'xc', 'Cross-country wing'],
  ['hang', null, 'Hang glider']
];
const WingSign = ({ icon }: { readonly icon: IconName | null }) =>
  icon ? <Icon id={icon} size={24} weight={2} /> : <Svg of={HANG} />;

/** The wind on the way, or at the start while there is nowhere to go. */
function windWords({ line, wind }: GlideNow, still: boolean): readonly [value: string, words: string] {
  if (still) return ['0', 'Still air. Tap for the forecast wind'];
  if (wind === null) return ['?', 'The wind is not known here, the line is for still air. Tap to fly in still air'];
  if (!line) return [U().wind(wind), 'Wind at the start. Tap for still air'];
  const { push } = line;
  return Math.abs(push) < 0.3
    ? ['0', 'No wind on the way. Tap for still air']
    : [
        `${push > 0 ? '+' : '−'}${U().wind(Math.abs(push))}`,
        `${push > 0 ? 'Tailwind' : 'Headwind'} on the way. Tap for still air`
      ];
}

function Glide({ w }: { readonly w: number }) {
  const now = glideNow();
  const format = U();
  if (!now)
    return (
      <>
        <Head tone="plain" title=" ">
          <IconButton act="glide-back" icon="close" label="Back" />
        </Head>
        <Nothing of={glideGround()} />
      </>
    );
  const { goal, line, map, start, verdict, soft, sign, why } = now;
  const field = goal && fieldNear(goal);
  const { still } = S.glide;
  const [windIs, windSays] = windWords(now, still);
  const fields = fieldsAround();
  const zones = valueOf(feed().airspace(viewBox())) ?? [];
  return (
    <>
      <Head
        tone={verdict ?? 'plain'}
        soft={soft}
        title={field?.name ?? ''}
        words={field?.name ?? ''}
        sign={why && sign ? sign : null}
        name={why}
      >
        <output class="numbers">
          {line
            ? format.distance(line.metres)
            : goal
              ? format.distance(distance(start.at, goal))
              : `${Math.round(map.reach.area)} km²`}
          {line?.ok && <small>{Math.max(1, Math.round(line.minutes))}′</small>}
        </output>
        <IconButton act="glide-route" icon="route" label="Turn into a route" />
        <IconButton act="show:share" icon="share" label="Share" />
      </Head>
      {line ? (
        <>
          <div class="glide-picture">
            <Svg of={glideProfile(line, start, map.relief, zones, w, isWide() ? 220 : isShort() ? 112 : 136)} />
          </div>
          <Svg of={glideSlope(line, w)} />
        </>
      ) : (
        !goal &&
        fields.state === 'blank' && (
          <div class="glide-blank">
            <Blank icon="flag" label="Landing fields. Tap the map where you want to land" size="tile" />
          </div>
        )
      )}
      <div class="dials">
        <DialView id="ratio" />
        <DialView id="speed" />
        <DialView id="sink" />
        <DialView id="extra" />
        <DialView id="spare" />
        <button class="dial" data-act="glide-wind" role="switch" aria-checked={!still} aria-label={windSays}>
          <Face icon="gust" value={windIs} unit={format.units.wind} />
        </button>
      </div>
      <div class="wings" data-later>
        {WING_SIGNS.map(([id, icon, name]) => {
          const wing = WINGS[id];
          const on =
            S.wing.ratio === wing.ratio && Math.abs(S.wing.speed - wing.speed) < 0.01 && S.wing.sink === wing.sink;
          return (
            <button
              key={id}
              aria-pressed={on}
              data-act={`wing:${id}`}
              aria-label={`${name}: ${wing.ratio} to 1 at ${format.wind(wing.speed)}`}
            >
              <WingSign icon={icon} />
              <small>{wing.ratio}</small>
            </button>
          );
        })}
      </div>
    </>
  );
}

/** The colours of the reach: height in hand on arrival. */
const ReachKey = () => (
  <div class="ruler" data-hold="Height in hand on arrival" style={{ '--n': String(REACH_KEY.length) }}>
    {[...REACH_KEY].reverse().map(([color, metres]) => (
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

/* ---- on the map: start and goal can be dragged, a tap sets the goal ---- */
tool('glide', {
  tap(at) {
    S.glide.goal = at;
  },
  hold(at) {
    S.glide.goal = at;
  },
  launch(_id, at) {
    S.glide.goal = at;
  },
  take(mark) {
    const start = glideStart();
    if (mark === 'glide-start' || (start?.spot && mark === `pin:${start.spot.id}`))
      return {
        move(at) {
          if (S.glide.from.kind !== 'spot') S.glide.goal ??= glideGoal();
          S.glide.from = { kind: 'spot', at };
          setDragging(true);
          render();
        },
        end() {
          setDragging(false);
          render();
        }
      };
    return mark === 'glide-goal'
      ? {
          move(at) {
            S.glide.goal = at;
            render();
          }
        }
      : null;
  },
  under: drawReach,
  marks() {
    const start = glideStart();
    const map = reachNow();
    const goal = glideGoal();
    const out: Extra[] = [];
    if (start && !start.spot)
      out.push({
        id: 'glide-start',
        at: start.at,
        kind: 'turn',
        art: iconSvg('glide', 20, 2.3),
        name: 'Start of the glide. Drag it'
      });
    if (map)
      (valueOf(fieldsAround()) ?? []).forEach((field, i) => {
        const line = lineTo(map, field.at);
        const on = goal !== null && distance(field.at, goal) < 60;
        if (!line) return;
        out.push({
          id: `field-${i}`,
          at: field.at,
          kind: on ? 'goal' : 'landing',
          art: iconSvg('flag', lineTone(line) === 'no' ? 16 : 17, 2.5),
          act: `glide-to:${field.at[0]},${field.at[1]}`,
          ...(line.ok && !on && S.map.k > 1.1 ? { label: signed(line.arrive) } : {}),
          name: `${field.name}, ${line.ok ? `arrive ${U().altitude(line.arrive)} above ground` : 'out of reach'}`
        });
      });
    if (S.glide.goal && !fieldNear(S.glide.goal))
      out.push({
        id: 'glide-goal',
        at: S.glide.goal,
        kind: 'goal',
        art: iconSvg('pin', 18, 2.4),
        name: 'Where you want to arrive'
      });
    return out;
  }
});

const NEAR_PX = 150;
const WINCH_M = 400;
define({
  glide() {
    const open = S.pane === 'launch' && S.site !== null;
    S.glide = {
      ...S.glide,
      from: { kind: 'site' },
      goal: null,
      back: open ? 'launch' : S.pane === 'route' ? 'route' : null,
      extra: open && S.site!.flat ? WINCH_M : 10
    };
    S.page = null;
    S.week = S.tall = false;
    S.map.layer = 'call';
    if (!open) {
      /* from the bare map: from the launch in the middle of it, or from the middle itself */
      const near = launchesInView()
        .filter(({ spot }) => !isBare(spot))
        .map(({ spot }) => ({ spot, d: Math.hypot(spot.at[0] - S.map.x, spot.at[1] - S.map.y) * S.map.k }))
        .sort((a, b) => a.d - b.d)[0];
      if (near && near.d < NEAR_PX) S.site = near.spot;
      else {
        S.glide.from = { kind: 'spot', at: [S.map.x, S.map.y] };
        S.glide.extra = 300;
      }
    }
    S.pane = 'glide';
    frameReach();
  },
  'glide-wind'() {
    S.glide.still = !S.glide.still;
  },
  'glide-goal'() {
    S.glide.goal = null;
  },
  'glide-to'(text) {
    const [x = NaN, y = NaN] = text.split(',').map(Number);
    if (Number.isFinite(x) && Number.isFinite(y)) S.glide.goal = [x, y];
  },
  'glide-back'() {
    const { back } = S.glide;
    if (back) {
      S.pane = back;
      S.frame = null;
    } else act('close');
  },
  'glide-route'() {
    const start = glideStart();
    const goal = glideGoal();
    if (start)
      act(`route-set:${[start.at, goal ?? [start.at[0], start.at[1] - 40]].map(at => at.join(',')).join(';')}`);
  },
  wing(id) {
    S.wingId = id as WingId;
    S.wing = { ...WINGS[id as WingId] };
  },
  dial(text) {
    const [id, by] = text.split(',');
    DIALS[id as DialId]?.turn(Number(by));
  }
});
/** The whole reach in view, once it is known. */
function frameReach(): void {
  const map = reachNow();
  if (!map) {
    setTimeout(() => {
      if (S.pane === 'glide' && !S.frame && reachNow()) {
        frameReach();
        render();
      }
    }, 300);
    return;
  }
  const {
    height,
    ground: { n }
  } = map.reach;
  const seen: Pos[] = [];
  for (let k = 0; k < height.length; k += 7)
    if (height[k]! > 0)
      seen.push([map.at[0] + ((k % n) - map.side) * map.cell, map.at[1] + (Math.floor(k / n) - map.side) * map.cell]);
  if (seen.length) S.frame = { points: seen, pad: 26, most: 2.6 };
}
