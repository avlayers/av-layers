/** Cloud at a height: every body of cloud is looked at by itself, and the one that stands in the way most decides. */
import { RULES, type Air } from '@av/sky';
import { by } from '@av/sky/math';
import { care, FINE, no, unknown, type Judgement } from './judge.ts';

/** A body of cloud, m above the sea, and the share of the sky it fills. */
interface Cloud {
  readonly lo: number;
  readonly hi: number;
  readonly cover: number;
}
/** A judgement on cloud, and the height that decides it: the top of cloud one stands over, or else its base; null where there is none to name. */
interface CloudJudgement extends Judgement {
  readonly z: number | null;
}
/** A pilot this far under the base of a layer has it around the head, m. */
const FRAYED = 25;

/** Everything one could end up in. Cumulus have no top: they climb up the slope a launch stands on. */
const cloudsIn = ({ layers, fog, cumulus }: Air): readonly Cloud[] => [
  ...(fog === null ? [] : [{ lo: -Infinity, hi: fog, cover: 1 }]),
  ...layers.filter(({ cover }) => cover > RULES.coverFew),
  ...(cumulus === null ? [] : [{ lo: cumulus, hi: Infinity, cover: 1 }])
];
function judge({ lo, hi, cover }: Cloud, z: number, gap: number): CloudJudgement {
  const isBroken = cover > RULES.coverBroken;
  if (z >= hi) return isBroken ? { ...care('over-cloud'), z: hi } : { ...FINE, z: null };
  if (z > lo - FRAYED) return { ...(isBroken ? no('in-cloud') : care('in-cloud')), z: Number.isFinite(lo) ? lo : hi };
  return { ...(lo - z < gap ? care('cloud-close') : FINE), z: lo };
}
/** Whether there is cloud near this height without a known base; null where the forecast has no cloud cover. */
function isOpen({ hour: { cover, bands }, unplaced }: Air, z: number, gap: number): boolean | null {
  if (cover.low === null && cover.all === null) return null;
  return unplaced.some(band => band === 'low' || z + gap > bands.low);
}

/** Worst first; of two that weigh the same, the one a pilot is in, then the one overhead. */
const WORST = ['no', 'care', 'ok'] as const;
const NEAREST = ['in-cloud', 'cloud-close', 'over-cloud', null] as const;
const weight = ({ verdict, reason }: CloudJudgement): number =>
  WORST.indexOf(verdict as (typeof WORST)[number]) * NEAREST.length +
  NEAREST.indexOf(reason as (typeof NEAREST)[number]);
/** `gap`: the least height of cloud above a pilot at `z`. */
export function cloudCheck(air: Air, z: number, gap: number): CloudJudgement {
  const clouds = cloudsIn(air);
  const [first] = clouds.map(cloud => judge(cloud, z, gap)).sort(by(weight, ({ z: height }) => height ?? Infinity));
  if (first && first.verdict !== 'ok') return first;
  const open = isOpen(air, z, gap);
  if (open === null) return { ...unknown('missing'), z: null };
  return open || air.hour.risks?.lowCloud ? { ...care('low-cloud'), z: null } : (first ?? { ...FINE, z: null });
}
