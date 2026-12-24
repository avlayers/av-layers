/**
 * The pane of a route: draw with taps, drag to change. The bar of time becomes the start: slide it and the whole flight is checked again.
 * Behind the names: every leg, a group of three wings, the wave above the ridge, the way onto an instrument, and what was kept.
 */
import type { ComponentChildren } from 'preact';
import { missing, valueOf } from '@av/feed';
import { distance, kmh, ROUTE_REASONS, simplify, type Flight, type Pos } from '@av/pilot';
import { liftInk } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { light } from '@av/tokens';
import { Blank, Fab, Icon, IconButton, iconSvg, Mark, markSvg, Svg } from '@av/ui';
import type { MarkKind } from '@av/ui';
import { act, define, render } from '../core/run.ts';
import { isDark, S, type RoutePage } from '../core/state.ts';
import { dayOf, FIRST_HOUR, hourOf, HOURS } from '../core/time.ts';
import { U } from '../core/world.ts';
import { axis, chart } from '../launch/chart.ts';
import { flyTo } from '../map/camera.ts';
import { launchesInView } from '../map/scene.tsx';
import { tool, type Extra } from '../map/tools.ts';
import { NO_BAR, weather, wing, type Bar } from '../paint/hills.ts';
import { INK, text } from '../paint/text.ts';
import { ReliefButton, ReliefTools } from '../shell/App.tsx';
import { Head } from '../shell/Head.tsx';
import { Nothing } from '../shell/Nothing.tsx';
import type { PaneView } from '../shell/panes.ts';
import { isShort, isWide } from '../shell/size.ts';
import { airAlongRoute, flight, forgetDays, lengthOf, reliefOf, routeNow, setPulling, zonesOf } from './model.ts';
import { routeProfile } from './profile.ts';
import { Send } from './Send.tsx';
import { waveThrough, wavePicture } from './wave.ts';

const PAGES: readonly (readonly [RoutePage, string])[] = [
  ['legs', 'Legs'],
  ['group', 'Group'],
  ['wave', 'Wave'],
  ['send', 'Send'],
  ['saved', 'Saved']
];
/** In a group everybody starts at the same time; the thin line starts this much later, h. */
const LATE = 0.75;
const clock = (t: number): string => U().clock(hourOf(t));

/* ---- the pages ---- */
function Legs({ flown }: { readonly flown: Flight }) {
  const { points } = S.route;
  const format = U();
  return (
    <div class="rows" data-scroll style={{ '--most': isWide() ? 'none' : isShort() ? '170px' : '226px' }}>
      {points.slice(1).map((at, i) => {
        const own = flown.stretches.filter(({ leg }) => leg === i + 1);
        const mean = (value: (one: (typeof own)[number]) => number) =>
          own.reduce((sum, one) => sum + value(one), 0) / own.length;
        const push = mean(({ push: v }) => v);
        const climb = mean(({ air }) => air?.climb ?? 0);
        const metres = distance(points[i]!, at);
        const worst =
          own.find(({ verdict }) => verdict === 'no') ??
          own.find(({ verdict }) => verdict === 'unknown') ??
          own.find(({ verdict }) => verdict === 'care');
        const head = push < -kmh(13);
        const arrive = clock(flown.times[i + 1]!);
        const last = i + 2 === points.length;
        return (
          <button
            key={i}
            class="leg"
            data-act={`route-pick:${i + 1}`}
            aria-label={`Leg ${i + 1}: ${format.distance(metres)}, arrive ${arrive}, ${push < 0 ? 'headwind' : 'tailwind'} ${format.wind(Math.abs(push))}, climbs ${format.climb(climb)}${worst?.reason ? `, ${ROUTE_REASONS[worst.reason].name}` : ''}`}
          >
            <Mark kind={worst?.verdict ?? 'ok'} size={24} />
            <b>
              {last ? <Icon id="flag" size={17} weight={2.6} /> : i + 1}
              <small>{format.distance(metres)}</small>
            </b>
            <span data-tone={head ? 'care' : undefined}>
              <Icon id="gust" size={18} weight={2.2} />
              {push < 0 ? '−' : '+'}
              {format.wind(Math.abs(push))}
            </span>
            <span style={{ '--c': liftInk(climb, isDark()) }}>
              <Icon id="lift" size={18} weight={2.3} />
              {format.climb(climb).split(' ')[0]}
            </span>
            <time>{arrive}</time>
          </button>
        );
      })}
    </div>
  );
}

