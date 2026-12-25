/** The thing in the air a finger points at, and the one number that says how much of it there is. */
import { probe, topicOf, type Air, type Topic } from '@av/sky';
import { U } from '../core/world.ts';

interface Thing {
  readonly topic: Topic;
  readonly much: string;
}
/** A lid is a line: a finger this close to it means it, m. */
const NEAR_LID = 60;
const gainText = (gain: number): string => `+${gain.toFixed(gain < 3 ? 1 : 0)}°`;
/** Whole tenths of the sky. */
const coverText = (cover: number): string => `${Math.round(cover * 10) * 10}%`;

export function thingAt(air: Air, z: number): Thing | null {
  const [kind] = probe(air, z).inside;
  if (!kind) return null;
  const { climbRate } = U();
  const { lids, decks, lift, wave, heap } = air;
  if (kind === 'lid') {
    const lid = lids.find(({ lo, hi }) => z >= lo - NEAR_LID && z <= hi + NEAR_LID);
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
