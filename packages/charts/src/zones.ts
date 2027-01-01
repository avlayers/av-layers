/** The names and limits of airspace in pictures. */
import type { Airspace } from '@av/feed';
import { limitsOver, meetsGround, type Bound, type Format, type Heights, type Spot } from '@av/pilot';
import { group, type Box, type Hits } from '@av/sky/svg';

/** A limit as on aviation charts. */
export const limitText = (format: Format, { level }: Pick<Bound, 'level'>, metres: number): string =>
  level === undefined ? format.height(metres) : `FL ${level}`;
/**
 * Class and limit of a zone as on charts: `D to 2900` from the ground up, `D 2900` for its floor, `D FL 125` for a flight level.
 * `isAbove`: the picture has heights above a launch, so others carry `MSL` (`D 2900 MSL`); flight levels stand on their own.
 */
export function zoneWords(
  format: Format,
  { cls, floor, ceiling }: Pick<Airspace, 'cls'> & Partial<Pick<Airspace, 'floor' | 'ceiling'>>,
  [low, high]: Heights,
  isOnGround: boolean,
  isAbove = false
): string {
  const bound = isOnGround ? ceiling : floor;
  const height = limitText(format, bound ?? {}, isOnGround ? high : low);
  const unit = isAbove && bound?.level === undefined ? ' MSL' : '';
  return `${cls ? cls + ' ' : ''}${isOnGround ? 'to ' : ''}${height}${unit}`;
}
/** The label of a zone in a drawing. A tap opens its vertical section. */
export function zoneChip(
  format: Format,
  { id, name, floor, ceiling }: Airspace,
  [low, high]: Heights,
  isOnGround: boolean,
  art: string,
  hit?: { readonly hits?: Hits; readonly box: Box }
): string {
  const bound = isOnGround ? ceiling : floor;
  const metres = isOnGround ? high : low;
  const at = bound.level === undefined ? `${format.altitude(metres)} MSL` : limitText(format, bound, metres);
  const hold = `${name}, ${isOnGround ? 'GND–' : 'from '}${at}`;
  hit?.hits?.push({ act: `zone:${id}`, label: hold, box: hit.box });
  return group('zone-chip', art, { hold });
}
/** The limits of a zone in a picture of a launch. One that starts at the ground includes the lower ground below the launch. */
export function limitsAround(zone: Airspace, { alt }: Spot): Heights {
  const [low, high] = limitsOver(zone, alt);
  return [zone.floor.overGround && meetsGround(zone, alt) ? -Infinity : low, high];
}