/** Three wings on the hours of the bar: who is still out when it turns. */
function group(flown: Flight, w: number): string {
  const h = 172;
  const day = dayOf(S.t) * 24;
  const { points, group: speeds } = S.route;
  const format = U();
  const end = points.at(-1)!;
  const air = valueOf(airAlongRoute(points));
  const start = hourOf(S.t);
  return chart(w, h, 'Each wing from start to landing', (hour, at) => {
    const bars = HOURS.map((q): Bar & { readonly land: boolean } => {
      const over = flown.stretches.map(({ middle }) => air?.near(middle)?.at(day + q));
      const down = air?.near(end)?.at(day + q);
      const low = down && down.u !== null && down.v !== null ? Math.hypot(down.u, down.v) : 0;
      return {
        ...NO_BAR,
        sky: over.some(one => (one?.storm ?? 0) >= 2) ? 3 : over.some(one => (one?.rain ?? 0) > 0.3) ? 2 : 0,
        land: low > S.limits.land
      };
    });
    const at0 = at(start);
    const arrive = (t: number) => Math.min(w - 16, at0 + (t - S.t) * hour);
    const tone = (verdict: MarkKind | 'unknown', soft = false) =>
      verdict === 'no' ? light.no : verdict === 'care' ? (soft ? '#c77700' : light.care) : light.ok;
    let out =
      bars
        .map((bar, i) =>
          bar.sky === 3 || bar.land
            ? `<rect x="${f(at(HOURS[i]!) - hour / 2)}" width="${f(hour + 0.4)}" height="${h}" fill="${bar.sky === 3 ? light.no : light.care}" fill-opacity=".2"/>`
            : ''
        )
        .join('') + weather(bars, at(FIRST_HOUR) - hour / 2, hour, 0, h, false);
    const windy = bars.findIndex(bar => bar.land && bar.sky < 2);
    if (windy >= 0) out += `<g transform="translate(${f(at(HOURS[windy]!) - 8)} 6)">${iconSvg('flag', 16, 2.5)}</g>`;
    speeds.forEach((speed, i) => {
      const now = flight(points, S.t, speed);
      const late = flight(points, S.t + LATE, speed);
      const y = 37 + i * 51;
      if (!now || !late) return;
      const x1 = arrive(now.times.at(-1)!);
      const x2 = arrive(late.times.at(-1)!);
      const color = tone(now.verdict);
      out += `<g data-hold="${format.wind(speed)} ${format.units.wind}, started 45 minutes later: down at ${clock(late.times.at(-1)!)}"><path d="M${f(at0)} ${y}H${f(x2)}" stroke="#fff" stroke-width="5" stroke-opacity=".8"/><path d="M${f(at0)} ${y}H${f(x2 - 5)}" stroke="${tone(late.verdict, true)}" stroke-width="2.200"/><circle cx="${f(x2)}" cy="${y}" r="4.600" fill="#fff" stroke="${tone(late.verdict, true)}" stroke-width="2.400"/></g>`;
      out += `<path d="M${f(at0)} ${y}H${f(x1)}" stroke="#fff" stroke-width="13" stroke-linecap="round" stroke-opacity=".85"/><path d="M${f(at0)} ${y}H${f(x1)}" stroke="${color}" stroke-width="9" stroke-linecap="round"/>`;
      now.times.slice(1, -1).forEach(t => {
        const x = arrive(t);
        if (x < w - 16) out += `<circle cx="${f(x)}" cy="${y}" r="2.600" fill="#fff"/>`;
      });
      out += `<g transform="translate(${f(x1)} ${y - 3})">${wing(1.7, color)}</g>${text(Math.min(x1 + 20, w - 50), y - 13, clock(now.times.at(-1)!), { size: 16, weight: 790, color: INK, halo: 'var(--wm-sky-low)' })}${text(21, y + 6, format.wind(speed), { size: 17, weight: 780, color: INK, align: 'middle' })}`;
    });
    return out;
  });
}

