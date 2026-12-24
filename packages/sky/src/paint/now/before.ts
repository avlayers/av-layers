/** In front of the hill: the layers you are under, in or above, and the weather that comes out of them. */
import { INK } from '../../ink.ts';
import { f, soft } from '../../math.ts';
import type { Deck } from '../../read/index.ts';
import { RULES as R } from '../../rules.ts';
import { bolt, fall, flake, flock, fog, layer, stormCeiling, type Pt } from '../../shapes/index.ts';
import { label, type Scene } from './scene.ts';

export const hill = ({ geo: { line }, frame: { w, h } }: Scene): string =>
  `<path d="${line}L${w} ${h}L0 ${h}Z" fill="${INK.hill}"/><path d="${line}" fill="none" stroke="${INK.hillEdge}" stroke-width="1.5" stroke-linejoin="round" stroke-opacity=".55"/>`;

/** Layers the picture shows, with their number in the scene. A middle layer in a wave is drawn as its lens. */
const shown = ({ low, storm, geo, air }: Scene): readonly (readonly [Deck, number])[] =>
  low
    .map((deck, n) => [deck, n] as const)
    .filter(([{ lo, level }]) => !storm && geo.y(lo) >= -4 && !(level === 'mid' && air.wave[0]));

export function decks(scene: Scene): string {
  const { geo, frame, tall } = scene;
  const { id, w } = frame;
  const across = (y: number): Pt[] => [
    [-8, y],
    [w / 2, y],
    [w + 8, y]
  ];
  return shown(scene)
    .map(([{ lo, hi, cover }, n]) => {
      const top = geo.y(Math.min(hi, geo.hi + 400));
      const base = geo.y(lo);
      if (cover >= R.coverFull)
        return `<g opacity="${f(0.55 + 0.42 * cover)}">${layer(across(Math.max(-9, top)), across(base), { id: `${id}d${n}`, bump: 30, dark: 0.5 })}</g>`;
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
export function deckNumber(scene: Scene): string {
  const { geo, frame, ink } = scene;
  const [first] = shown(scene);
  if (!first || first[1] !== 0 || frame.bare || first[0].cover <= 0.35) return '';
  const { lo, cover } = first[0];
  return label(scene, frame.w - 14, Math.min(frame.h - 8, Math.max(20, geo.y(lo) - 9)), frame.height(lo), {
    mark: frame.marks.cloud,
    anchor: 'end',
    size: 15,
    ink: cover >= R.coverFull ? INK.white : ink
  });
}

/** Top of the fog, unless a closed layer just above it hides it. */
const fogTop = ({ air, low }: Scene): number | null =>
  low.some(({ cover, lo }) => cover > 0.8 && lo < (air.fog ?? 0) + 250) ? null : air.fog;
export function fogs(scene: Scene): string {
  const top = fogTop(scene);
  if (top === null) return '';
  const { geo, frame } = scene;
  const { id, w, h } = frame;
  const y = geo.y(top);
  const line: Pt[] = [
    [-6, y],
    [w * 0.33, y + 1],
    [w * 0.66, y - 1],
    [w + 6, y]
  ];
  return fog(line, h + 2, `${id}f`);
}
export function fogNumber(scene: Scene): string {
  const top = fogTop(scene);
  const { geo, frame } = scene;
  if (top === null || frame.bare) return '';
  return label(scene, frame.w - 14, Math.max(16, geo.y(top) - 6), frame.height(top), {
    anchor: 'end',
    size: 14,
    mark: frame.marks.cloud
  });
}

export function thunder({ air, storm, frame: { w }, wind }: Scene): string {
  if (storm) return stormCeiling(w) + bolt(w * (wind.onto ? 0.79 : 0.27), 50, 3.2);
  return air.storm === 1 ? bolt(w * 0.9, 24, 1.9, true) : '';
}
export function falling({ air: { wet }, storm, geo, frame: { w, h } }: Scene): string {
  if (!wet && !storm) return '';
  return fall(8, w + 10, 28, h - 4, {
    kind: wet?.kind ?? 'rain',
    rate: wet?.rate ?? 3,
    melt: wet?.melts ? geo.y(wet.melts) : null,
    light: storm,
    gap: 15
  });
}
/** The height where water freezes, only where it is in the picture. */
export function freezing({ air: { freeze }, geo, place, dark, frame: { w } }: Scene): string {
  if (freeze === null || freeze >= geo.hi - 40) return '';
  const ink = dark ? INK.iceNight : INK.ice;
  if (freeze <= (place.landing ?? place.launch) + 80) return flake(w - 13, 14, 6.5, ink);
  const y = geo.y(freeze);
  return `<path d="M0 ${f(y)}H${w - 24}" stroke="${ink}" stroke-width="1.7" stroke-dasharray=".5 5" stroke-linecap="round"/>${flake(w - 13, y, 6.5, ink)}`;
}
export const haze = ({ air, dark, frame: { w, h } }: Scene): string =>
  air.haze > 0.3 && !dark
    ? `<rect width="${w}" height="${h}" fill="${INK.haze}" fill-opacity="${f(0.45 * soft(0.3, 1, air.haze))}"/>`
    : '';
