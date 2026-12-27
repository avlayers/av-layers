/** Cloud layers and cumulus. The clouds of neighbouring hours are one body if they meet. */
import type { Feature } from '../../day/index.ts';
import { areOneCloud, isTower, type ThermalCloud } from '../../read/index.ts';
import { RULES as R } from '../../rules.ts';
import { cirrus, cloudBody, lens, updraft, type CloudLook, type Slice } from '../../shapes/index.ts';
import type { Paper, Sheet } from './paper.ts';

function lenses({ start, end, y, small }: Sheet, feature: Feature<'deck'>): string {
  const size = small ? 16 : 46;
  let out = '';
  for (let x = start(feature) + size * 0.8; x < end(feature); x += size * 1.9)
    out += lens(x, y(feature.hi[0]) + 4, size);
  return out;
}
function streaks({ start, end, y, hi }: Sheet, feature: Feature<'deck'>): string {
  const cover = feature.values.reduce((a, b) => a + b, 0) / feature.values.length;
  const head = Math.max(3, y(Math.min(hi, feature.hi[0])));
  return cirrus(start(feature), end(feature), head, Math.max(12, y(feature.lo[0]) - head), cover);
}
const isLens = ({ layers }: Feature<'deck'>): boolean => layers[0].isLens ?? false;
const isCirrus = ({ layers }: Feature<'deck'>): boolean =>
  layers.at(-1)!.level === 'high' && layers.some(({ ice }) => ice);

type Cloud = Feature<'cumulus'> | Feature<'deck'>;
/** Whether a cloud turns into one of the other kind in the next hour: cumulus spread into a layer, or a layer breaks up. */
function turnsInto(cloud: Cloud, next: Cloud, step: number): boolean {
  const later = next.hours[0] - cloud.hours.at(-1)!;
  return cloud.kind !== next.kind && later > 0 && later <= step && areOneCloud(cloud.layers.at(-1)!, next.layers[0]);
}
function bodiesOf(parts: readonly Cloud[], step: number): readonly (readonly Cloud[])[] {
  const bodies: Cloud[][] = [];
  for (const cloud of [...parts].sort((a, b) => a.hours[0] - b.hours[0])) {
    const before = bodies.find(body => turnsInto(body.at(-1)!, cloud, step));
    if (before) before.push(cloud);
    else bodies.push([cloud]);
  }
  return bodies;
}

const lookOfLayer = (cover: number): CloudLook => {
  if (cover >= R.coverFull) return 'grey';
  return cover >= R.coverBroken ? 'broken' : 'few';
};
const LOOKS = { cumulus: 'white', spread: 'grey', tower: 'dark' } as const satisfies Record<
  ThermalCloud['kind'],
  CloudLook
>;
/** The looks of a cloud in its hours. */
function looksOf(cloud: Cloud): readonly CloudLook[] {
  if (cloud.kind === 'deck') return cloud.layers.map(({ cover }) => lookOfLayer(cover));
  return cloud.layers.map(({ kind }) => LOOKS[kind]);
}
/** Usual width of a puff, as a share of an hour and its limits, and least depth of a cloud, px. */
const PUFF = { hour: 0.8, days: 12, card: 22, full: 32, max: 60 };
const LEAST = { days: 4.5, card: 7, full: 9 };
function bodyArt(sheet: Sheet, parts: readonly Cloud[], n: number): string {
  const { id, at, y, start, end, top: edge, floor, small, detail, hourWide } = sheet;
  const slices = parts.flatMap(cloud => {
    const looks = looksOf(cloud);
    return cloud.hours.map((hour, i): Slice => {
      const base = Math.min(floor, y(cloud.lo[i]));
      const top = Math.max(edge - 8, Math.min(y(cloud.hi[i]), base - LEAST[detail]));
      return { x: at(hour), top, base, cover: cloud.layers[i].cover, look: looks[i] };
    });
  });
  const ends = [{ ...slices[0], x: start(parts[0]) }, ...slices, { ...slices.at(-1)!, x: end(parts.at(-1)!) }];
  return cloudBody(ends, {
    id: `${id}c${n}`,
    puff: small ? PUFF.days : Math.max(PUFF[detail], Math.min(PUFF.max, hourWide * PUFF.hour)),
    isLayer: parts.every(({ kind }) => kind === 'deck'),
    seed: n * 11
  });
}
export function clouds(sheet: Sheet): string {
  const { all, hi, step } = sheet;
  const isInView = ({ lo }: Feature): boolean => lo.some(z => z <= hi);
  const layers = all('deck').filter(isInView);
  const heaps = all('cumulus').filter(isInView);
  const parts: readonly Cloud[] = [
    ...layers.filter(layer => !isLens(layer) && !isCirrus(layer)),
    ...heaps.filter(heap => !isTower(heap.layers[0]))
  ];
  return [
    ...layers.filter(isCirrus).map(layer => streaks(sheet, layer)),
    ...layers.filter(isLens).map(layer => lenses(sheet, layer)),
    ...bodiesOf(parts, step).map((body, n) => bodyArt(sheet, body, n))
  ].join('');
}

/** Arrows below the cumulus that can pull a glider in. */
export function pulls({ all, airs, big, x, y }: Paper): string {
  if (!big) return '';
  return all('cumulus')
    .map(({ hours, layers, lo }) => {
      const strong = layers.flatMap((layer, i) => (layer.cloudSuck && !isTower(layer) ? [i] : []));
      if (!strong.length) return '';
      const i = strong[strong.length >> 1];
      const lift = airs.find(({ hour }) => hour.hour === hours[i])?.lift;
      return updraft(x(hours[i]), y(lo[i]) + 4, lift?.climb ?? 0);
    })
    .join('');
}