function WavePage({ w }: { readonly w: number }) {
  const at = S.route.points[0]!;
  const wave = waveThrough(at);
  if (wave.state === 'ready') return <Svg of={wavePicture(wave.value, w)} />;
  return (
    <div class="wave-blank">
      {wave.state === 'loading' ? (
        <Blank icon="ridge" label="Loading" size="pane" />
      ) : (
        <Blank icon="ridge" label="Mountain wave needs a finer forecast than this region has" size="pane" />
      )}
    </div>
  );
}

const small = (points: readonly Pos[], size = 44): string => {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const k = (size - 10) / Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0, 1);
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path d="${points.map(([x, y], i) => `${i ? 'L' : 'M'}${f(5 + (x - x0) * k)} ${f(5 + (y - y0) * k)}`).join('')}" fill="none" stroke="${light.plan}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
};
const keyOf = (points: readonly Pos[]): string => points.map(at => at.map(v => v.toFixed(1)).join(',')).join(';');
function Saved({ flown }: { readonly flown: Flight | null }) {
  const { points, name } = S.route;
  const own = keyOf(points);
  const kept = S.routes.some(route => keyOf(route.points) === own);
  const format = U();
  return (
    <div class="rows" data-scroll style={{ '--most': isWide() ? 'none' : '236px' }}>
      {flown && !kept && (
        <div class="route-row" data-here>
          <Svg of={small(points)} />
          <b>{name || format.distance(flown.metres)}</b>
          <button class="button" data-tone="plan" data-act="route-keep" aria-label="Keep this route">
            <Icon id="save" size={22} weight={2.3} />
          </button>
        </div>
      )}
      {S.routes.map(route => {
        const now = flight(route.points, S.t);
        return (
          <div key={route.id} class="route-row" data-here={keyOf(route.points) === own ? '' : undefined}>
            <button
              data-act={`route-load:${route.id}`}
              aria-label={`${route.name}, ${format.distance(lengthOf(route.points))}`}
            >
              <Svg of={small(route.points)} />
              <b>{route.name}</b>
              <span>
                {format.distance(lengthOf(route.points))}
                <Mark kind={now?.verdict ?? 'unknown'} size={24} />
              </span>
            </button>
            <IconButton act={`route-forget:${route.id}`} icon="trash" label={`Remove ${route.name}`} size={19} />
          </div>
        );
      })}
      {!S.routes.length && !flown && (
        <div class="wave-blank">
          <Icon id="route" size={34} />
        </div>
      )}
    </div>
  );
}

