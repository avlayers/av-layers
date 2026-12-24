/**
 * The invented week behind the same doors as the real one. `gaps: true` leaves blank what no server supplies today; without it every
 * door answers, so a screen can be looked at both ways.
 */
import {
  blank,
  clockAt,
  covers,
  LOADING,
  reaches,
  ready,
  unserved,
  type Airspace,
  type Box,
  type Choice,
  type Feed,
  type Field,
  type FieldId,
  type Found,
  type Landing,
  type Lines,
  type Reading,
  type Run,
  type Seen,
  type Week,
  type WindField
} from '@av/feed';
import {
  distance,
  latLon,
  metresPerUnit,
  spotOn,
  xy,
  type LatLon,
  type Observation,
  type Pos,
  type Relief,
  type Spot,
  type Station
} from '@av/pilot';
import { polar } from '@av/sky/math';
import { ORIGIN, REGION, reliefFrom, type SampleAssets } from './ground.ts';
import { createAreas } from './areas.ts';
import { sampleHour } from './hours.ts';
import { AIRSPACE, LANDINGS, LAUNCHES, sectorsOf, STATION_KIND, STATIONS } from './region.ts';
import { waveCut } from './wave.ts';
import { createWeather, dayOf, type Version, type Weather } from './weather.ts';

const KMH = 3.6;
const ZONE = 'Europe/Vienna';
/** Ten in the morning of the sample's first day, Thursday 13 August 2026. */
const SAMPLE_NOW = Date.UTC(2026, 7, 13, 8, 6);
const HOUR_MS = 3_600_000;
/** Units between the forecasts along a line: about 2 km. */
const ALONG = 28;
/** Minutes since each station last spoke, in the order of the list. */
const AGES = [2, 1, 3, 1, 9, 2, 1, 3, 13, 2, 1, 2, 4, 1, 3, 2, 190, 1, 2];
/** The two forecasts the site has for the Alps, and the last day each reaches. */
const MODELS = {
  'icon-eu': { name: 'ICON-EU', gridKm: 7, reach: 2 },
  gfs: { name: 'GFS', gridKm: 25, reach: 6 }
} as const;
type ModelId = keyof typeof MODELS;

export interface SampleOptions {
  readonly assets: SampleAssets;
  readonly now?: number;
  /** Leave blank what no server supplies today. */
  readonly gaps?: boolean;
  /** How the outside behaves, to look at a screen without a signal, with a late forecast or while it loads. */
  readonly net?: 'on' | 'late' | 'loading' | 'failed' | 'off';
  /** What the phone holds when there is no signal. */
  readonly holds?: (place: LatLon, t: number) => boolean;
}
const steady = (a: number, b: number): number => {
  const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return n - Math.floor(n);
};

export interface SampleFeed extends Feed {
  /** Changes how the outside behaves and tells the listeners. */
  set(change: Partial<Omit<SampleOptions, 'assets'>>): void;
}

