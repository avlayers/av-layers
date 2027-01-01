/** What the 3D view shows: the open launch, glide or route, or else the launches on the map. */
import { flownSteps, type Pos, type Spot } from '@av/pilot';
import { S } from '@av/state';
import { part, usePart } from '../parts/lazy.ts';

/** A place on the glide's path: its position, its height and the ground there, m above the sea. */
interface GlidePoint {
  readonly at: Pos;
  readonly z: number;
  readonly ground: number;
}
export interface OpenView {
  readonly kind: 'launch' | 'glide' | 'route' | 'map';
  /** The open launch. A glide can start from it. */
  readonly spot: Spot | null;
  /** The glide's path to its goal. */
  readonly path: readonly GlidePoint[];
}

/** The pane with the subject: the open one, or the one that it was opened from, such as a route below the airspace. */
function paneBelow(): 'launch' | 'glide' | 'route' | null {
  const panes = [...S.paneHistory.map(({ pane }) => pane), S.pane];
  return panes.findLast(pane => pane === 'launch' || pane === 'glide' || pane === 'route') ?? null;
}

const glideParts = part(async () => {
  const [{ glideNow }, { glideStart }] = await Promise.all([import('../glide/model.ts'), import('../glide/start.ts')]);
  return { glideNow, glideStart };
});
export function useGlideParts(): void {
  usePart(glideParts, paneBelow() === 'glide');
}
/** The path ends where it is this far below the ground of the 3D view, m. */
const GRAZES = 20;
function glidePath(): readonly GlidePoint[] {
  const parts = glideParts.value;
  const line = parts?.glideStart() ? parts.glideNow()?.line : null;
  return line?.hasWind ? flownSteps(line, GRAZES) : [];
}
export function openView(): OpenView {
  const pane = paneBelow();
  const { site } = S;
  if (pane === 'glide') return { kind: 'glide', spot: site, path: glidePath() };
  if (pane === 'route') return { kind: 'route', spot: null, path: [] };
  if (pane === 'launch' && site) return { kind: 'launch', spot: site, path: [] };
  return { kind: 'map', spot: null, path: [] };
}