/* ---- the card ---- */
const Key = ({
  act: name,
  icon,
  label,
  on,
  children
}: {
  readonly act: string;
  readonly icon?: Parameters<typeof Icon>[0]['id'];
  readonly label: string;
  readonly on?: boolean;
  readonly children?: ComponentChildren;
}) => (
  <button data-act={name} aria-label={label} aria-pressed={on}>
    {children ?? <Icon id={icon!} size={21} weight={2.2} />}
  </button>
);
function Tools() {
  const { selected, speed, overGround } = S.route;
  const format = U();
  if (selected !== null)
    return (
      <div class="route-tools">
        <Key act="route-glide" icon="slope" label="Glide from here" />
        <Key act="route-here" icon="lift" label="Forecast here" />
        <Key act="route-drop" icon="trash" label="Remove this turnpoint" />
        <Key act="route-pick:" icon="check" label="Done" />
      </div>
    );
  return (
    <div class="route-tools">
      <Key act="route-speed:-1" icon="minus" label="Slower" />
      <button
        class="speed"
        data-act="route-ground"
        aria-label={
          overGround
            ? `Average over the ground, ${format.wind(speed)}. Tap to count the wind`
            : `Average in still air, ${format.wind(speed)}, wind counted. Tap for speed over the ground`
        }
      >
        {format.wind(speed)}
        <Icon id={overGround ? 'route' : 'gust'} size={17} weight={2.4} />
      </button>
      <Key act="route-speed:1" icon="plus" label="Faster" />
      <Key act="route-undo" icon="undo" label="Undo" />
      <Key act="route-loop" icon="loop" label="Close the loop" />
      <Key act="route-turn" icon="swap" label="Fly it the other way" />
      <Key act="route-clear" icon="trash" label="Clear the route" />
    </div>
  );
}
function Route({ w }: { readonly w: number }) {
  /* a big screen has room for a page and the tools at once */
  const { points } = S.route;
  const wide = isWide();
  const page = S.page as RoutePage | null;
  const open = page ?? (wide && points.length > 1 ? 'legs' : null);
  if (points.length < 2)
    return (
      <>
        <Head tone="plan" title={<Icon id="route" size={26} weight={2.2} />}>
          <IconButton act="route-page:saved" icon="save" label="Saved routes" pressed={open === 'saved'} />
          <IconButton act="route-draw" icon="edit" label="Draw with a finger" pressed={S.route.drawing} />
        </Head>
        {open === 'saved' && <Saved flown={null} />}
      </>
    );
  const flown = routeNow();
  const relief = valueOf(reliefOf(points));
  const format = U();
  const length = flown?.metres ?? lengthOf(points);
  return (
    <>
      <Head
        tone={flown?.verdict ?? 'unknown'}
        title={format.distance(length)}
        sub={flown ? `${clock(S.t)}–${clock(flown.times.at(-1)!)}` : undefined}
        sign={flown?.reason ? ROUTE_REASONS[flown.reason].icon : null}
        {...(wide ? {} : { act: `route-page:${open ? '' : 'legs'}` })}
        name={`Route, ${format.distance(length)}${flown?.reason ? `, ${ROUTE_REASONS[flown.reason].name}` : ''}`}
      >
        <IconButton act="route-page:send" icon="send" label="Send to an instrument" />
        {!wide && (
          <IconButton
            act={open ? 'route-page:' : 'route-page:legs'}
            icon={open ? 'down' : 'chart'}
            label={open ? 'Less' : 'Leg by leg'}
            weight={open ? 2.6 : 2.2}
          />
        )}
      </Head>
      {flown && relief ? (
        <div data-slide={`chart:${w}`} data-gutter="44" class="route-side">
          <Svg of={routeProfile(flown, points, relief, zonesOf(points), w, wide ? 220 : undefined)} />
        </div>
      ) : (
        <Nothing of={missing(reliefOf(points), airAlongRoute(points))} />
      )}
      {(!open || wide) && <Tools />}
      {open && (
        <>
          <div class="page-names" role="tablist">
            {PAGES.map(([id, name]) => (
              <button key={id} role="tab" aria-selected={open === id} data-act={`route-page:${id}`}>
                {name}
              </button>
            ))}
          </div>
          <section key={open} class="over">
            {open === 'legs' ? (
              flown && <Legs flown={flown} />
            ) : open === 'group' ? (
              flown && (
                <>
                  <Svg of={group(flown, w)} />
                  {wide && <Svg of={axis(w)} />}
                </>
              )
            ) : open === 'wave' ? (
              <WavePage w={w} />
            ) : open === 'send' ? (
              <Send />
            ) : (
              <Saved flown={flown} />
            )}
          </section>
        </>
      )}
    </>
  );
}
const Top = () => (
  <>
    <div class="corner" data-side="left">
      <Fab act="close" icon="close" label="Close the route" />
    </div>
    <div class="corner" data-side="right">
      <ReliefButton />
      <ReliefTools />
      {S.relief && <Fab act="ride" icon="play" label="Fly along" />}
      <Fab act="over:airspace" icon="air" label="Airspace" on={S.map.airspace} />
    </div>
  </>
);
export const routePane: PaneView = { Body: Route, Top, Low: () => null, tool: true };

