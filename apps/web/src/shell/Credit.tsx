import { feed } from '../core/world.ts';
import { photoCredits } from '../map/photo.ts';
import { isDarkMap } from '../map/scene.tsx';

/** Attribution of the map and its data. */
export const Credit = () => (
  <button class="credit" data-look={isDarkMap() ? 'dark' : 'light'} data-act="show:sources" aria-label="Sources">
    © OSM
    {photoCredits().map(name => (
      <span key={name}>{name}</span>
    ))}
    {feed().invented && <b>Sample</b>}
  </button>
);
