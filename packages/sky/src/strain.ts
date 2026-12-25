/** Wind beside what a pilot allows. */
import { RULES } from './rules.ts';

/** What this pilot allows, m/s: wind on launch, gusts, and wind on the landing field. */
export interface Limits {
  readonly wind: number;
  readonly gust: number;
  readonly land: number;
  /** Wind on launch that is too much for everybody, whatever their limit. */
  readonly most?: number;
}
/** 1 at the limit, `RULES.farOver` from where it is a no, evenly between the two. Below the limit it is a share of it. */
export function strain(speed: number, limit: number, most = Infinity): number {
  const share = speed / limit;
  const no = Math.min(limit * RULES.farOver, most);
  if (share <= 1) return share;
  return no <= limit ? RULES.farOver * share : 1 + ((RULES.farOver - 1) * (speed - limit)) / (no - limit);
}