/* ---- changing the line ---- */
const MOST_UNDO = 30;
const SNAP_M = 700;
const remember = (): void => {
  const { points, past } = S.route;
  S.route.past = [...past, points].slice(-MOST_UNDO);
};
const setPoints = (points: readonly Pos[]): void => {
  S.route.points = points;
};
/** A tap close to a launch means the launch. */
function snapped(at: Pos): Pos {
  let best = at;
  let least = SNAP_M / Math.max(1, S.map.k);
  for (const { spot } of launchesInView()) {
    const d = distance(spot.at, at);
    if (d < least) {
      least = d;
      best = spot.at;
    }
  }
  return best;
}
const add = (at: Pos): void => {
  remember();
  setPoints([...S.route.points, snapped(at)]);
  S.route.name = '';
};
function setRoute(points: readonly Pos[], name = ''): void {
  Object.assign(S.route, { points, name, selected: null, past: [], drawing: false });
  S.pane = 'route';
  S.page = null;
  S.week = S.tall = false;
  S.full = null;
  S.map.layer = 'call';
  forgetDays();
  S.frame = points.length ? { points, pad: 44, most: 7 } : null;
}
define({
  route() {
    S.pane = 'route';
    S.page = null;
    S.full = null;
    S.week = S.tall = false;
    S.route.selected = null;
    S.frame = S.route.points.length > 1 ? { points: S.route.points, pad: 44, most: 7 } : null;
  },
  'route-page'(id) {
    S.page = S.page === id ? null : ((id || null) as RoutePage | null);
    if (id) S.route.selected = null;
  },
  'route-set'(line) {
    const points = line
      .split(';')
      .map(at => at.split(',').map(Number))
      .filter(at => at.length === 2 && at.every(Number.isFinite))
      .map(([x, y]): Pos => [x!, y!]);
    setRoute(points);
  },
  'route-load'(id) {
    const route = S.routes.find(one => one.id === id);
    if (route) setRoute(route.points, route.name);
  },
  'route-keep'() {
    const { points, name } = S.route;
    if (points.length > 1)
      S.routes = [
        { id: `r${Date.now().toString(36)}`, name: name || U().distance(lengthOf(points)), points },
        ...S.routes
      ];
  },
  'route-forget'(id) {
    S.routes = S.routes.filter(route => route.id !== id);
  },
  'route-draw'() {
    S.route.drawing = !S.route.drawing;
  },
  'route-undo'() {
    const { past } = S.route;
    const before = past.at(-1);
    if (!before) return;
    S.route.past = past.slice(0, -1);
    setPoints(before);
    S.route.selected = null;
  },
  'route-loop'() {
    const { points } = S.route;
    if (points.length > 2) {
      remember();
      setPoints([...points, points[0]!]);
    }
  },
  'route-turn'() {
    remember();
    setPoints([...S.route.points].reverse());
  },
  'route-clear'() {
    remember();
    setPoints([]);
    S.route.selected = null;
    S.route.name = '';
    S.page = null;
  },
  'route-ground'() {
    S.route.overGround = !S.route.overGround;
  },
  'route-speed'(by) {
    S.route.speed = clamp(S.route.speed + kmh(Number(by)), kmh(8), kmh(60));
  },
  'route-pick'(text) {
    const i = Number(text);
    S.route.selected = text === '' || S.route.selected === i ? null : i;
    if (S.route.selected !== null) S.page = null;
  },
  'route-drop'() {
    const { points, selected } = S.route;
    if (selected === null) return;
    remember();
    setPoints(points.filter((_, i) => i !== selected));
    S.route.selected = null;
  },
  'route-glide'() {
    const { points, selected } = S.route;
    const at = selected === null ? null : points[selected];
    if (!at) return;
    act('glide');
    S.glide.from = { kind: 'turn', index: selected! };
    S.glide.back = 'route';
    S.site = null;
    flyTo(at, 1.5);
  },
  'route-here'() {
    const { points, selected } = S.route;
    const at = selected === null ? null : points[selected];
    if (at) act(`here:${at.join(',')}`);
  }
});

