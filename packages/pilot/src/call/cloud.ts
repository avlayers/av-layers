/** The cloud check at a height. Every cloud layer is checked, and the worst result decides. */
import { RULES, type Air } from '@av/sky';
import { by } from '@av/sky/math';
import { care, FINE, no, unchecked, unknown, type Judgement } from './judge.ts';

/** A cloud layer, m above the sea, and its cover, 0 to 1. */
interface Cloud {
  readonly lo: number;
  readonly hi: number;
  readonly cover: number;
}

/** All clouds that can be entered. Cumulus have no top here, because they can rise along the slope of a launch. */
const cloudsIn = ({ layers, fog, cumulus }: Air): readonly Cloud[] => [
  ...(fog === null ? [] : [{ lo: -Infinity, hi: fog, cover: 1 }]),
  ...layers.filter(({ cover }) => cover > RULES.coverFew),
  ...(cumulus === null ? [] : [{ lo: cumulus, hi: Infinity, cover: 1 }])
];
/** The value is the top of a layer below, or else the base. */
function judge({ lo, hi, cover }: Cloud, z: number, gap: number): Judgement {
  const isBroken = cover > RULES.coverBroken;
  if (z >= hi) return isBroken ? { ...care('over-cloud'), value: hi } : FINE;
  if (z > lo - RULES.baseMargin)
    return { ...(isBroken ? no('in-cloud') : care('in-cloud')), value: Number.isFinite(lo) ? lo : hi };
  return { ...(lo - z < gap ? care('cloud-close') : FINE), value: lo };
}
/** Cloud without a known height that can be near this one. Null if the forecast has no cloud cover. */
function unplacedNear({ hour: { cover, bands }, unplaced }: Air, z: number, gap: number): Air['unplaced'] | null {
  if (cover.low === null && cover.all === null) return null;
  return unplaced.filter(({ band }) => band !== 'mid' || z + gap > bands.low);
}

/** Worst first. Of two equal ones the layer that contains the pilot comes first, then the one above. */
const WORST = ['no', 'care', 'ok'] as const;
const NEAREST = ['in-cloud', 'cloud-close', 'over-cloud', null] as const;
const weight = ({ verdict, reason }: Judgement): number =>
  WORST.indexOf(verdict as (typeof WORST)[number]) * NEAREST.length +
  NEAREST.indexOf(reason as (typeof NEAREST)[number]);
/** `gap` is the least height of the cloud base above a pilot at `z`. */
export function cloudCheck(air: Air, z: number, gap: number): Judgement {
  const clouds = cloudsIn(air);
  const [first] = clouds.map(cloud => judge(cloud, z, gap)).sort(by(weight, ({ value }) => value ?? Infinity));
  if (first && first.verdict !== 'ok') return first;
  const unplaced = unplacedNear(air, z, gap);
  if (unplaced === null) return unknown('missing');
  /* a total cover without a value for low cloud can be high cloud */
  const isLow = unplaced.some(({ band, cover }) => band !== 'any' && cover > RULES.coverBroken);
  if (isLow || air.hour.risks?.lowCloud) return care('low-cloud');
  return unplaced.length ? unchecked('cloud-unchecked') : (first ?? FINE);
}
