/** The thing in the air a finger points at, and the one number that says how much of it there is. */
import { lidAt, probe, topicOf, type Air, type Topic } from '@av/sky';
import { U } from '../core/world.ts';

interface Thing {
  readonly topic: Topic;
  readonly much: string;
}
const gainText = (gain: number): string => `+${gain.toFixed(gain < 3 ? 1 : 0)}°`;
/** Whole tenths of the sky. */
const coverText = (cover: number): string => `${Math.round(cover * 10) * 10}%`;

export function thingAt(air: Air, z: number): Thing | null {
  const [kind] = probe(air, z).inside;
  if (!kind) return null;
  const { climbRate } = U();
  const { decks, lift, wave, heap } = air;
  if (kind === 'lid') {
    const lid = lidAt(air, z);
    return { topic: lid?.onGround ? 'cold' : 'lid', much: lid ? gainText(lid.gain) : '' };
  }
  if (kind === 'deck') {
    const deck = decks.find(({ lo, hi }) => z >= lo && z <= hi);
    return { topic: 'deck', much: deck ? coverText(deck.cover) : '' };
  }
  if (kind === 'lift') return { topic: lift?.torn ? 'shear' : 'lift', much: lift ? climbRate(lift.climb) : '' };
  if (kind === 'wave') return { topic: 'wave', much: climbRate(Math.max(...wave.map(({ k }) => k))) };
  return { topic: topicOf(kind, { kind: heap?.kind }), much: '' };
}
