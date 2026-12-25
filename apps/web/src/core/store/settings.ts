/** Settings of the pilot, which all windows share, and settings of the map in this window. */
import { windHeight, type WindHeight } from '@av/feed';
import { LIMIT_RANGES, PILOT_IDS, PILOTS, WING_RANGES, type Limits, type Wing } from '@av/pilot';
import { isLayer } from '../link/index.ts';
import { OPACITY, OVERLAYS, S, THEMES, type State } from '../state.ts';
import { each, flag, oneOf, within, type Reader } from './readers.ts';
import { fieldsIn, fieldsOf, type Entry } from './storage.ts';

const limits = each<Omit<Limits, 'steps'>>({
  wind: within(LIMIT_RANGES.wind),
  gust: within(LIMIT_RANGES.gust),
  land: within(LIMIT_RANGES.land),
  climb: within(LIMIT_RANGES.climb),
  gap: within(LIMIT_RANGES.gap)
});
const wing = each<Wing>({
  ratio: within(WING_RANGES.ratio),
  speed: within(WING_RANGES.speed),
  sink: within(WING_RANGES.sink)
});
const height: Reader<WindHeight> = (value, now) => {
  const { kind, metres } = fieldsOf(value);
  if (kind === 'launch' || kind === 'top') return { kind };
  if ((kind !== 'sea' && kind !== 'ground') || typeof metres !== 'number') return now;
  return windHeight(kind, metres) ?? now;
};
const flags = <K extends string>(names: readonly K[]) =>
  Object.fromEntries(names.map(name => [name, flag])) as Record<K, Reader<boolean>>;

const pilotReader = each<Pick<State, 'wing' | 'words' | 'hasNoLetterKeys'>>({
  wing,
  words: flag,
  hasNoLetterKeys: flag
});
const lookReader = each<Pick<State, 'theme' | 'model' | 'above'>>({
  theme: oneOf(THEMES),
  model: (value, now) => (value === null || typeof value === 'string' ? value : now),
  above: flag
});
type Map = State['map'];
const mapReader = each<Omit<Map, 'x' | 'y' | 'k' | 'hidesLayer'>>({
  layer: (value, now) => (typeof value === 'string' && isLayer(value) ? value : now),
  opacity: within(OPACITY),
  height,
  mark: oneOf(['barb', 'arrow']),
  ...flags(['flow', 'marks', 'numbers', 'peaks', ...OVERLAYS])
});

type Settings = Readonly<Record<string, unknown>>;
const pilotNow = (): Settings => ({ pilot: S.pilot, limits: S.limits, ...pilotReader(S, S) });
const mapNow = (): Settings => ({ ...lookReader(S, S), ...mapReader(S.map, S.map) });

/** Settings from a link are not stored. A setting is stored once the pilot changes it. */
let borrowed: { readonly own: Settings; readonly link: Settings } | null = null;
/** `change` applies the settings of a link. */
export function borrowPilotSettings(change: () => void): void {
  const now = (): Settings => ({ ...pilotNow(), ...mapNow() });
  const own = now();
  change();
  borrowed = { own, link: now() };
}
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
function ownSettings(settings: Settings): Settings {
  if (!borrowed) return settings;
  const { own, link } = borrowed;
  return Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [name, isSame(value, link[name]) ? own[name] : value])
  );
}

export const SETTINGS: readonly Entry[] = [
  {
    key: 'wm.pilot.v1',
    isShared: true,
    write: () => JSON.stringify(ownSettings(pilotNow())),
    read(text) {
      const fields = fieldsIn(text);
      S.pilot = oneOf(PILOT_IDS)(fields['pilot'], S.pilot);
      S.limits = limits(fields['limits'], PILOTS[S.pilot]);
      Object.assign(S, pilotReader(fields, S));
    }
  },
  {
    key: 'wm.map.v1',
    write: () => JSON.stringify(ownSettings(mapNow())),
    read(text) {
      const fields = fieldsIn(text);
      Object.assign(S, lookReader(fields, S));
      Object.assign(S.map, mapReader(fields, S.map));
    }
  }
];
