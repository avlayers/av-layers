/** Where a glide starts and where it goes. */
import { known, mapReading, valueOf, type Landing, type Reading } from '@av/feed';
import { boxAround, distance, isBare, latLon, spotOn, type Pos, type Relief, type Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { S } from '../core/state.ts';
import { feed, landingAt } from '../core/world.ts';
import { launchAt } from '../places/known.ts';

/** Ground that has to be known around the start, and how fine, m. */
const AROUND = 26_000;
const GRID = 75;
export const reliefAround = (at: Pos): Reading<Relief> => feed().relief(boxAround(at, AROUND), GRID);

export interface Start {
  readonly at: Pos;
  readonly ground: number;
  /** Height the glide starts at, above the sea. */
  readonly alt: number;
  /** The launch under it, or the slope it leaves; null for a start in the air. */
  readonly spot: Spot | null;
}
/** The place a glide starts from, before anybody knows how high it lies. */
function startAt(): Pos | null {
  const { from } = S.glide;
  return from.kind === 'site' ? (S.site?.at ?? null) : from.at;
}
/** The ground the glide stands on; null without a start. */
export function glideGround(): Reading<unknown> | null {
  const at = startAt();
  return at && reliefAround(at);
}
let last: { readonly at: Pos; readonly relief: Relief; readonly slope: Spot | null } | null = null;
/** Bare ground as a place to start from. One draw asks for it many times. */
function slopeAt(at: Pos): Spot | null {
  const relief = valueOf(reliefAround(at));
  if (!relief) return null;
  if (last?.at !== at || last.relief !== relief) {
    const place = { ...latLon(at), id: `slope ${at.join()}`, name: '', area: '', kind: 'pin' } as const;
    last = { at, relief, slope: spotOn(relief, place) };
  }
  return last.slope;
}
/** The open place, a launch of the catalogue, or else the slope there. null while nobody knows. */
function placeUnder(at: Pos): Spot | null {
  if (S.glide.from.kind === 'site') return S.site;
  const launch = known(launchAt(at));
  if (launch === undefined) return null;
  return launch && !isBare(launch) ? launch : slopeAt(at);
}
/** Higher than this over a slope one flies already, m. Over a launch one took off from it. */
const IN_THE_AIR = 100;
export function glideStart(): Start | null {
  const at = startAt();
  const place = at && placeUnder(at);
  if (!place) return null;
  const { extra } = S.glide;
  const isFlying = place.kind !== 'launch' && extra >= IN_THE_AIR;
  return { at, ground: place.alt, alt: place.alt + extra, spot: isFlying ? null : place };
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