export function createSampleFeed(options: SampleOptions): SampleFeed {
  let state = {
    net: 'on' as NonNullable<SampleOptions['net']>,
    gaps: false,
    holds: (() => true) as NonNullable<SampleOptions['holds']>,
    now: SAMPLE_NOW,
    ...options
  };
  const listeners = new Set<() => void>();
  const relief: Relief = reliefFrom(options.assets.heights);
  const weathers = new Map<Version, Weather>();
  const clock = clockAt(ZONE, state.now);
  const weather = (version: Version): Weather => {
    let made = weathers.get(version);
    if (!made) weathers.set(version, (made = createWeather(relief, options.assets.valleys, version)));
    return made;
  };
  const local = (at: Pos): Pos => [at[0] - ORIGIN[0], at[1] - ORIGIN[1]];
  const inside = ({ lat, lon }: LatLon): boolean =>
    lat >= REGION.south && lat <= REGION.north && lon >= REGION.west && lon <= REGION.east;
  /** The state every door shares: loading, no signal, a server that fails, a place outside. */
  const shut = (place?: LatLon): Reading<never> | null =>
    state.net === 'loading'
      ? LOADING
      : state.net === 'failed'
        ? blank('failed')
        : place && !inside(place)
          ? blank('outside')
          : null;

  const first = clock.ms(0);
  const run = (id: ModelId, before = 0): Run => {
    const model = MODELS[id];
    const cycle = first + (8 - 6 * (before + (state.net === 'late' ? 1 : 0))) * HOUR_MS;
    return {
      model: id,
      name: model.name,
      gridKm: model.gridKm,
      cycle,
      mapEnd: clock.ms((state.gaps ? Math.min(model.reach, 2) : model.reach) * 24 + 23),
      end: clock.ms(model.reach * 24 + 23),
      late: state.net === 'late'
    };
  };
  const runs = () => (Object.keys(MODELS) as ModelId[]).map(id => run(id));
  /** Which model speaks for a day under a choice. */
  const modelOn = (day: number, { model }: Choice): ModelId | null => {
    const id = model === 'gfs' || model === 'icon-eu' ? model : null;
    if (id) return day <= MODELS[id].reach ? id : null;
    return day <= MODELS['icon-eu'].reach ? 'icon-eu' : day <= MODELS.gfs.reach ? 'gfs' : null;
  };
  const versionOf = (id: ModelId, { model, before = 0 }: Choice): Version =>
    before > 0 ? (`run${Math.min(4, before)}` as Version) : model === 'gfs' && id === 'gfs' ? 'gfs' : '';

  const phone = createAreas(first, () => {
    if (state.net === 'off') {
      weeks.clear();
      answers.clear();
    }
    for (const listener of listeners) listener();
  });
  /** With no signal only what an area holds can be shown. */
  const onPhone = (place: LatLon, t: number): boolean => {
    const at = xy(place.lat, place.lon);
    const ms = clock.ms(t);
    return (
      state.holds(place, t) && phone.now(state.now).list.some(area => reaches(area, ms) && covers(area.extent, at))
    );
  };

  const weeks = new Map<string, Week>();
  const weekAt = (place: LatLon, choice: Choice): Week => {
    const key = `${place.lat.toFixed(4)},${place.lon.toFixed(4)}|${choice.model ?? ''}|${choice.before ?? 0}|${state.net === 'off'}`;
    let week = weeks.get(key);
    if (!week) {
      const [x, y] = local(xy(place.lat, place.lon));
      const hours = new Map<number, ReturnType<typeof sampleHour>>();
      week = {
        run: day => {
          const id = modelOn(day, choice);
          return id && day >= -1 ? run(id, choice.before) : null;
        },
        at: t => {
          const slot = Math.round(t * 4) / 4;
          const day = dayOf(slot);
          const id = modelOn(day, choice);
          if (!id || day < -1 || (state.net === 'off' && !onPhone(place, slot))) return null;
          let hour = hours.get(slot);
          if (!hour)
            hours.set(
              slot,
              (hour = sampleHour(
                weather(versionOf(id, choice)),
                x,
                y,
                slot,
                clock.ms(slot),
                day > MODELS['icon-eu'].reach
              ))
            );
          return hour;
        }
      };
      if (weeks.size > 400) weeks.clear();
      weeks.set(key, week);
    }
    return week;
  };

  const spots: readonly Spot[] = LAUNCHES.flatMap(
    ([id, name, area, lat, lon, alt, sectors, guessed, , tow]) =>
      spotOn(relief, {
        id,
        name,
        area,
        lat,
        lon,
        alt,
        kind: 'launch',
        sectors: sectorsOf(sectors),
        guessed: !!guessed,
        ...(tow ? { flat: true } : {})
      }) ?? []
  );
  const fields = Object.entries(LANDINGS).map(([id, [name, lat, lon, alt]]) => ({ id, name, alt, at: xy(lat, lon) }));
  const landingOf = (spot: Spot): Landing | null => {
    if (spot.flat) return null;
    const listed = LAUNCHES.find(([id]) => id === spot.id);
    if (listed) return fields.find(field => field.id === listed[8]) ?? null;
    return (
      fields
        .filter(field => spot.alt - field.alt > 150 && distance(field.at, spot.at) < 9000)
        .sort((a, b) => distance(a.at, spot.at) - distance(b.at, spot.at))[0] ?? null
    );
  };
  /** The same answer object for the same question, so a screen can tell that nothing changed. */
  const answers = new Map<string, unknown>();
  const kept = <T>(key: string, make: () => T): T => {
    if (!answers.has(key)) {
      if (answers.size > 80) answers.clear();
      answers.set(key, make());
    }
    return answers.get(key) as T;
  };
  const inView = (view: Box): readonly Spot[] => {
    const list = spots.filter(inBox(view));
    return kept(`view|${list.map(spot => spot.id).join()}`, () => list);
  };
  const inBox =
    ([x0, y0, x1, y1]: Box) =>
    ({ at: [x, y] }: { readonly at: Pos }) =>
      x >= x0 && x <= x1 && y >= y0 && y <= y1;

  /** Whether the map has anything for an hour: every day, or only as far as the servers draw maps today. */
  const mapped = (t: number, choice: Choice): Reading<Weather> => {
    const closed = shut();
    const day = dayOf(t);
    const id = modelOn(day, choice);
    if (closed) return closed;
    if (!id) return blank('outside');
    return state.gaps && day > 2 ? unserved('map-days') : ready(weather(versionOf(id, choice)));
  };
  const cells = new Map<string, unknown>();
  /** Values on a grid of `size` units, filled where they are asked for. */
  const gridded = <T>(
    key: string,
    size: number,
    value: (x: number, y: number) => T
  ): ((x: number, y: number) => T | null) => {
    let store = cells.get(key) as Map<number, T> | undefined;
    if (!store) {
      if (cells.size > 60) cells.clear();
      cells.set(key, (store = new Map()));
    }
    return (x, y) => {
      const i = Math.floor((x - ORIGIN[0]) / size);
      const j = Math.floor((y - ORIGIN[1]) / size);
      if (i < 0 || j < 0 || i * size >= 1024 || j * size >= 1516) return null;
      const at = j * 4096 + i;
      let v = store.get(at);
      if (v === undefined) store.set(at, (v = value((i + 0.5) * size, (j + 0.5) * size)));
      return v;
    };
  };
  const bilinear = (at: (x: number, y: number) => number | null, size: number): Field => ({
    at(x, y) {
      const u = (x - ORIGIN[0]) / size - 0.5;
      const v = (y - ORIGIN[1]) / size - 0.5;
      const i = Math.floor(u);
      const j = Math.floor(v);
      const a = u - i;
      const b = v - j;
      const read = (m: number, n: number) => at(ORIGIN[0] + (m + 0.5) * size, ORIGIN[1] + (n + 0.5) * size);
      const p = read(i, j);
      const q = read(i + 1, j);
      const r = read(i, j + 1);
      const s = read(i + 1, j + 1);
      return p === null || q === null || r === null || s === null
        ? at(x, y)
        : (p * (1 - a) + q * a) * (1 - b) + (r * (1 - a) + s * a) * b;
    }
  });
  const slopeAt = (w: Weather, x: number, y: number) => {
    const m = 73 * 6;
    return { gx: (w.ground(x + 3, y) - w.ground(x - 3, y)) / m, gy: (w.ground(x, y + 3) - w.ground(x, y - 3)) / m };
  };
  const VALUES: Record<FieldId, (w: Weather, x: number, y: number, t: number) => number> = {
    climb: (w, x, y, t) => {
      const { gx, gy } = slopeAt(w, x, y);
      const azimuth = (((((t % 24) + 24) % 24) - 12) * 15 + 180) / 57.3;
      const sun = Math.max(0, Math.min(1, 0.5 - (gx * Math.sin(azimuth) - gy * Math.cos(azimuth)) * 1.1));
      return w.climb(x, y, t) * (0.56 + 0.3 * sun + 0.3 * Math.max(0, Math.min(1, (w.ground(x, y) - 700) / 1500)));
    },
    top: (w, x, y, t) =>
      w.climb(x, y, t) < 0.25 ? 0 : w.top(x, y, t) - 210 + 0.3 * Math.max(0, Math.min(1500, w.ground(x, y) - 900)),
    stars: (w, x, y, t) => {
      const climb = w.climb(x, y, t);
      return w.storm(x, y, t) >= 2 || climb < 0.3
        ? 0
        : (Math.min(1, climb / 3.4) * 0.6 + Math.max(0, Math.min(1, (w.top(x, y, t) - w.ground(x, y)) / 2300)) * 0.4) *
            4.7;
    },
    ridge: (w, x, y, t) => {
      const { gx, gy } = slopeAt(w, x, y);
      const [u, v] = w.wind(x, y, w.ground(x, y) + 120, t);
      return ((u * gx + v * gy) / KMH) * 0.85;
    },
    vertical: (w, x, y, t) => {
      const { gx, gy } = slopeAt(w, x, y);
      const [u, v] = w.wind(x, y, w.ground(x, y) + 400, t);
      const lee = Math.hypot(u, v) < 12 ? 0 : Math.max(0, Math.min(2.6, (-(u * gx + v * gy) / KMH) * 0.3));
      return w.climb(x, y, t) * (-0.42 + 2 * Math.max(0, Math.min(1, (w.ground(x, y) - w.floor(x, y)) / 1150))) - lee;
    },
    cape: (w, x, y, t) => w.cape(x, y, t),
    sight: (w, x, y, t) => w.sight(x, y, t) * 1000,
    gust: (w, x, y, t) => {
      const speed = Math.hypot(...w.wind(x, y, w.ground(x, y) + 60, t));
      const aloft = Math.hypot(...w.wind(x, y, w.ground(x, y) + 750, t));
      return (
        (Math.max(speed * 1.15 + 2, speed * 0.8 + 3 * w.climb(x, y, t)) +
          0.35 * Math.max(0, aloft - 22) +
          w.gustFront(x, y, t)) /
        KMH
      );
    },
    rain: (w, x, y, t) => w.rain(x, y, t),
    storm: (w, x, y, t) => w.storm(x, y, t),
    base: (w, x, y, t) => {
      const layer = w.deck(x, y, t);
      return layer && layer.cover > 0.35 ? layer.base : w.cumulus(x, y, t) < 0.1 ? 0 : w.base(x, y, t);
    },
    cover: (w, x, y, t) =>
      Math.max(
        w.cumulus(x, y, t) * (0.55 + 0.9 * w.noise(x / 26 - t * 0.35, y / 26 + t * 0.12, 3)),
        w.deck(x, y, t)?.cover ?? 0,
        w.high(t) * 0.75
      ),
    'low-cloud': (w, x, y, t) => {
      const layer = w.deck(x, y, t);
      return layer && w.ground(x, y) < layer.top + 40 ? layer.cover : 0;
    }
  };
  /** Values that mean "none here": no thermals, no cumulus. */
  const NONE: ReadonlySet<FieldId> = new Set(['top', 'base']);

  const stationList: readonly Station[] = STATIONS.map(([id, name, lat, lon, z]) => ({
    id,
    name,
    lat,
    lon,
    z,
    kind: STATION_KIND
  }));
  /** The forecast at the station, a little stronger and noisy, so measured and forecast never quite agree. */
  const measured = (station: Station, t: number): Observation => {
    const n = stationList.indexOf(station);
    const [x, y] = local(xy(station.lat, station.lon));
    const k = Math.floor(t * 6 + 1e-6);
    const a = steady(n + 1, k);
    const b = steady(n + 9, k * 1.7);
    const w = weather('');
    const [u, v] = w.wind(x, y, (station.z ?? 1000) + 15, t);
    const base = polar(u, -v);
    const speed = Math.max(0, base.speed * (1 + 0.34 * (a - 0.32)) + 1.8 * a);
    return {
      speed: speed / KMH,
      gust: (speed * (1.28 + 0.4 * b) + 3 + 4 * b) / KMH,
      from: speed < 2 ? null : (base.from + 34 * (b - 0.5) + 360) % 360,
      temp: w.temperature(station.z ?? 1000, t),
      at: clock.ms(t)
    };
  };

  return {
    invented: true,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry() {
      this.set({ net: 'on' });
    },
    get online() {
      return state.net !== 'off';
    },
    set(change) {
      state = { ...state, ...change };
      weeks.clear();
      answers.clear();
      for (const listener of listeners) listener();
    },

    clock: () => clock,
    runs: place => shut(place) ?? ready(runs()),
    week: (place, choice) => shut(place) ?? ready(weekAt(place, choice)),
    along(points, choice) {
      const out = points.map(latLon).find(place => !inside(place));
      const closed = shut(out ?? (points[0] && latLon(points[0])));
      return (
        closed ??
        ready({
          near: ([x, y]) => {
            const place = latLon([Math.round(x / ALONG) * ALONG, Math.round(y / ALONG) * ALONG]);
            return inside(place) ? weekAt(place, choice) : null;
          }
        })
      );
    },
    cut(from, to, t, choice) {
      const closed = mapped(t, choice);
      if (closed.state !== 'ready') return closed;
      return state.gaps
        ? unserved('wave')
        : ready(
            kept(`cut|${from.join()}|${to.join()}|${t}|${choice.model ?? ''}`, () =>
              waveCut(closed.value, relief, from, to, t)
            )
          );
    },

    launches: view => (state.net === 'loading' ? LOADING : ready(inView(view))),
    launchHours(view, t, choice) {
      const from = mapped(t, choice);
      if (from.state !== 'ready') return from;
      return ready(
        kept(
          `hours|${t}|${choice.model ?? ''}|${choice.before ?? 0}|${state.net}|${inView(view)
            .map(spot => spot.id)
            .join()}`,
          () => new Map(inView(view).map(spot => [spot.id, weekAt(spot, choice).at(t) ?? null]))
        )
      );
    },
    hoursAt: (places, t, choice) => {
      const from = mapped(t, choice);
      return from.state === 'ready'
        ? ready(
            kept(
              `at|${t}|${choice.model ?? ''}|${state.net}|${places.map(({ lat, lon }) => `${lat},${lon}`).join(';')}`,
              () => places.map(place => (inside(place) ? weekAt(place, choice).at(t) : null))
            )
          )
        : from;
    },
    spot(place, name) {
      const closed = !inside(place) ? blank('outside') : null;
      const at = xy(place.lat, place.lon);
      if (closed) return closed;
      const near = <T extends { readonly at: Pos }>(list: readonly T[], most: number) =>
        list
          .map(item => ({ item, d: distance(item.at, at) }))
          .filter(({ d }) => d < most)
          .sort((a, b) => a.d - b.d)[0]?.item;
      const peak = near(
        options.assets.map.peaks.map(([x, y, label]) => ({ label, at: [ORIGIN[0] + x, ORIGIN[1] + y] as Pos })),
        600
      );
      const town = near(
        options.assets.map.places.map(([x, y, label]) => ({ label, at: [ORIGIN[0] + x, ORIGIN[1] + y] as Pos })),
        6000
      );
      const spot = spotOn(relief, {
        ...place,
        id: `${place.lat.toFixed(5)},${place.lon.toFixed(5)}`,
        name: name ?? peak?.label ?? town?.label ?? '',
        area: '',
        kind: 'pin'
      });
      return spot ? ready(spot) : blank('outside');
    },
    landing: spot => (state.gaps ? unserved('landings') : ready(landingOf(spot))),
    landings: view => (state.gaps ? unserved('landings') : ready(fields.filter(inBox(view)))),
    lift(place) {
      if (state.gaps) return unserved('lifts');
      const [x, y] = local(xy(place.lat, place.lon));
      let best = Infinity;
      for (const line of options.assets.map.lifts)
        for (let i = 0, a = 0, b = 0; i < line.length; i += 2) {
          a += line[i]! / 10;
          b += line[i + 1]! / 10;
          best = Math.min(best, Math.hypot(a - x, b - y));
        }
      const metres = best * metresPerUnit(y + ORIGIN[1]);
      return ready(metres < 1500 ? metres : null);
    },
    get finds() {
      return state.gaps ? (['launch', 'town'] as const) : (['launch', 'town', 'summit'] as const);
    },
    find(text, near) {
      const query = text.trim().toLowerCase();
      const from = xy(near.lat, near.lon);
      const d = (at: Pos) => distance(at, from);
      const starts = (name: string) =>
        name
          .toLowerCase()
          .split(/[\s-]/)
          .some(word => word.startsWith(query)) || name.toLowerCase().startsWith(query);
      const found: (Found & { readonly far: number })[] = spots
        .filter(spot => !query || starts(spot.name) || starts(spot.area))
        .map(spot => ({
          kind: 'launch',
          name: spot.name,
          area: spot.area,
          place: { lat: spot.lat, lon: spot.lon },
          far: d(spot.at)
        }));
      if (query) {
        const names = (kind: 'town' | 'summit', rows: readonly (readonly [number, number, string, ...number[]])[]) => {
          for (const [x, y, name] of rows)
            if (starts(name)) {
              const at: Pos = [ORIGIN[0] + x, ORIGIN[1] + y];
              found.push({ kind, name, area: '', place: latLon(at), far: d(at) });
            }
        };
        names('town', options.assets.map.places);
        if (!state.gaps) names('summit', options.assets.map.peaks);
      }
      const rank = { launch: 0, town: 1, summit: 2, spot: 3 };
      return ready(found.sort((a, b) => rank[a.kind] - rank[b.kind] || a.far - b.far).slice(0, 24));
    },

    relief: () => ready(relief),
    field(id, t, _view, choice) {
      if (state.gaps && id === 'sight' && dayOf(t) <= 2 && choice.model !== 'gfs') return unserved('sight');
      const from = mapped(t, choice);
      if (from.state !== 'ready') return from;
      const size = id === 'ridge' || id === 'vertical' || id === 'climb' ? 8 : 16;
      const w = from.value;
      const slot = Math.round(t * 4) / 4;
      const at = bilinear(
        gridded(`${id}|${slot}|${choice.model ?? ''}|${choice.before ?? 0}`, size, (x, y) => VALUES[id](w, x, y, slot)),
        size
      );
      return ready(
        NONE.has(id)
          ? {
              at: (x, y) => {
                const v = at.at(x, y);
                return v === null || v < 100 ? null : v;
              }
            }
          : at
      );
    },
    wind(height, t, _view, choice) {
      const from = mapped(t, choice);
      if (from.state !== 'ready') return from;
      const w = from.value;
      const slot = Math.round(t * 4) / 4;
      const z = (x: number, y: number): number =>
        height.kind === 'sea'
          ? height.metres
          : height.kind === 'ground'
            ? w.ground(x, y) + height.metres
            : height.kind === 'top'
              ? w.top(x, y, slot) - 100
              : w.ground(x, y) + 60;
      const at = gridded(
        `wind|${height.kind}|${'metres' in height ? height.metres : ''}|${slot}|${choice.model ?? ''}|${choice.before ?? 0}`,
        8,
        (x, y) => {
          const h = z(x, y);
          if (h < w.ground(x, y) - 30) return null;
          const [u, v] = w.wind(x, y, h, slot);
          return [u / KMH, -v / KMH] as const;
        }
      );
      const field: WindField = { at };
      return ready(field);
    },
    lines(id, t, _view, choice) {
      const from = mapped(t, choice);
      if (from.state !== 'ready') return from;
      const list: Lines = {
        lines:
          id === 'meeting'
            ? MEETING.map(points => ({ value: null, points: points.map(([lat, lon]) => xy(lat, lon)) }))
            : isobars(from.value.pressure(t))
      };
      return ready(list);
    },
    airspace: () =>
      ready(
        AIRSPACE.map((zone): Airspace => ({
          name: zone.name,
          kind: zone.kind,
          cls: zone.cls,
          low: zone.lo,
          high: zone.hi,
          rings: [zone.ring.map(([lat, lon]) => xy(lat, lon))],
          hours: state.gaps ? unserved('airspace-hours') : ready('H24')
        }))
      ),

    areas: () => (state.gaps ? unserved('areas') : ready(phone.now(state.now))),
    stations(view) {
      if (state.net === 'off') return blank('offline');
      if (state.gaps) return unserved('live-wind');
      return ready(
        stationList.flatMap((station, n): Seen[] => {
          const [x, y] = xy(station.lat, station.lon);
          return inBox(view)({ at: [x, y] })
            ? [{ station, now: measured(station, clock.now - AGES[n % AGES.length]! / 60) }]
            : [];
        })
      );
    },
    observed(station) {
      if (state.net === 'off') return blank('offline');
      if (state.gaps) return unserved('live-wind');
      const own = stationList.find(item => item.id === station.id);
      const out: Observation[] = [];
      if (!own) return ready([]);
      for (let t = 6; t <= clock.now; t += 1 / 6) out.push(measured(own, t));
      return ready(out);
    },
    launchWeeks: (view, choice) =>
      state.gaps
        ? unserved('launch-weeks')
        : (shut() ??
          ready(
            kept(
              `weeks|${choice.model ?? ''}|${choice.before ?? 0}|${state.net}|${inView(view)
                .map(spot => spot.id)
                .join()}`,
              () => inView(view).map(spot => ({ spot, week: weekAt(spot, choice) }))
            )
          ))
  };
}

/** Where two winds meet and lift each other. */
const MEETING: readonly (readonly (readonly [lat: number, lon: number])[])[] = [
  [
    [47.36, 11.3],
    [47.375, 11.42],
    [47.385, 11.55],
    [47.4, 11.66],
    [47.425, 11.78],
    [47.445, 11.86]
  ],
  [
    [47.62, 11.2],
    [47.615, 11.4],
    [47.6, 11.58],
    [47.61, 11.75],
    [47.6, 11.94]
  ],
  [
    [47.15, 11.55],
    [47.18, 11.68],
    [47.2, 11.76]
  ]
];
/** Three isobars, 2 hPa apart, leaning over the region. */
function isobars(middle: number): Lines['lines'] {
  return [-2, 0, 2].map(step => ({
    value: Math.round(middle) + step,
    points: Array.from({ length: 12 }, (_, i): Pos => [
      ORIGIN[0] + (i / 11) * 1024,
      ORIGIN[1] + 760 + step * 230 + 60 * Math.sin(i / 2.4 + step)
    ])
  }));
}
