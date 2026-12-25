/** Where a glide starts and where it goes. */
import { mapReading, valueOf, type Landing, type Reading } from '@av/feed';
import { boxAround, distance, latLon, type Pos, type Relief, type Spot } from '@av/pilot';
import { read } from '@av/sky';
import { clamp, leastBy } from '@av/sky/math';
import { S } from '../core/state.ts';
import { feed, landingAt, weekOf } from '../core/world.ts';

/** Ground that has to be known around the start, and how fine, m. */
const AROUND = 26_000;
const GRID = 75;
export const reliefAround = (at: Pos): Reading<Relief> => feed().relief(boxAround(at, AROUND), GRID);

export interface Start {
  readonly at: Pos;
  readonly ground: number;
  /** Height the glide starts at, above the sea. */
  readonly alt: number;
  /** The launch it starts from, if it is one. */
  readonly spot: Spot | null;
}
/** The place a glide starts from, before anybody knows how high it lies. */
function startAt(): Pos | null {
  const { from } = S.glide;
  if (from.kind === 'site') return S.site?.at ?? null;
  return from.kind === 'spot' ? from.at : (S.route.points[from.index] ?? null);
}
/** The ground the glide stands on; null without a start. */
export function glideGround(): Reading<unknown> | null {
  const at = startAt();
  return at && reliefAround(at);
}
/** From a turnpoint you leave this far under the top of the lift, and between these two heights above the ground, m. */
const UNDER_TOP = 200;
const OVER_TURN = { least: 400, most: 1200 };
function heightAtTurn(at: Pos, ground: number): number {
  const hour = valueOf(weekOf(latLon(at)))?.at(S.t);
  const top = (hour && read(hour).lift?.top) ?? ground;
  return clamp(top - UNDER_TOP, ground + OVER_TURN.least, ground + OVER_TURN.most);
}
export function glideStart(): Start | null {
  const { from, extra } = S.glide;
  const { site } = S;
  if (from.kind === 'site') return site && { at: site.at, ground: site.alt, alt: site.alt + extra, spot: site };
  const at = startAt();
  const ground = at && (valueOf(reliefAround(at))?.at(...at) ?? null);
  if (!at || ground === null) return null;
  return { at, ground, alt: from.kind === 'spot' ? ground + extra : heightAtTurn(at, ground), spot: null };
}

/** Landing fields are looked for this far around the start, m, and a place this close to one is that field, m. */
const SEARCH = 12_500;
const FIELD = 60;
/** Landing fields around the start; blank where nobody lists them. */
export const fieldsAround = (): Reading<readonly Landing[]> =>
  feed().landings(boxAround(glideStart()?.at ?? [S.map.x, S.map.y], SEARCH));
export function fieldNear(at: Pos): Landing | null {
  const away = (field: Landing): number => distance(field.at, at);
  const nearest = leastBy(valueOf(fieldsAround()) ?? [], away);
  return nearest && away(nearest) < FIELD ? nearest : null;
}
/** The landing the launch itself has. */
export const ownLanding = ({ spot }: Start): Pos | null =>
  (spot && valueOf(mapReading(landingAt(spot), field => field?.at ?? null))) ?? null;
