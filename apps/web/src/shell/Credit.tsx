import { metresPerUnit } from '@av/pilot';
import { f } from '@av/air/math';
import { feed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { isIn3d, S } from '../core/state.ts';
import { photoCredits } from '../map/photo.ts';
import { isViewDark } from '../paint/look.ts';

/** Greatest width of the scale, px. */
const SCALE_W = 92;
/** A round distance at the centre of the map. It shows for a moment after every zoom. */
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
/** Attribution of the map and its data, and the scale. The 3D view has none, because it differs from place to place. */
export const Credit = () => (
  <button class="credit" data-look={isViewDark() ? 'dark' : 'light'} data-act="show:sources">
    {!isIn3d() && <Scale key={S.map.k.toFixed(2)} />}
    <span class="sr-only">Sources: </span>© OSM
    {photoCredits().map(name => (
      <span key={name}>{name}</span>
    ))}
    {feed().invented && <b>Sample</b>}
  </button>
);
