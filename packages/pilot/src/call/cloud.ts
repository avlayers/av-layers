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
/** A verdict, and the height that decides it: the top of a layer below, or else the base; null without one. */
interface CloudJudgement extends Judgement {
  readonly z: number | null;
}

/** All clouds that can be entered. Cumulus have no top here, because they can rise along the slope of a launch. */
const cloudsIn = ({ layers, fog, cumulus }: Air): readonly Cloud[] => [
  ...(fog === null ? [] : [{ lo: -Infinity, hi: fog, cover: 1 }]),
  ...layers.filter(({ cover }) => cover > RULES.coverFew),
  ...(cumulus === null ? [] : [{ lo: cumulus, hi: Infinity, cover: 1 }])
];
function judge({ lo, hi, cover }: Cloud, z: number, gap: number): CloudJudgement {
  const isBroken = cover > RULES.coverBroken;
  if (z >= hi) return isBroken ? { ...care('over-cloud'), z: hi } : { ...FINE, z: null };
  if (z > lo - RULES.baseMargin)
    return { ...(isBroken ? no('in-cloud') : care('in-cloud')), z: Number.isFinite(lo) ? lo : hi };
  return { ...(lo - z < gap ? care('cloud-close') : FINE), z: lo };
}
/** Cover of cloud without a known height that can be near this one, 0 to 1. Null if the forecast has no cloud cover. */
function openCover({ hour: { cover, bands }, unplaced }: Air, z: number, gap: number): number | null {
  if (cover.low === null && cover.all === null) return null;
  const near = unplaced.filter(({ band }) => band === 'low' || z + gap > bands.low);
  return Math.max(0, ...near.map(cloud => cloud.cover));
}

/** Worst first. Of two equal ones the layer that contains the pilot comes first, then the one above. */
const WORST = ['no', 'care', 'ok'] as const;
const NEAREST = ['in-cloud', 'cloud-close', 'over-cloud', null] as const;
const weight = ({ verdict, reason }: CloudJudgement): number =>
  WORST.indexOf(verdict as (typeof WORST)[number]) * NEAREST.length +
  NEAREST.indexOf(reason as (typeof NEAREST)[number]);
/** `gap` is the least height of the cloud base above a pilot at `z`. */
export function cloudCheck(air: Air, z: number, gap: number): CloudJudgement {
  const clouds = cloudsIn(air);
  const [first] = clouds.map(cloud => judge(cloud, z, gap)).sort(by(weight, ({ z: height }) => height ?? Infinity));
  if (first && first.verdict !== 'ok') return first;
  const open = openCover(air, z, gap);
  if (open === null) return { ...unknown('missing'), z: null };
  if (open > RULES.coverBroken || air.hour.risks?.lowCloud) return { ...care('low-cloud'), z: null };
  if (open > 0) return { ...unchecked('cloud-unchecked'), z: null };
  return first ?? { ...FINE, z: null };
}
