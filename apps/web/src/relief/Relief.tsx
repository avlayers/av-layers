/**
 * The mountains from the side. What a flat map cannot show stands up in here: which slopes the sun is on, how high you can climb against the
 * ridges, what is above the fog, how airspace hangs over the valley, the line you fly. The eye button puts you on launch.
 */
import { render as renderInto, type ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { valueOf } from '@av/feed';
import { landPicture } from '@av/map';
import { ReliefView, type Box, type Kit, type ReliefScene, type World } from '@av/map/relief';
import { bearing, distance, sayCall, type Pos, type Spot } from '@av/pilot';
import { liftInk, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { iconSvg, markSvg, Svg } from '@av/ui';
import { shownT } from '../core/clockwork.ts';
import { calm } from '../core/motion.ts';
import { onBeat } from '../core/beat.ts';
import { act, define, render, sorry } from '../core/run.ts';
import { isDark, S } from '../core/state.ts';
import { dayOf, hourOf, LAST_HOUR } from '../core/time.ts';
import { feed, feedVersion, heightText, kindOf, lookNow, U } from '../core/world.ts';
import { drawnColours } from '../map/fields.ts';
import { mapStage } from '../map/MapView.tsx';
import { launchesInView } from '../map/scene.tsx';
import { BAR, covered, onCover } from '../shell/pane.ts';
import { frame, isWide, onResize } from '../shell/size.ts';
import { wing } from '../paint/hills.ts';
import { weatherAt, type Weather } from './sky.ts';
import { footOf, landingOf, standing, type FlightPoint, type HeightMark } from './things.ts';

type Parts = {
  readonly glide?: typeof import('../glide/model.ts');
  readonly reach?: (typeof import('../glide/reach.ts'))['reachPicture'];
  readonly route?: typeof import('../route/model.ts');
};
let parts: Parts = {};
let view: ReliefView | null = null;
let box: HTMLElement | null = null;
let weather: Weather | null = null;
let seen = '';
/** The planning panes load on their own; the 3D view asks for what it needs of them once they are open. */
function need(): void {
  if (S.pane === 'glide' && !parts.glide)
    void Promise.all([
      import('../glide/model.ts'),
      import('../glide/reach.ts').then(({ reachPicture }) => reachPicture)
    ]).then(([glide, reach]) => {
      parts = { ...parts, glide, reach };
      view?.redraw();
    });
  if (S.pane === 'route' && !parts.route)
    void import('../route/model.ts').then(route => {
      parts = { ...parts, route };
      view?.redraw();
    });
}
/** The line of the open glide or route through the air. */
function flightPath(): readonly FlightPoint[] | null {
  if (S.pane === 'glide') {
    const line = parts.glide?.glideNow()?.line;
    return line
      ? line.steps
          .filter(({ z, ground, metres }) => z > ground - 20 && (!line.hit || metres <= line.hit.metres))
          .map(({ at, z, ground }) => [...at, z, ground] as const)
      : null;
  }
  const flown = S.pane === 'route' ? parts.route?.routeNow() : null;
  return flown
    ? flown.stretches.flatMap(({ middle, air }) =>
        air ? [[...middle, Math.max(air.ground + 180, (air.top ?? air.ground) - 350), air.ground] as const] : []
      )
    : null;
}

/* ---- what the picture is about, and from where it is first seen ---- */
const KM = 1000;
function aim(): ReliefScene['aim'] {
  const { pane, site } = S;
  if (pane === 'route' && S.route.points.length > 1) {
    const { points } = S.route;
    return {
      at: [0, 1].map(i => points.reduce((sum, at) => sum + at[i]!, 0) / points.length) as unknown as Pos,
      far: 25,
      along: null,
      pitch: 0.55
    };
  }
  const start = pane === 'glide' ? parts.glide?.glideStart() : null;
  if (start) {
    const goal = parts.glide!.glideGoal() ?? start.at;
    return {
      at: [(start.at[0] + goal[0]) / 2, (start.at[1] + goal[1]) / 2],
      far: clamp((distance(start.at, goal) / KM) * 2.5, 7.5, 20),
      along: bearing(start.at, goal) + 62,
      pitch: 0.5
    };
  }
  if (pane === 'launch' && site)
    return { at: site.at, far: 9.5, along: site.faces === null ? 0 : site.faces + 180 - 28, pitch: 0.42, up: 0.35 };
  return { at: [S.map.x, S.map.y], far: clamp((frame.w / S.map.k) * 0.073 * 0.9, 8, 24), along: null, pitch: 0.55 };
}
const subject = (): string =>
  `${S.pane === 'route' || S.pane === 'glide' ? S.pane : ''}|${S.pane === 'launch' || S.pane === 'glide' ? (S.site?.id ?? '') : ''}|${S.pane === 'route' ? S.route.points.length : ''}|${S.pane === 'glide' && parts.glide ? 1 : 0}`;
/** The land with the colours of the layer or of the reach on it. */
function paint(area: Box, size: number): HTMLCanvasElement {
  const land = mapStage()?.land;
  const canvas = land?.picture?.(area, size) ?? painted(area, size);
  const c = canvas.getContext('2d')!;
  const k = size / (area[2] - area[0]);
  const reach = S.pane === 'glide' ? parts.reach?.() : null;
  const colours = reach ? null : drawnColours();
  c.globalCompositeOperation = isDark() ? 'source-over' : 'multiply';
  if (reach) {
    c.globalCompositeOperation = 'source-over';
    c.drawImage(reach.picture, (reach.x - area[0]) * k, (reach.y - area[1]) * k, reach.size * k, reach.size * k);
  }
  if (colours) {
    c.globalAlpha = S.map.fade;
    c.drawImage(colours.picture, (colours.x - area[0]) * k, (colours.y - area[1]) * k, colours.w * k, colours.h * k);
  }
  return canvas;
}
/** Land by height, where the ground of the map cannot be asked for a picture. */
function painted([x0, y0, x1, y1]: Box, size: number): HTMLCanvasElement {
  const n = size / 2;
  const cell = (x1 - x0) / n;
  const relief = valueOf(feed().relief([x0, y0, x1, y1], cell * 73));
  const heights = Float32Array.from(
    { length: n * n },
    (_, i) => relief?.at(x0 + ((i % n) + 0.5) * cell, y0 + (Math.floor(i / n) + 0.5) * cell) ?? 500
  );
  const own = landPicture(
    { cols: n, rows: n, metres: cell * 73, at: (i, j) => heights[j * n + i]! },
    S.theme === 'sat' ? 'stone' : S.theme
  );
  const big = Object.assign(document.createElement('canvas'), { width: size, height: size });
  big.getContext('2d')!.drawImage(own, 0, 0, size, size);
  return big;
}
function scene(world: World | null): ReliefScene | null {
  need();
  const t = shownT();
  const quarter = Math.round(t * 12) / 12;
  const open = S.pane === 'launch' && S.site;
  const about = subject();
  const { map } = S;
  const middle = world?.middle.map(Math.round).join() ?? '';
  const key = [about, quarter, feedVersion(), map.cloud, map.rain, S.pane, S.model, middle].join();
  if (world && (seen !== key || !weather)) {
    weather = weatherAt(world, quarter, !!open || S.pane === 'route');
    seen = key;
  }
  const own = weather;
  return {
    subject: about,
    aim: aim(),
    t,
    photo: S.theme === 'sat',
    hour: key,
    puffs: own?.puffs ?? [],
    stand: S.stand && open ? { at: open.at, z: Math.max(open.alt, world?.land(...open.at) ?? 0) } : null,
    look: [
      S.theme,
      map.layer,
      map.bare,
      map.fade,
      map.layer !== 'call' || S.pane === 'glide' ? Math.floor(S.t) : '',
      JSON.stringify(map.height),
      S.pane === 'glide' ? JSON.stringify([S.glide.extra, S.glide.spare, S.glide.still, S.glide.from, S.wing]) : '',
      feedVersion(),
      drawnColours()?.key ?? '',
      middle
    ].join(),
    moment: own?.moment ?? {
      sun: { height: 40, from: 180 },
      dull: 0,
      night: false,
      wet: false,
      lid: null,
      deck: null,
      storm: null,
      lines: [0, 0, 0],
      heights: () => [0, 0, 0]
    },
    paint,
    build(kit) {
      const things = own
        ? standing(kit, own, t, flightPath(), view!.look.yaw)
        : { flat: [], free: [], marks: [], moves: false };
      marks = things.marks;
      return things;
    },
    words(kit) {
      if (box && own) renderInto(<Words kit={kit} marks={marks} weather={own} />, box);
    }
  };
}
let marks: readonly HeightMark[] = [];

/* ---- words and signs over the picture ---- */
const ORDER = { top: 0, base: 1, freeze: 2, wind: 3, gale: 3, cap: 4 } as const;
type Rect = readonly [number, number, number, number];
const px = (v: number): string => `${f(v)}px`;
function Words({
  kit,
  marks: heights,
  weather: { bolts }
}: {
  readonly kit: Kit;
  readonly marks: readonly HeightMark[];
  readonly weather: Weather;
}) {
  const { world, h, zoom } = kit;
  const format = U();
  const out: ComponentChildren[] = [];
  const taken: Rect[] = buttons();
  const dark = isDark();
  const free = (a: number, b: number, c: number, d: number) =>
    !taken.some(q => a < q[2] && c > q[0] && b < q[3] && d > q[1]);
  const take = (...rect: Rect) => {
    taken.push(rect);
  };
  const pin = (id: string, place: Pos, z: number, art: string, name: string, does: string, kind?: string) => {
    const p = world.at(...place, z);
    const q = kit.screen(p);
    if (!q || q[1] > h - 18) return;
    take(q[0] - 15, q[1] - 15, q[0] + 15, q[1] + 15);
    out.push(
      <button
        key={id}
        class="mark-pin"
        data-act={does}
        data-kind={kind}
        data-dim={kit.hidden(p) ? '' : undefined}
        aria-label={name}
        style={{ '--x': px(q[0]), '--y': px(q[1]) }}
      >
        <i>
          <Svg of={art} />
        </i>
      </button>
    );
  };
  const say = (
    id: string,
    x: number,
    y: number,
    kind: string,
    words: ComponentChildren,
    more: { readonly tone?: string | undefined; readonly color?: string; readonly middle?: boolean } = {}
  ) =>
    out.push(
      <span
        key={id}
        class="relief-word"
        data-kind={kind}
        data-tone={more.tone}
        data-middle={more.middle ? '' : undefined}
        style={{ '--x': px(x), '--y': px(y), '--c': more.color }}
      >
        {words}
      </span>
    );

  /* the things you came for */
  if (S.pane === 'route')
    S.route.points.forEach((place, i, all) =>
      pin(
        `turn${i}`,
        place,
        world.land(...place),
        i === 0
          ? iconSvg('glide', 17, 2.6)
          : i === all.length - 1
            ? iconSvg('flag', 15, 2.8)
            : `<svg width="17" height="17" viewBox="0 0 17 17"><text x="8.500" y="13.500" font-size="14" font-weight="800" text-anchor="middle" fill="currentColor">${i}</text></svg>`,
        `Turnpoint ${i}`,
        `route-pick:${i}`,
        'turn'
      )
    );
  else if (!kit.standing) {
    const one = S.pane === 'launch' || S.pane === 'glide' ? S.site : null;
    const list: readonly Spot[] = one
      ? [one]
      : launchesInView()
          .map(({ spot }) => spot)
          .filter(spot => world.inside(...spot.at));
    for (const spot of list) {
      const p = kit.screen(world.at(...spot.at, footOf(kit, spot)));
      const said = one ? lookNow(spot) : launchesInView().find(item => item.spot.id === spot.id)?.look;
      if (!p || !said || (!one && !free(p[0] - 12, p[1] - 12, p[0] + 12, p[1] + 12))) continue;
      pin(
        spot.id,
        spot.at,
        footOf(kit, spot),
        markSvg(kindOf(said.call), one ? 29 : 24, said.call.soft),
        `${spot.name}, ${sayCall(said.call)}`,
        `pin:${spot.id}`
      );
    }
  }
  const goal = S.pane === 'glide' ? parts.glide?.glideGoal() : S.pane === 'launch' && S.site ? landingOf(S.site) : null;
  if (goal) pin('goal', goal, world.land(...goal), iconSvg('flag', 17, 2.6), 'Landing', 'none', 'landing');

  /* numbers on the mast: heights that matter first, then wind, on the side the wind does not blow to */
  const blow = heights.reduce((sum, { tip, at: p }) => {
    const a = tip && kit.screen(tip);
    const b = kit.screen(p);
    return a && b ? sum + a[0] - b[0] : sum;
  }, 0);
  const side = blow < 0 ? 1 : -1;
  for (const mark of [...heights].sort((a, b) => ORDER[a.kind] - ORDER[b.kind])) {
    const q = kit.screen(mark.at);
    if (!q) continue;
    const [x, y] = q;
    const { kind, z, speed = 0, gust, tone, climb = 0 } = mark;
    if (kind === 'gale') {
      take(x - 40, y, x + 40, y + 30);
      say(
        'gale',
        x,
        y + 6,
        'gale',
        <>
          {format.wind(speed)}
          {gust !== null && gust !== undefined && <small>{format.wind(gust)}</small>}
        </>,
        { tone, middle: true }
      );
      continue;
    }
    if (kind === 'cap') {
      const words = format.height(z);
      const half = words.length * 4;
      if (!free(x - half, y - 20, x + half, y - 4)) continue;
      take(x - half, y - 20, x + half, y - 4);
      say(`cap${mark.id}`, x, y - 21, 'cap', words, { color: liftInk(climb, dark), middle: true });
      continue;
    }
    if (kind === 'wind') {
      const words = format.wind(speed);
      const wide = 14 + words.length * 9;
      const a = side > 0 ? x + 7 : x - 7 - wide;
      if (!free(a, y - 9, a + wide, y + 9)) continue;
      take(a, y - 10, a + wide, y + 10);
      say(`wind${Math.round(z)}`, a, y - 10, 'wind', words, { tone });
      continue;
    }
    const words = heightText(z, S.site);
    const wide = words.length * 8.8 + 4;
    const a = side > 0 ? x + 18 : x - 18 - wide;
    if (!free(a, y - 9, a + wide, y + 9)) continue;
    take(x - 16, y - 13, x + 16, y + 9);
    take(a, y - 10, a + wide, y + 10);
    say(
      `sign${kind}`,
      x - 17,
      y - 14,
      'sign',
      <Svg
        of={
          kind === 'top'
            ? `<svg width="34" height="28" viewBox="-17 -20 34 28">${wing(1.5)}</svg>`
            : kind === 'base'
              ? `<svg width="34" height="28" viewBox="0 -4 34 28">${shapes.cloud(17, 16, 30, 15, { seed: 3 })}</svg>`
              : `<svg width="34" height="28" viewBox="-17 -14 34 28"><circle r="9" fill="#fff" fill-opacity=".85"/>${shapes.flake(0, 0, 7)}</svg>`
        }
      />
    );
    say(kind, a, y - 11, kind, words, kind === 'top' ? { color: liftInk(climb, dark) } : {});
  }
  bolts.forEach(({ at: place, z }, i) => {
    const q = kit.screen(world.at(...place, z - 250));
    if (q && q[2] > (kit.standing ? 3 : zoom * 1.12))
      say(
        `bolt${i}`,
        q[0] - 23,
        q[1] - 30,
        'sign',
        <Svg of={`<svg width="46" height="38" viewBox="-23 -26 46 38">${shapes.bolt(0, -10, 1.7)}</svg>`} />
      );
  });
  const rider = view?.riding;
  const on = rider && kit.screen(world.at(...rider));
  if (on)
    say(
      'rider',
      on[0] - 23,
      on[1] - 30,
      'sign',
      <Svg of={`<svg width="46" height="38" viewBox="-23 -26 46 38">${wing(2)}</svg>`} />
    );
  if (!rider) names(kit, free, take, say);
  return <>{out}</>;
}
/** What is that mountain? The high and the near ones, if you can see them; towns only from outside. */
function names(
  kit: Kit,
  free: (a: number, b: number, c: number, d: number) => boolean,
  take: (...rect: Rect) => void,
  say: (
    id: string,
    x: number,
    y: number,
    kind: string,
    words: ComponentChildren,
    more?: { readonly middle?: boolean }
  ) => void
): void {
  const { world, standing: inside, eye, h, zoom } = kit;
  const here = inside ? world.back(eye) : null;
  const from: Pos = here ? [here[0], here[1]] : world.middle;
  const all = mapStage()?.land?.names() ?? [];
  const summits = all
    .filter(({ rank }) => rank >= 4)
    .map(name => {
      const metres = distance(name.at, from);
      const z = Math.max(name.height ?? 0, world.land(...name.at));
      return {
        name,
        metres,
        z,
        weight: here ? (z - here[2] + 600) / (metres + 1500) + (z - 1800) / 9000 : (z - 1200) / (metres + 6000)
      };
    })
    .filter(({ metres }) => metres > (inside ? 900 : 0) && metres < (inside ? 60_000 : 13_500))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 60);
  let n = 0;
  for (const {
    name: { text, at: place },
    z
  } of summits) {
    if (n >= (inside ? 11 : 9)) break;
    const p = world.at(...place, z + 20);
    const q = kit.screen(p);
    const wide = text.length * 3.6 + 4;
    if (!q || q[1] < 22 || q[1] > h - 40 || !free(q[0] - wide, q[1] - 26, q[0] + wide, q[1] - 6) || kit.hidden(p))
      continue;
    take(q[0] - wide, q[1] - 26, q[0] + wide, q[1] - 4);
    say(
      `peak${text}${place[0]}`,
      q[0],
      q[1] - 25,
      'peak',
      <>
        {text}
        {inside && <small>{U().height(z)}</small>}
      </>,
      { middle: true }
    );
    n++;
  }
  if (inside) return;
  for (const { text, at: place, rank } of all) {
    if (rank > (zoom < 14 ? 1 : 0) || !world.inside(...place)) continue;
    const p = world.at(...place, world.land(...place) + 30);
    const q = kit.screen(p);
    const wide = text.length * 3.9 + 4;
    if (!q || !free(q[0] - wide, q[1] - 9, q[0] + wide, q[1] + 9) || kit.hidden(p)) continue;
    take(q[0] - wide, q[1] - 9, q[0] + wide, q[1] + 9);
    say(`town${text}`, q[0], q[1] - 9, 'town', text, { middle: true });
  }
}
/** Places under buttons, so no word hides below one. */
function buttons(): Rect[] {
  const own = box?.getBoundingClientRect();
  return own
    ? [...document.querySelectorAll('.fab, .key, .ruler, .wind-height, .signal')].map(el => {
        const r = el.getBoundingClientRect();
        return [r.left - own.left - 3, r.top - own.top - 3, r.right - own.left + 3, r.bottom - own.top + 3] as const;
      })
    : [];
}
/** The clouds of the library, painted once: four small ones and a thundercloud, side by side. */
async function clouds(): Promise<TexImageSource | null> {
  const canvas = Object.assign(document.createElement('canvas'), { width: 1024, height: 512 });
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="512">${[0, 1, 2, 3].map(i => shapes.cloud(100 + i * 200, 236, 168, 84 + i * 12, { seed: i * 7 + 2 })).join('')}${shapes.cloud(120, 494, 200, 196, { grey: true, seed: 5 })}</svg>`)}`;
  try {
    await image.decode();
  } catch {
    return null;
  }
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return canvas;
}

function size() {
  const el = box?.parentElement;
  const [below, beside] = covered();
  return isWide()
    ? { w: el?.clientWidth ?? frame.w, h: el?.clientHeight ?? frame.h }
    : { w: frame.w - beside, h: Math.max(120, frame.h - (S.tall ? BAR : below) + 14) };
}
export function Relief() {
  const ref = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  useEffect(() => {
    view ??= new ReliefView({
      scene,
      size,
      clouds,
      calm,
      flat: () => S.map,
      relief: (area, cell) => valueOf(feed().relief(area, cell)),
      tap: ([x, y]) => act(`here:${x},${y}`)
    });
    box = words.current;
    const off = onBeat(() => view?.redraw());
    onCover(() => view?.redraw());
    onResize(() => view?.redraw());
    if (view.works3d) view.show(ref.current!);
    else {
      S.relief = S.stand = false;
      sorry('cube');
    }
    return off;
  }, []);
  useEffect(() => {
    view?.redraw();
  });
  return (
    <div class="relief" ref={ref}>
      <div class="map-marks" ref={words} />
    </div>
  );
}
/** The needle turns with the picture. */
export const Compass = () => {
  const turn = Math.round(view?.turn ?? 0);
  return (
    <button class="fab" data-act="north" aria-label="Turn north up">
      <Svg
        of={`<svg width="26" height="26" viewBox="0 0 24 24"><g transform="rotate(${turn} 12 12)"><path d="M12 2.500l4.500 9.500h-9z" fill="var(--wm-no)"/><path d="M12 21.500L7.500 12h9z" fill="currentColor" fill-opacity=".45"/></g></svg>`}
      />
    </button>
  );
};

define({
  relief() {
    if (!S.relief) {
      S.relief = true;
      if (S.tall) S.tall = false;
      return;
    }
    S.stand = false;
    view?.leave(middle => {
      S.relief = false;
      if (middle && S.pane !== 'route' && S.pane !== 'glide') [S.map.x, S.map.y] = middle;
      render();
    });
  },
  stand() {
    const spot = S.site;
    if (!spot) return;
    S.stand = !S.stand;
    if (S.stand) {
      const landing = landingOf(spot);
      view?.face(landing ? bearing(spot.at, landing) : (spot.faces ?? 180));
    } /* towards where you would land */
  },
  north() {
    view?.north();
  },
  ride() {
    if (view?.riding) {
      view.stopRide();
      return;
    }
    const path = flightPath();
    const from = S.t;
    const route = S.pane === 'route' ? parts.route?.routeNow() : null;
    const long = route ? route.times.at(-1)! - S.t : 0;
    if (!path || !view) return;
    view.ride(
      path.map(([x, y, z]) => [x, y, z] as const),
      route ? 26_000 : 11_000,
      route ? 1.7 : 0.95,
      share => {
        const t = Math.floor((from + long * share) * 4) / 4;
        if (long && t !== S.t && dayOf(t) === dayOf(from) && hourOf(t) <= LAST_HOUR) {
          S.t = t;
          render();
        }
      },
      () => {
        if (long) S.t = from;
        render();
      }
    );
  },
  none() {}
});
