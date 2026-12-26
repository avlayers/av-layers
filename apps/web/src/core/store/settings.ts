/** Settings of the pilot, which all windows share, and settings of the map in this window. */
import { windHeight, type WindHeight } from '@av/feed';
import { LIMIT_RANGES, PILOTS, WING_RANGES, type Limits, type Wing } from '@av/pilot';
import { landNames } from '@av/tokens';
import { isLayer } from '../link/index.ts';
import { assign, OPACITY, OVERLAYS, S, type State } from '../state.ts';
import { ownValue } from './borrowed.ts';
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
  if (kind === 'top') return { kind };
  if ((kind !== 'sea' && kind !== 'ground') || typeof metres !== 'number') return now;
  return windHeight(kind, metres) ?? now;
};
const flags = <K extends string>(names: readonly K[]) =>
  Object.fromEntries(names.map(name => [name, flag])) as Record<K, Reader<boolean>>;

const pilotReader = each<Pick<State, 'hasLimits' | 'wing' | 'words' | 'hasNoLetterKeys'>>({
  hasLimits: flag,
  wing,
  words: flag,
  hasNoLetterKeys: flag
});
const lookReader = each<Pick<State, 'theme' | 'model' | 'above'>>({
  theme: oneOf(landNames),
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
/** Whether all limits are stored and valid. */
const NO_LIMITS: Limits = { wind: NaN, gust: NaN, land: NaN, climb: NaN, gap: NaN };
const isComplete = (stored: unknown): boolean => Object.values(limits(stored, NO_LIMITS)).every(Number.isFinite);
const pilotNow = (): Settings => ({ limits: S.limits, ...pilotReader(S, S) });
const mapNow = (): Settings => ({ ...lookReader(S, S), ...mapReader(S.map, S.map) });

export const settingsNow = (): Settings => ({ ...pilotNow(), ...mapNow() });
const textOf = (settings: Settings): string =>
  JSON.stringify(Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, ownValue(name, value)])));

export const SETTINGS: readonly Entry[] = [
  {
    key: 'wm.pilot.v1',
    isShared: true,
    isUserData: true,
    write: () => textOf(pilotNow()),
    read(text) {
      const fields = fieldsIn(text);
      assign(S, pilotReader(fields, S));
      S.limits = limits(fields['limits'], PILOTS.local);
      /* the storage can be cleared, or damaged; the app then asks for the limits again */
      S.hasLimits &&= isComplete(fields['limits']);
    }
  },
  {
    key: 'wm.map.v1',
    write: () => textOf(mapNow()),
    read(text) {
      const fields = fieldsIn(text);
      assign(S, lookReader(fields, S));
      assign(S.map, mapReader(fields, S.map));
    }
  }
];
