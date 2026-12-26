import { metresPerUnit } from '@av/pilot';
import { f } from '@av/sky/math';
import { feed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { isIn3d, S } from '../core/state.ts';
import { isViewDark } from '../core/view.ts';
import { photoCredits } from '../map/photo.ts';

/** Greatest width of the scale, px. */
const SCALE_W = 76;
/** A round distance at the centre of the map. */
function Scale() {
  const { y, k } = S.map;
  const perPixel = metresPerUnit(y) / k;
  const { metres, text } = format().scale(SCALE_W * perPixel);
  return (
    <i class="scale" aria-hidden="true" style={{ '--w': `${f(metres / perPixel)}px` }}>
      {text}
    </i>
  );
}
/** Attribution of the map and its data, and the scale, which the 3D view does not have: it differs from place to place. */
export const Credit = () => (
  <button class="credit" data-look={isViewDark() ? 'dark' : 'light'} data-act="show:sources">
    {!isIn3d() && <Scale />}
    <span class="sr-only">Sources: </span>© OSM
    {photoCredits().map(name => (
      <span key={name}>{name}</span>
    ))}
    {feed().invented && <b>Sample</b>}
  </button>
);
