/** Offline with saved areas, start fully shaded until the area list and its renderer are available. */
import { valueOf } from '@av/feed';
import type { Stage } from '@av/map';
import { feed, isOnline } from '@av/state';
import { keepsPacks } from '@av/state/store';
import type { MapStyle } from '@av/tokens';
import { overlay } from './overlay.ts';

const STRENGTH = 0.62;
export const mask = overlay(() => import('./coverage.ts').then(m => m.coverage));

export function drawShade(stage: Stage, style: MapStyle): void {
  const source = feed();
  const wanted = source.savesAreas && !isOnline() && keepsPacks();
  const coverage = mask.prepare(wanted);
  if (!wanted) return;
  const list = valueOf(source.areas())?.list;
  const { w, h } = stage.size;
  const c = stage.sheet('lines');
  c.save();
  c.globalAlpha = STRENGTH;
  if (coverage && list?.length) c.drawImage(coverage(stage, style, list), 0, 0, w, h);
  else {
    c.fillStyle = style.shade;
    c.fillRect(0, 0, w, h);
  }
  c.restore();
}
