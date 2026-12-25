/** What is in the air at a height, and how strong it is. */
import { inversionAt, probe, topicOf, type Air, type Band, type Topic } from '@av/sky';
import { format } from '../core/format.ts';

interface Finding {
  readonly topic: Topic;
  readonly amount: string;
}
/** In tenths of the sky. */
const coverText = (cover: number): string => `${Math.round(cover * 10) * 10}%`;

export function findingAt(air: Air, z: number): Finding | null {
  const [kind] = probe(air, z).kinds;
  if (!kind) return null;
  const { climbRate, warmer } = format();
  const { decks, lift, wave, thermalCloud } = air;
  if (kind === 'inversion') {
    const inversion = inversionAt(air, z);
    return { topic: inversion?.onGround ? 'cold' : 'inversion', amount: inversion ? warmer(inversion.gain) : '' };
  }
  const here = <B extends Band>(bands: readonly B[]): B | undefined => bands.find(({ lo, hi }) => z >= lo && z <= hi);
  if (kind === 'deck') return { topic: 'deck', amount: coverText(here(decks)?.cover ?? 0) };
  if (kind === 'lift') return { topic: lift?.torn ? 'shear' : 'lift', amount: lift ? climbRate(lift.climb) : '' };
  if (kind === 'wave') return { topic: 'wave', amount: climbRate(here(wave)?.value ?? 0) };
  return { topic: topicOf(kind, thermalCloud?.kind), amount: '' };
}
