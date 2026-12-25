/** The start of a glide, and the landing fields around it. */
import { known, mapReading, valueOf, type Landing, type Reading } from '@av/feed';
import { boxAround, distance, isBare, latLon, spotOn, type Pos, type Relief, type Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { feed } from '../core/feed.ts';
import { landingAt } from '../core/forecast.ts';
import { S } from '../core/state.ts';
import { launchAt } from '../places/known.ts';

/** Radius and resolution of the ground that is loaded around the start, m. */
const AROUND = 26_000;
const GRID = 75;
export const reliefAround = (at: Pos): Reading<Relief> => feed().relief(boxAround(at, AROUND), GRID);

export interface Start {
  readonly at: Pos;
  readonly ground: number;
  /** Height at the start, m above the sea. */
  readonly alt: number;
  /** The launch or slope below; null for a start in the air. */
  readonly spot: Spot | null;
}
function startAt(): Pos | null {
  const { from } = S.glide;
  return from.kind === 'site' ? (S.site?.at ?? null) : from.at;
}
/** The ground around the start; null without a start. */
export function glideGround(): Reading<unknown> | null {
  const at = startAt();
  return at && reliefAround(at);
}
let last: { readonly at: Pos; readonly relief: Relief; readonly slope: Spot | null } | null = null;
/** The slope at a place as a launch. Cached, because one draw needs it many times. */
function slopeAt(at: Pos): Spot | null {
  const relief = valueOf(reliefAround(at));
  if (!relief) return null;
  if (last?.at !== at || last.relief !== relief) {
    const place = { ...latLon(at), id: `slope ${at.join()}`, name: '', area: '', kind: 'pin' } as const;
    last = { at, relief, slope: spotOn(relief, place) };
  }
  return last.slope;
}
/** The open place, a listed launch, or else the slope. Null while loading. */
function placeUnder(at: Pos): Spot | null {
  if (S.glide.from.kind === 'site') return S.site;
  const launch = known(launchAt(at));
  if (launch === undefined) return null;
  return launch && !isBare(launch) ? launch : slopeAt(at);
}
/** From this height above a slope the start is in the air, m. Above a listed launch it still counts as that launch. */
const IN_THE_AIR = 100;
export function glideStart(): Start | null {
  const at = startAt();
  const place = at && placeUnder(at);
  if (!place) return null;
  const { startHeight } = S.glide;
  const isFlying = place.kind !== 'launch' && startHeight >= IN_THE_AIR;
  return { at, ground: place.alt, alt: place.alt + startHeight, spot: isFlying ? null : place };
}

/** Landing fields are searched within this distance of the start, m. A place this close to a field counts as the field, m. */
const SEARCH = 12_500;
const FIELD = 60;
export const fieldsAround = (): Reading<readonly Landing[]> =>
  feed().landings(boxAround(glideStart()?.at ?? [S.map.x, S.map.y], SEARCH));
export function fieldNear(at: Pos): Landing | null {
  const away = (field: Landing): number => distance(field.at, at);
  const nearest = leastBy(valueOf(fieldsAround()) ?? [], away);
  return nearest && away(nearest) < FIELD ? nearest : null;
}
/** The landing of the launch. */
export const ownLanding = ({ spot }: Start): Pos | null =>
  (spot && valueOf(mapReading(landingAt(spot), field => field?.at ?? null))) ?? null;
