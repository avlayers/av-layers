/** In front of the hill: cloud layers, fog, rain, storms, haze and the freezing level. */
import { UNKNOWN } from '../../hour.ts';
import { smoothstep } from '../../math.ts';
import { RULES as R } from '../../rules.ts';
import { bolt, fall, flake, flat, flock, fog, ground, layer, stormCeiling, type Pt } from '../../shapes/index.ts';
import { hatching, path, rect } from '../../svg.ts';
import { freePlace, unknownPlace } from './rooms.ts';
import { cloudVerdict, number, part, type Scene, type Sky } from './scene.ts';

export const hill = ({ geo, frame: { w, h } }: Scene): string => ground(geo.line, w, h);

/** Layers to draw. A middle one in a wave is drawn as a lens cloud, with the wave. */
const shown = ({ layers, storm, geo, air }: Scene): Scene['layers'] =>
  storm ? [] : layers.filter(({ lo, level }) => geo.y(lo) >= -4 && !(level === 'mid' && air.wave[0]));
/** From edge to edge. */
const across = (w: number, y: number): readonly Pt[] => flat(-8, w + 8, y);
/** A layer below the picture shows this much of its top at the lower edge, px. */
const PEEK = 12;
export function clouds(scene: Scene): string {
  const { geo, frame, tall } = scene;
  const { id, w, h } = frame;
  return shown(scene)
    .map(({ lo, hi, cover }, n) => {
      const top = Math.min(h - PEEK, geo.y(Math.min(hi, geo.hi + 400)));
      const base = geo.y(lo);
      if (cover >= R.coverFull)
        return layer(across(w, Math.max(-9, top)), across(w, base), { id: `${id}d${n}`, bump: 30, cover });
      return flock(
        w * 0.2,
        w + 20,
        () => Math.max(2, top),
        () => Math.max(16, base),
        cover,
        { size: tall ? 56 : 46, seed: n * 5 }
      );
    })
    .join('');
}
/** Along the upper edge: cloud without a known height, and hatching where the forecast has no cloud cover. */
export function unknownCloud({ air, storm, frame: { id, w } }: Sky): string {
  if (storm) return '';
  if (air.unplaced.length) {
    const cover = Math.max(...air.unplaced.map(cloud => cloud.cover));
    return layer(across(w, -9), across(w, 13), { id: `${id}u`, bump: 30, cover });
  }
  if (!air.missing.has('cloud')) return '';
  return hatching(`${id}m`, 7, 45) + rect('', { width: w, height: 13 }, { fill: `${id}m` });
}
/** The edge of the layer that decided the check, or else the base of the lowest layer. */
export function cloudNumber(scene: Scene): string {
  const { air, storm, geo, frame } = scene;
  const { w, h, marks } = frame;
  if (storm) return '';
  const [first] = shown(scene);
  const heightAt = (z: number, on?: 'cloud'): string => {
    const text = frame.height(z);
    const y = Math.min(h - 8, Math.max(20, geo.y(z) - 9));
    const x = freePlace(scene, [w, w * 0.6, w * 0.4], y, text) ?? w;
    return number(frame, x, y, text, { verdict: cloudVerdict(scene, z), anchor: 'middle', on });
  };
  const value = marks.cloud?.value;
  const decided = shown(scene).find(({ lo, hi }) => lo === value || hi === value);
  if (value !== undefined && decided) return part(decided.lo === value ? 'cloud' : 'cloud-top', heightAt(value));
  if (air.unplaced.length) {
    const verdict = value === undefined ? marks.cloud?.verdict : undefined;
    const { x, y } = unknownPlace(scene);
    return part('cloud', number(frame, x, y, UNKNOWN, { verdict, anchor: 'middle' }));
  }
  if (!first || first.lo !== air.cloudBase) return '';
  return part('cloud', heightAt(first.lo, first.cover >= R.coverFull ? 'cloud' : undefined));
}

export function fogs({ air, geo, frame: { id, w, h } }: Scene): string {
  if (air.fog === null) return '';
  const y = geo.y(air.fog);
  const line: Pt[] = [
    [-6, y],
    [w * 0.33, y + 1],
    [w * 0.66, y - 1],
    [w + 6, y]
  ];
  return fog(line, h + 2, `${id}f`);
}
export function fogNumber(scene: Scene): string {
  const { air, geo, frame, layers } = scene;
  const { fog: top } = air;
  /* a closed layer just above has its own number */
  if (top === null || layers.some(({ cover, lo }) => cover > R.coverGrey && lo < top + 250)) return '';
  return number(frame, frame.w - 14, Math.max(16, geo.y(top) - 6), frame.height(top), {
    anchor: 'end',
    size: 'md',
    verdict: cloudVerdict(scene, top)
  });
}

export function thunder({ air, storm, frame: { w }, wind }: Scene): string {
  if (storm) return stormCeiling(w) + bolt(w * (wind.side === 'behind' ? 0.27 : 0.79), 50, 3.2);
  return air.storm === R.stormDry ? bolt(w * 0.9, 24, 1.9, true) : '';
}
export function falling({ air: { precipitation }, storm, geo, frame: { w, h } }: Scene): string {
  if (!precipitation && !storm) return '';
  return fall(8, w + 10, 28, h - 4, {
    kind: precipitation?.kind ?? 'rain',
    rate: precipitation?.rate ?? 3,
    melt: precipitation?.melts ? geo.y(precipitation.melts) : null,
    gap: 15
  });
}
export function freezing({ air: { freezingLevel }, geo, place, frame: { w } }: Scene): string {
  if (freezingLevel === null || freezingLevel >= geo.hi - 40) return '';
  if (freezingLevel <= (place.landing ?? place.launch) + 80) return flake(w - 13, 14, 6.5);
  const y = geo.y(freezingLevel);
  return path('freezing-level', `M0 ${Math.round(y)}H${w - 24}`) + flake(w - 13, y, 6.5);
}
export const haze = ({ air, dark, frame: { w, h } }: Sky): string =>
  air.haze > R.hazeMin && !dark
    ? rect('haze-over', { width: w, height: h }, { thick: smoothstep(R.hazeMin, 1, air.haze) })
    : '';