/* ---- on the map ---- */
/** Points of a hand-drawn line closer than this on the screen are one, and bumps smaller than that are straight, px. */
const APART_PX = 6;
const BUMP_PX = 14;
const BESIDE = 34;
const LABELS_FROM = 0.5;
const MIDDLE_PX = 70;
tool('route', {
  tap(at) {
    if (S.page) S.page = null;
    else if (S.route.selected !== null) S.route.selected = null;
    else add(at);
  },
  hold: add,
  launch: (_id, at) => add(at),
  take(mark, at) {
    if (S.route.drawing && !mark) {
      const line: Pos[] = [at];
      remember();
      setPulling(true);
      return {
        move(to) {
          const before = line.at(-1)!;
          if (Math.hypot(to[0] - before[0], to[1] - before[1]) * S.map.k > APART_PX) line.push(to);
          setPoints([...line]);
          render();
        },
        end() {
          setPoints(simplify(line, BUMP_PX / S.map.k));
          S.route.drawing = false;
          setPulling(false);
          render();
        }
      };
    }
    const [, kind, text] = /^(turn|middle)-(\d+)$/.exec(mark ?? '') ?? [];
    if (!kind) return null;
    let i = Number(text);
    let fresh = true;
    return {
      move(to) {
        if (fresh) {
          remember();
          fresh = false;
          setPulling(true);
          if (kind === 'middle') {
            i++;
            setPoints([...S.route.points.slice(0, i), to, ...S.route.points.slice(i)]);
          }
        }
        setPoints(S.route.points.map((point, n) => (n === i ? to : point)));
        S.route.name = '';
        render();
      },
      end() {
        setPulling(false);
        render();
      }
    };
  },
  under(stage, c) {
    const { points } = S.route;
    if (points.length < 2) return;
    const flown = routeNow();
    const line = (a: Pos, b: Pos, color: string, width: number) => {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.beginPath();
      c.moveTo(...stage.at(...a));
      c.lineTo(...stage.at(...b));
      c.stroke();
    };
    c.lineCap = c.lineJoin = 'round';
    c.lineWidth = 9;
    c.strokeStyle = '#fff';
    c.beginPath();
    points.forEach((at, i) => {
      const [x, y] = stage.at(...at);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    });
    c.stroke();
    if (!flown) points.slice(1).forEach((at, i) => line(points[i]!, at, light.plan, 5.4));
    else
      for (const { from, to, verdict } of flown.stretches)
        line(
          from,
          to,
          verdict === 'no'
            ? light.no
            : verdict === 'care'
              ? light.care
              : verdict === 'unknown'
                ? '#8494a8'
                : light.plan,
          5.4
        );
  },
  marks() {
    const { points, selected } = S.route;
    const flown = routeNow();
    const out: Extra[] = [];
    points.forEach((at, i) => {
      const last = i > 0 && i === points.length - 1;
      const time = flown?.times[i];
      if (last && Math.hypot(at[0] - points[0]![0], at[1] - points[0]![1]) < 2) return;
      out.push({
        id: `turn-${i}`,
        at,
        kind: 'turn',
        ...(i === 0
          ? { art: iconSvg('glide', 17, 2.6) }
          : last
            ? { art: iconSvg('flag', 15, 2.8) }
            : { text: String(i) }),
        act: `route-pick:${i}`,
        ...(selected === i ? { on: true } : {}),
        ...(time !== undefined && i && S.map.k > LABELS_FROM ? { label: clock(time) } : {}),
        name: i ? `Turnpoint ${i}${time === undefined ? '' : `, ${clock(time)}`}` : 'Start of the route'
      });
    });
    points.slice(1).forEach((at, i) => {
      const a = points[i]!;
      if (Math.hypot(at[0] - a[0], at[1] - a[1]) * S.map.k > MIDDLE_PX)
        out.push({
          id: `middle-${i}`,
          at: [(a[0] + at[0]) / 2, (a[1] + at[1]) / 2],
          kind: 'middle',
          light: true,
          name: 'Drag to add a turnpoint'
        });
    });
    if (flown?.worst && flown.worst.verdict !== 'ok') {
      /* on a turnpoint the sign stands beside it */
      const {
        middle: [wx, wy]
      } = flown.worst;
      const under = points
        .map(([x, y]) => [(wx - x) * S.map.k, (wy - y) * S.map.k] as const)
        .find(([x, y]) => Math.hypot(x, y) < BESIDE);
      out.push({
        id: 'worst',
        at: flown.worst.middle,
        ...(under ? { shift: [-BESIDE - under[0], -under[1]] as const } : {}),
        kind: 'note',
        art: markSvg(flown.worst.verdict, 24),
        act: 'route-page:legs',
        name: flown.reason ? ROUTE_REASONS[flown.reason].name : 'Not known'
      });
    }
    return out;
  }
});
